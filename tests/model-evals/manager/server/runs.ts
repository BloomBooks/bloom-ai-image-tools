// Model-eval runs for the Model Evals Manager's middleware: where they live,
// starting the spec and the scorer, and reading their progress.

import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import type { EvalCase } from "../shared/caseModel.ts";
import {
  jobLabel,
  parseJobLabel,
  runFolderName,
  type CostHistory,
  type JobProgress,
  type ReportRun,
} from "../shared/runModel.ts";
import { HttpError, readJsonIfPresent, writeFileAtomic } from "./files.ts";

/** Run folders are looked for in these folders under %TEMP%, by name. */
export const RUN_ROOT_NAMES = ["model-evals"] as const;

export const runRoots = () =>
  RUN_ROOT_NAMES.map((name) => ({ name, dir: path.join(os.tmpdir(), name) }));

/** A run id is `<root name>/<folder>`, e.g. "model-evals/20261209-101500". */
export const resolveRunDir = (runId: string): string => {
  const [rootName, folder, ...rest] = runId.split("/");
  const root = runRoots().find((r) => r.name === rootName);
  if (!root || !folder || rest.length || folder === ".." || folder === "." || /[\\:]/.test(folder))
    throw new HttpError(400, `Unknown run "${runId}".`);
  return path.join(root.dir, folder);
};

/** Written into the output folder when the page starts a run. */
export interface RunRequest {
  cases: string[];
  models: string[];
  repeats: number;
  concurrency: number;
  expected: number;
  startedAt: string;
  command: string;
  log: string;
  e2eOutput: string;
  /** The cases as they were when the run started, so the review shows the inputs that ran. */
  caseSnapshot: EvalCase[];
}

export const RUN_REQUEST_FILE = "run-request.json";

const subfoldersWithRun = (dir: string) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, "run.json")))
        .map((e) => e.name)
    : [];

export interface RunSummary {
  id: string;
  dir: string;
  modified: string;
  runCount: number;
  expected: number | null;
  hasScores: boolean;
  ratedCount: number;
}

export const listRuns = (): RunSummary[] => {
  const found: RunSummary[] = [];
  for (const root of runRoots()) {
    if (!fs.existsSync(root.dir)) continue;
    for (const entry of fs.readdirSync(root.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root.dir, entry.name);
      const runs = subfoldersWithRun(dir);
      const request = fs.existsSync(path.join(dir, RUN_REQUEST_FILE))
        ? readJsonIfPresent<RunRequest>(path.join(dir, RUN_REQUEST_FILE))
        : null;
      if (!runs.length && !request) continue;
      let ratedCount = 0;
      try {
        ratedCount = Object.keys(
          readJsonIfPresent<object>(path.join(dir, "ratings.json")) ?? {},
        ).length;
      } catch {
        ratedCount = 0;
      }
      found.push({
        id: `${root.name}/${entry.name}`,
        dir,
        modified: fs.statSync(dir).mtime.toISOString(),
        runCount: runs.length,
        expected: request?.expected ?? null,
        hasScores: fs.existsSync(path.join(dir, "scores.json")),
        ratedCount,
      });
    }
  }
  return found.sort((a, b) => b.modified.localeCompare(a.modified));
};

export const readRunDetail = (runId: string) => {
  const dir = resolveRunDir(runId);
  if (!fs.existsSync(dir)) throw new HttpError(404, `No run folder ${dir}.`);
  const runs = subfoldersWithRun(dir)
    .sort()
    .map((folder) => ({
      folder,
      run: readJsonIfPresent<Record<string, unknown>>(path.join(dir, folder, "run.json")),
    }));
  return {
    id: runId,
    dir,
    runs,
    request: readJsonIfPresent<RunRequest>(path.join(dir, RUN_REQUEST_FILE)),
    scores: readJsonIfPresent<unknown>(path.join(dir, "scores.json")),
    ratings: readJsonIfPresent<unknown>(path.join(dir, "ratings.json")) ?? {},
  };
};

/**
 * Every run of one case, from every run folder, newest folder first: what the
 * case page lists under Results, with the ratings and scores of those runs.
 */
