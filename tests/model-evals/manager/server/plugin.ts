// The Model Evals Manager's dev-server middleware: a JSON API under
// /__model-evals/ for the page at /model-evals. It exists only in `vp dev`
// (apply: "serve"); no build includes it or the page.
//
// It writes into the repo and starts processes, so it answers only requests
// from this machine, though the dev server listens on every interface.
//
// MODEL_EVALS_CASES_FILE names another cases file (default
// tests/model-evals/cases.json); the paths in a case and the fixtures are
// then read relative to that file's folder. Runs always use
// the repo's cases.json, since that is what the spec reads.

import fs from "fs";
import type { IncomingMessage, ServerResponse } from "http";
import path from "path";
import type { Plugin } from "vite";
import type { EvalCase } from "../shared/caseModel.ts";
import { parseRating } from "../shared/runModel.ts";
import {
  casesUsing,
  fixturePathFor,
  hashOf,
  HttpError,
  listFixtures,
  planFixtureWrite,
  readCasesFile,
  resolveInside,
  saveCasesFile,
  saveRating,
  writeFileAtomic,
  CONTENT_TYPES,
} from "./files.ts";
import {
  activeRunIds,
  listRuns,
  readCaseHistory,
  readCostHistory,
  readReportRuns,
  readReviewSummary,
  readProgress,
  readRunDetail,
  resolveRunDir,
  startRun,
  startScoring,
  stopProcess,
} from "./runs.ts";
import { locateTexts } from "./textLocate.ts";
import { saveToolDefault } from "./toolDefaults.ts";

const PREFIX = "/__model-evals/";
const PAGE_PATH = "/tests/model-evals/manager/index.html";

/**
 * A path under tests/model-evals that is not the Model Evals Manager's own
 * source. The watcher also asks about folders, with no trailing slash, so
 * ".../tests/model-evals/manager" itself must not count as data, or nothing
 * under it is watched.
 */
export const isModelEvalsDataPath = (file: string) => {
  const match = /[\\/]tests[\\/]model-evals[\\/](.+)$/.exec(file);
  if (!match) return false;
  const rest = match[1].replace(/\\/g, "/");
  return rest !== "manager" && !rest.startsWith("manager/");
};

const isLocal = (req: IncomingMessage) => {
  const address = req.socket.remoteAddress ?? "";
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
};

const readBody = async (req: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, "The request body is not JSON.");
  }
};

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

const sendFile = (res: ServerResponse, file: string) => {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    throw new HttpError(404, `No file ${file}.`);
  res.statusCode = 200;
  res.setHeader(
    "Content-Type",
    CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
  );
  res.setHeader("Cache-Control", "no-cache");
  fs.createReadStream(file).pipe(res);
};

const stringList = (value: unknown, name: string): string[] => {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string"))
    throw new HttpError(400, `${name} must be a list of text.`);
  return value as string[];
};