export const readCaseHistory = (caseId: string) =>
  listRuns().flatMap((summary) => {
    const detail = readRunDetail(summary.id);
    const runs = detail.runs.filter(
      ({ folder, run }) => ((run?.case as string | undefined) ?? folder.split("--")[0]) === caseId,
    );
    if (!runs.length) return [];
    const folders = new Set(runs.map((r) => r.folder));
    const ratings = Object.fromEntries(
      Object.entries(detail.ratings as Record<string, unknown>).filter(([f]) => folders.has(f)),
    );
    const allScores = (detail.scores as { scores?: { folder: string }[] } | null)?.scores ?? [];
    return [
      {
        id: summary.id,
        modified: summary.modified,
        startedAt: detail.request?.startedAt ?? null,
        // The case as this run ran it.
        caseSnapshot: detail.request?.caseSnapshot?.find((c) => c.id === caseId) ?? null,
        runs,
        scores: allScores.filter((s) => folders.has(s.folder)),
        ratings,
      },
    ];
  });

/** One case's results across every run folder, as the Cases tab lists them. */
export interface CaseReviewSummary {
  caseId: string;
  /** How many results the case has, in every run folder. */
  outputs: number;
  /** How many of those have a rating, a pass or a fail. */
  reviewed: number;
  /** When the newest run folder holding the case last changed. */
  newest: string;
  /** The run folders holding the case, newest first. */
  runIds: string[];
  /** The case as its newest run ran it, for a case no longer in cases.json. */
  snapshot: EvalCase | null;
}

export const readReviewSummary = (): CaseReviewSummary[] => {
  const byCase = new Map<string, CaseReviewSummary>();
  for (const summary of listRuns()) {
    const detail = readRunDetail(summary.id);
    const ratings = detail.ratings as Record<
      string,
      { rating?: number | null; verdict?: string | null } | undefined
    >;
    for (const { folder, run } of detail.runs) {
      const caseId = (run?.case as string | undefined) ?? folder.split("--")[0];
      let entry = byCase.get(caseId);
      if (!entry) {
        entry = {
          caseId,
          outputs: 0,
          reviewed: 0,
          newest: summary.modified,
          runIds: [],
          snapshot: detail.request?.caseSnapshot?.find((c) => c.id === caseId) ?? null,
        };
        byCase.set(caseId, entry);
      }
      entry.outputs += 1;
      const r = ratings[folder];
      if (r && (r.rating != null || r.verdict != null)) entry.reviewed += 1;
      if (!entry.runIds.includes(summary.id)) entry.runIds.push(summary.id);
    }
  }
  return [...byCase.values()];
};

/** What scores.json records about one run, as far as the Models by tool report reads it. */
export interface ScoreRecord {
  passed?: boolean;
  judge?: number;
  judgeBy?: string;
  verdictBy?: string;
  scorerJudge?: number | null;
  checksPassed?: boolean;
  judgeThreshold?: number | null;
  judgeAsked?: boolean;
  judgeRequest?: unknown;
}

/**
 * A run's judge score and the scorer's verdict, with the developer's current
 * rating in place of the judge's score where there is one: the verdict is that
 * every check passed and the score reaches the tool's threshold. A verdict the
 * developer set comes from ratings.json and is applied after this. A run
 * awaits a score when the scorer has not scored it, or when its case asks for
 * a judge and it has neither the judge's score nor a rating.
 *
 * scores.json holds only the scorer's findings, with checksPassed. Score files
 * already on disk may instead have the rating merged in: those with
 * checksPassed keep the judge's own score in scorerJudge, and those without it
 * mark a rated score and a verdict as the developer's (judgeBy, verdictBy).
 */
export const scorerOwnResult = (
  score: ScoreRecord | undefined,
  rating: number | null = null,
): { scorerPassed: boolean | null; judge: number | null; awaitingScore: boolean } => {
  if (score && typeof score.checksPassed === "boolean") {
    const own = "scorerJudge" in score ? score.scorerJudge : score.judge;
    const judge = typeof own === "number" ? own : null;
    const value = rating ?? judge;
    const reaches = score.judgeThreshold == null || value === null || value >= score.judgeThreshold;
    return {
      scorerPassed: score.checksPassed && reaches,
      judge,
      awaitingScore: score.judgeAsked === true && value === null,
    };
  }
  if (!score) return { scorerPassed: null, judge: null, awaitingScore: true };
  return {
    scorerPassed:
      typeof score.passed === "boolean" && score.verdictBy !== "human" ? score.passed : null,
    judge: typeof score.judge === "number" && score.judgeBy !== "human" ? score.judge : null,
    awaitingScore:
      Boolean(score.judgeRequest) && typeof score.judge !== "number" && rating === null,
  };
};

/**
 * Every run in every run folder, with its scores and ratings, for the Models by
 * tool report: only runs of a case in scorableCases (the cases in the repo's
 * cases.json that are not disabled, which are the cases the scorer scores), so
 * the report compares models on the same cases that the scorer does.
 */
export const readReportRuns = (scorableCases: ReadonlySet<string>): ReportRun[] =>
  listRuns().flatMap((summary) => {
    const detail = readRunDetail(summary.id);
    const scores =
      (
        detail.scores as {
          scores?: ({ folder: string } & ScoreRecord)[];
        } | null
      )?.scores ?? [];
    const ratings = detail.ratings as Record<
      string,
      { rating?: number | null; verdict?: string | null } | undefined
    >;
    return detail.runs.flatMap(({ folder, run }) => {
      if (!run) return [];
      const r = run as {
        case?: string;
        tool?: string;
        model?: string;
        costUsd?: number;
        seconds?: number;
        error?: string | null;
        results?: unknown[];
      };
      const caseId = r.case ?? folder.split("--")[0];
      if (!r.tool || !r.model || !scorableCases.has(caseId)) return [];
      const score = scores.find((s) => s.folder === folder);
      const rating = ratings[folder];
      const ratingValue = typeof rating?.rating === "number" ? rating.rating : null;
      return [
        {
          runId: summary.id,
          folder,
          case: caseId,
          tool: r.tool,
          model: r.model,
          costUsd: typeof r.costUsd === "number" ? r.costUsd : null,
          seconds: typeof r.seconds === "number" ? r.seconds : null,
          error: r.error ?? (r.results?.length ? null : "no picture came back"),
          ...scorerOwnResult(score, ratingValue),
          rating: ratingValue,
          verdict: rating?.verdict === "pass" || rating?.verdict === "fail" ? rating.verdict : null,
        },
      ];
    });
  });

// ------------------------------------------------------------------ cost history

/** Mean run.json costUsd per (case, model) and per model, over every run folder found. */
export const readCostHistory = (): CostHistory => {
  const sums = new Map<string, { total: number; runs: number }>();
  const add = (key: string, cost: number) => {
    const s = sums.get(key) ?? { total: 0, runs: 0 };
    s.total += cost;
    s.runs += 1;
    sums.set(key, s);
  };
  for (const summary of listRuns())
    for (const folder of subfoldersWithRun(summary.dir)) {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(summary.dir, folder, "run.json"), "utf8"));
        if (typeof run.costUsd !== "number" || run.error) continue;
        add(`case:${run.case}|${run.model}`, run.costUsd);
        add(`model:${run.model}`, run.costUsd);
      } catch {
        // A run.json being written right now; the next poll sees it.
      }
    }
  const history: CostHistory = { byCaseAndModel: {}, byModel: {} };
  for (const [key, { total, runs }] of sums) {
    const value = { meanUsd: total / runs, runs };
    if (key.startsWith("case:")) history.byCaseAndModel[key.slice(5)] = value;
    else history.byModel[key.slice(6)] = value;
  }
  return history;
};

// ------------------------------------------------------------------ processes

interface TrackedProcess {
  child: ChildProcess;
  log: string;
  exitCode: number | null;
  running: boolean;
}

const processes = new Map<string, TrackedProcess>();

const timestamp = () => {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

const startProcess = (
  key: string,
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  log: string,
) => {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, "w");
  fs.writeSync(out, `> ${command}\n\n`);
  // A shell finds vp.cmd and py.exe the way a terminal would. Claude Code sets
  // NoDefaultCurrentDirectoryInExePath in the processes it starts, which stops
  // cmd from finding a .cmd shim in the working folder.
  const childEnv = { ...env };
  delete childEnv.NoDefaultCurrentDirectoryInExePath;
  const child = spawn(command, {
    cwd,
    env: childEnv,
    shell: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
  });
  const tracked: TrackedProcess = { child, log, exitCode: null, running: true };
  processes.set(key, tracked);
  child.on("exit", (code) => {
    tracked.running = false;
    tracked.exitCode = code;
    fs.closeSync(out);
  });
  child.on("error", (error) => {
    tracked.running = false;
    fs.appendFileSync(log, `\nCould not start: ${error.message}\n`);
  });
  return tracked;
};