export const modelEvalsManagerPlugin = (): Plugin => {
  let repoRoot = process.cwd();
  const repoCasesFile = () => path.join(repoRoot, "tests", "model-evals", "cases.json");
  const casesFile = () =>
    process.env.MODEL_EVALS_CASES_FILE
      ? path.resolve(repoRoot, process.env.MODEL_EVALS_CASES_FILE)
      : repoCasesFile();
  const casesDir = () => path.dirname(casesFile());

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const route = url.pathname.slice(PREFIX.length);
    const method = req.method ?? "GET";
    const q = (name: string) => {
      const value = url.searchParams.get(name);
      if (!value) throw new HttpError(400, `Missing "${name}".`);
      return value;
    };

    if (route === "cases" && method === "GET") {
      const { cases, version } = readCasesFile(casesFile());
      return sendJson(res, 200, {
        cases,
        version,
        file: casesFile(),
        isRepoFile: casesFile() === repoCasesFile(),
      });
    }
    if (route === "cases" && method === "PUT") {
      const body = (await readBody(req)) as { cases?: unknown; baseVersion?: unknown };
      if (typeof body.baseVersion !== "string") throw new HttpError(400, "Missing baseVersion.");
      const saved = saveCasesFile(casesFile(), body.cases, body.baseVersion);
      return sendJson(res, 200, { version: saved.version });
    }
    if (route === "fixtures" && method === "GET") {
      const { cases } = readCasesFile(casesFile());
      const fixtures = listFixtures(casesDir()).map((p) => ({
        path: p,
        usedBy: casesUsing(cases, p),
      }));
      return sendJson(res, 200, { fixtures });
    }
    if (route === "file" && method === "GET") {
      return sendFile(res, resolveInside(casesDir(), q("path")));
    }
    if (route === "fixtures" && method === "POST") {
      const body = (await readBody(req)) as {
        fileName?: unknown;
        desiredName?: unknown;
        dataBase64?: unknown;
        overwrite?: unknown;
      };
      if (typeof body.fileName !== "string" || typeof body.dataBase64 !== "string")
        throw new HttpError(400, "Missing fileName or dataBase64.");
      const bytes = Buffer.from(body.dataBase64, "base64");
      if (!bytes.length) throw new HttpError(400, "The file is empty.");
      const wanted = fixturePathFor(
        typeof body.desiredName === "string" ? body.desiredName : "",
        body.fileName,
      );
      const { cases } = readCasesFile(casesFile());
      const plan = planFixtureWrite({
        wanted,
        uploadHash: hashOf(bytes),
        hashAt: (rel) => {
          const full = resolveInside(casesDir(), rel);
          return fs.existsSync(full) ? hashOf(fs.readFileSync(full)) : null;
        },
        usedBy: (rel) => casesUsing(cases, rel),
        overwrite: body.overwrite === true,
      });
      if (plan.kind === "conflict")
        throw new HttpError(409, `A different ${plan.path} already exists.`, { conflict: plan });
      if (plan.kind === "reuse") return sendJson(res, 200, { path: plan.path, reused: true });
      writeFileAtomic(resolveInside(casesDir(), plan.path), bytes);
      return sendJson(res, 200, { path: plan.path, reused: false, replaced: plan.replaces });
    }
    if (route === "credit" && method === "GET") {
      const key = process.env.BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS;
      if (!key)
        return sendJson(res, 200, {
          error: "The dev server has no BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS.",
        });
      const response = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!response.ok)
        return sendJson(res, 200, { error: `OpenRouter answered ${response.status}.` });
      const data = ((await response.json()) as { data?: Record<string, unknown> }).data ?? {};
      // Only the numbers go to the page, never the key.
      return sendJson(res, 200, {
        usage: data.usage ?? null,
        limit: data.limit ?? null,
        limitRemaining: data.limit_remaining ?? null,
      });
    }
    if (route === "cost-history" && method === "GET") return sendJson(res, 200, readCostHistory());
    if (route === "runs" && method === "GET")
      return sendJson(res, 200, { runs: listRuns(), active: activeRunIds() });
    if (route === "runs" && method === "POST") {
      const body = (await readBody(req)) as Record<string, unknown>;
      const cases = stringList(body.cases, "cases");
      // The spec reads the repo's cases.json, so that is what the run snapshot records.
      const all = readCasesFile(repoCasesFile()).cases;
      const unknown = cases.filter((id) => !all.some((c) => c.id === id));
      if (unknown.length)
        throw new HttpError(400, `The repo's cases.json has no case ${unknown.join(", ")}.`);
      const runId = startRun({
        repoRoot,
        cases,
        models: stringList(body.models, "models"),
        repeats: Number(body.repeats),
        concurrency: Number(body.concurrency ?? 1),
        // The page counts the runs of each How Much to Do option (runsOfCase).
        expected: typeof body.expected === "number" ? body.expected : undefined,
        caseSnapshot: all.filter((c: EvalCase) => cases.includes(c.id)),
      });
      return sendJson(res, 200, { runId });
    }
    if (route === "run" && method === "GET") return sendJson(res, 200, readRunDetail(q("run")));
    if (route === "report/runs" && method === "GET") {
      // The scorer reads the repo's cases.json, whichever file this page edits.
      const { cases } = readCasesFile(repoCasesFile());
      const scorable = new Set(cases.filter((c) => !c.disabled).map((c) => c.id));
      return sendJson(res, 200, { runs: readReportRuns(scorable) });
    }
    if (route === "run/text-locations" && method === "POST") {
      const runDir = resolveRunDir(q("run"));
      const body = (await readBody(req)) as { folder?: unknown; texts?: unknown };
      if (
        typeof body.folder !== "string" ||
        !fs.existsSync(path.join(runDir, body.folder, "run.json"))
      )
        throw new HttpError(400, "folder must name a run subfolder.");
      const texts = stringList(body.texts, "texts");
      return sendJson(res, 200, {
        locations: await locateTexts(path.join(runDir, body.folder), texts),
      });
    }
    if (route === "tool/default" && method === "PUT") {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (typeof body.tool !== "string" || typeof body.model !== "string")
        throw new HttpError(400, "Missing tool or model.");
      const recommended = stringList(body.recommended ?? [], "recommended");
      return sendJson(res, 200, {
        recommendedModelIds: saveToolDefault(repoRoot, body.tool, body.model, recommended),
      });
    }
    if (route === "review/summary" && method === "GET")
      return sendJson(res, 200, { cases: readReviewSummary() });
    if (route === "case/history" && method === "GET")
      return sendJson(res, 200, { runs: readCaseHistory(q("case")) });
    if (route === "run/progress" && method === "GET")
      return sendJson(res, 200, readProgress(q("run")));
    if (route === "run/stop" && method === "POST")
      return sendJson(res, 200, { stopped: stopProcess(`run:${q("run")}`) });
    if (route === "run/score" && method === "POST") {
      startScoring(repoRoot, q("run"));
      return sendJson(res, 200, { started: true });
    }
    if (route === "run/file" && method === "GET") {
      const runDir = resolveRunDir(q("run"));
      return sendFile(res, resolveInside(runDir, q("path")));
    }
    if (route === "run/rating" && method === "PUT") {
      const runDir = resolveRunDir(q("run"));
      const body = (await readBody(req)) as { folder?: unknown; rating?: unknown };
      if (
        typeof body.folder !== "string" ||
        !fs.existsSync(path.join(runDir, body.folder, "run.json"))
      )
        throw new HttpError(400, "folder must name a run subfolder.");
      let rating;
      try {
        rating = parseRating(body.rating);
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      return sendJson(res, 200, { ratings: saveRating(runDir, body.folder, rating) });
    }
    throw new HttpError(404, `No route ${method} ${url.pathname}.`);
  };

  return {
    name: "model-evals-manager",
    apply: "serve",
    config: () => ({
      server: {
        // The page writes cases.json and fixtures while it is
        // open, and a reload would throw away what the page holds. Nothing under
        // tests/model-evals is part of the app, so the watcher skips all of it
        // except the page's own source.
        watch: { ignored: [isModelEvalsDataPath] },
      },
      // Pre-bundle the page's dependencies at startup. Found later, they make
      // Vite re-optimize and reload mid-session, which breaks React's hooks.
      optimizeDeps: { entries: ["tests/model-evals/manager/index.html"] },
    }),
    configResolved(config) {
      repoRoot = config.root;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === "/model-evals" || url.pathname === "/model-evals/") {
          res.statusCode = 302;
          res.setHeader("Location", PAGE_PATH);
          res.end();
          return;
        }
        if (!url.pathname.startsWith(PREFIX)) return next();
        if (!isLocal(req))
          return sendJson(res, 403, { error: "Only this machine may use the model-evals API." });
        handle(req, res, url).catch((error: unknown) => {
          if (error instanceof HttpError)
            return sendJson(res, error.status, { error: error.message, ...error.body });
          console.error("[model-evals-manager]", error);
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        });
      });
    },
  };
};