export interface StartRunOptions {
  repoRoot: string;
  cases: string[];
  models: string[];
  repeats: number;
  concurrency: number;
  /** How many runs the page expects; cases x models x repeats when not given. */
  expected?: number;
  caseSnapshot: EvalCase[];
}

/**
 * Starts the spec as the evaluate-image-models skill documents it, on port 3100
 * so it does not need the dev server's port, with its Playwright output and its
 * log under %TEMP%\e2e-runs. Returns the run id.
 */
export const startRun = (options: StartRunOptions): string => {
  const { repoRoot, cases, models, repeats, concurrency, caseSnapshot } = options;
  const atLeast = cases.length * models.length * repeats;
  if (!cases.length) throw new HttpError(400, "Choose at least one case.");
  if (!models.length) throw new HttpError(400, "Choose at least one model.");
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10)
    throw new HttpError(400, "Repeats must be from 1 to 10.");
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4)
    throw new HttpError(400, "Concurrency must be from 1 to 4.");
  if ([...processes.entries()].some(([key, p]) => key.startsWith("run:") && p.running))
    throw new HttpError(409, "A run is already going; wait for it or stop it.");
  for (const id of [...cases, ...models])
    if (!/^[A-Za-z0-9._/:-]+$/.test(id)) throw new HttpError(400, `Bad id "${id}".`);

  const stamp = timestamp();
  const outDir = path.join(os.tmpdir(), "model-evals", stamp);
  const e2eOutput = path.join(os.tmpdir(), "e2e-runs", `model-evals-${stamp}`);
  const log = `${e2eOutput}.log`;
  const command = `vp run e2e model-evals --output "${e2eOutput}"`;
  const request: RunRequest = {
    cases,
    models,
    repeats,
    concurrency,
    expected:
      Number.isInteger(options.expected) && options.expected! >= atLeast
        ? options.expected!
        : atLeast,
    startedAt: new Date().toISOString(),
    command,
    log,
    e2eOutput,
    caseSnapshot,
  };
  writeFileAtomic(path.join(outDir, RUN_REQUEST_FILE), `${JSON.stringify(request, null, 2)}\n`);
  const env = {
    ...process.env,
    MODEL_EVALS: "1",
    MODEL_EVAL_MODELS: models.join(","),
    MODEL_EVAL_CASES: cases.join(","),
    MODEL_EVAL_REPEAT: String(repeats),
    MODEL_EVAL_CONCURRENCY: String(concurrency),
    MODEL_EVAL_OUT: outDir,
    E2E_PORT: "3100",
    // vite.config.ts opens a browser tab when the dev server starts; the test
    // copy of the app that Playwright starts must not.
    BROWSER: "none",
  };
  const runId = `model-evals/${stamp}`;
  startProcess(`run:${runId}`, command, repoRoot, env, log);
  return runId;
};

/** Starts the scorer on a run folder, with its log beside the folder. */
export const startScoring = (repoRoot: string, runId: string) => {
  const dir = resolveRunDir(runId);
  const existing = processes.get(`score:${runId}`);
  if (existing?.running) throw new HttpError(409, "The scorer is already running on this run.");
  if (!process.env.BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS)
    throw new HttpError(
      400,
      "The dev server has no BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS; the scorer needs it.",
    );
  const command = `py tests/model-evals/score_model_evals.py "${dir}"`;
  startProcess(`score:${runId}`, command, repoRoot, process.env, `${dir}-score.log`);
};

export const stopProcess = (key: string) => {
  const tracked = processes.get(key);
  if (!tracked?.running || tracked.child.pid === undefined) return false;
  // The shell's children (vp, Playwright, the browser) go with it only when the
  // whole tree is killed.
  if (process.platform === "win32")
    spawn("taskkill", ["/pid", String(tracked.child.pid), "/T", "/F"]);
  else tracked.child.kill("SIGTERM");
  return true;
};

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

const tail = (file: string, lines: number) => {
  if (!fs.existsSync(file)) return "";
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, "r");
  const length = Math.min(size, 64 * 1024);
  const buffer = Buffer.alloc(length);
  fs.readSync(fd, buffer, 0, length, size - length);
  fs.closeSync(fd);
  // Playwright's list reporter rewrites lines with escape codes.
  return buffer.toString("utf8").replace(ANSI_ESCAPE, "").split(/\r?\n/).slice(-lines).join("\n");
};

const processState = (key: string, fallbackLog: string | null) => {
  const tracked = processes.get(key);
  const log = tracked?.log ?? fallbackLog;
  return {
    state: tracked ? (tracked.running ? "running" : "exited") : "unknown",
    exitCode: tracked?.exitCode ?? null,
    log,
    logTail: log ? tail(log, 40) : "",
  };
};

const readWholeLog = (file: string | null) => {
  if (!file || !fs.existsSync(file)) return "";
  return fs.readFileSync(file, "utf8").replace(ANSI_ESCAPE, "");
};

/**
 * What each run of a run folder is doing. The spec prints "queued  <label>"
 * for every run before it starts any, "started  <label>" as it starts one
 * (jobLabel), and writes run.json when it finishes one. Until the queued lines
 * appear, the list is every case on every model for every repeat, from the
 * request, since only the spec knows which cases run once per option.
 */
export const readJobs = (
  dir: string,
  request: Pick<RunRequest, "cases" | "models" | "repeats"> | null,
  log: string,
): JobProgress[] => {
  if (!request) return [];
  const started = new Set([...log.matchAll(/^started {2}(.+)$/gm)].map((m) => m[1].trim()));
  const queued = [...log.matchAll(/^queued {2}(.+)$/gm)]
    .map((m) => parseJobLabel(m[1]))
    .filter((j) => j !== null);
  const planned = queued.length
    ? queued
    : request.cases.flatMap((caseId) =>
        request.models.flatMap((model) =>
          Array.from({ length: request.repeats }, (_, i) => ({
            caseId,
            model,
            option: null as string | null,
            repeat: i + 1,
          })),
        ),
      );
  return planned.map(({ caseId, model, option, repeat }) => {
    const job: JobProgress = {
      case: caseId,
      model,
      option,
      repeat,
      state: started.has(jobLabel(caseId, model, repeat, option)) ? "running" : "waiting",
      seconds: null,
      costUsd: null,
      error: null,
    };
    try {
      const run = readJsonIfPresent<{
        seconds?: number;
        costUsd?: number;
        error?: string | null;
        results?: unknown[];
      }>(path.join(dir, runFolderName(caseId, model, repeat, option), "run.json"));
      if (run) {
        job.seconds = typeof run.seconds === "number" ? run.seconds : null;
        job.costUsd = typeof run.costUsd === "number" ? run.costUsd : null;
        job.error = run.error ?? (run.results?.length ? null : "no image came back");
        job.state = job.error ? "failed" : "ok";
      }
    } catch {
      // Being written; the next poll reads it.
    }
    return job;
  });
};

export const readProgress = (runId: string) => {
  const dir = resolveRunDir(runId);
  const request = readJsonIfPresent<RunRequest>(path.join(dir, RUN_REQUEST_FILE));
  let done = 0;
  let errored = 0;
  for (const folder of subfoldersWithRun(dir)) {
    done += 1;
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, folder, "run.json"), "utf8")).error)
        errored += 1;
    } catch {
      // Being written.
    }
  }
  const run = processState(`run:${runId}`, request?.log ?? null);
  const log = readWholeLog(run.log);
  const scoreLog = `${dir}-score.log`;
  const jobs = readJobs(dir, request, log);
  return {
    id: runId,
    // The spec's queued lines count the runs of each option; the request does not.
    expected: /^queued {2}/m.test(log) ? jobs.length : (request?.expected ?? null),
    startedAt: request?.startedAt ?? null,
    done,
    errored,
    hasScores: fs.existsSync(path.join(dir, "scores.json")),
    // Playwright prints "Running 1 test" once its copy of the app is serving.
    appStarted: /^Running \d+ tests?/m.test(log),
    jobs,
    run,
    score: processState(`score:${runId}`, fs.existsSync(scoreLog) ? scoreLog : null),
  };
};

/** The runs started since the dev server started, newest first. */
export const activeRunIds = () =>
  [...processes.keys()]
    .filter((k) => k.startsWith("run:"))
    .map((k) => k.slice(4))
    .reverse();
