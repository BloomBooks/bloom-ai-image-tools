// The page's calls to the middleware in ../server/plugin.ts.

import type { EvalCase, Problem } from "../shared/caseModel";
import type {
  CostHistory,
  JobProgress,
  Rating,
  Ratings,
  ReportRun,
  TextLocation,
} from "../shared/runModel";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown>,
  ) {
    super(message);
  }
}

const call = async <T>(method: string, route: string, body?: unknown): Promise<T> => {
  const response = await fetch(`/__model-evals/${route}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok)
    throw new ApiError(
      response.status,
      typeof data.error === "string"
        ? data.error
        : `${method} ${route} failed (${response.status})`,
      data,
    );
  return data as T;
};

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const fixtureUrl = (path: string) => `/__model-evals/file?${q({ path })}`;
export const runFileUrl = (run: string, path: string) =>
  `/__model-evals/run/file?${q({ run, path })}`;

export interface CasesResponse {
  cases: EvalCase[];
  version: string;
  file: string;
  isRepoFile: boolean;
}

export interface FixtureConflict {
  kind: "conflict";
  path: string;
  usedBy: string[];
  suggestedPath: string;
}

export interface RunSummary {
  id: string;
  dir: string;
  modified: string;
  runCount: number;
  expected: number | null;
  hasScores: boolean;
  ratedCount: number;
}

export interface RunJson {
  case: string;
  tool: string;
  /** A model id, or for an experiment that varies something else (a prompt), its label. */
  model: string;
  repeat: number;
  /** The tool's params as the spec sent them (absent in runs from before 2026-12-10). */
  params?: Record<string, string>;
  /** The reasoning level and quality the run asked for, when it asked for one. */
  reasoningLevel?: string;
  quality?: string;
  /** The model ids the app stored on the results. */
  modelRecorded?: string[];
  /** The pictures the run was given, copied into its folder (absent in runs from before 2026-12-09). */
  inputs?: { file: string; label: string; fixture: string }[];
  seconds?: number;
  costUsd?: number;
  results?: {
    file: string;
    width: number;
    height: number;
    role: "result" | "piece" | "source-sheet";
  }[];
  error?: string | null;
  appModelShown?: string | null;
  promptUsed?: string;
  /** Each OpenRouter request the run made (OpenRouterResponseRecord). */
  requests?: {
    url: string;
    model: string;
    status: number;
    /** The body sent, images replaced by a description; absent in runs from before 2026-12-09 evening. */
    request?: unknown;
  }[];
}

/**
 * One failed check in scores.json: the scorer's check name, its message and
 * any text the check looked for (failure() in score_model_evals.py), or in a
 * score from before the scorer named its checks, the message alone.
 */
export type ScorerFailure = string | { check: string; message: string; text?: string };

export interface Score {
  folder: string;
  passed?: boolean;
  failures?: ScorerFailure[];
  judge?: number;
  judgeProblems?: string;
  [key: string]: unknown;
}

export interface RunDetail {
  id: string;
  dir: string;
  runs: { folder: string; run: RunJson | null }[];
  request: { caseSnapshot?: EvalCase[]; models?: string[] } | null;
  scores: { scores?: Score[] } | null;
  ratings: Ratings;
}

/** One case's results across every run folder (server/runs.ts). */
export interface CaseReviewSummary {
  caseId: string;
  outputs: number;
  reviewed: number;
  newest: string;
  runIds: string[];
  snapshot: EvalCase | null;
}

/** One run folder's runs of one case, as the case page lists them. */
export interface CaseRunFolder {
  id: string;
  modified: string;
  startedAt: string | null;
  /** The case as this run ran it; null for a run from before runs kept a copy. */
  caseSnapshot: EvalCase | null;
  runs: { folder: string; run: RunJson | null }[];
  scores: Score[];
  ratings: Ratings;
}

export interface ProcessState {
  state: "running" | "exited" | "unknown";
  exitCode: number | null;
  log: string | null;
  logTail: string;
}

export interface Progress {
  id: string;
  expected: number | null;
  done: number;
  errored: number;
  hasScores: boolean;
  startedAt: string | null;
  /** Whether Playwright's copy of the app is serving and the cases have begun. */
  appStarted: boolean;
  jobs: JobProgress[];
  run: ProcessState;
  score: ProcessState;
}

export const api = {
  getCases: () => call<CasesResponse>("GET", "cases"),
  saveCases: (cases: EvalCase[], baseVersion: string) =>
    call<{ version: string }>("PUT", "cases", { cases, baseVersion }),
  getFixtures: () => call<{ fixtures: { path: string; usedBy: string[] }[] }>("GET", "fixtures"),
  uploadFixture: (body: {
    fileName: string;
    desiredName: string;
    dataBase64: string;
    overwrite: boolean;
  }) => call<{ path: string; reused: boolean; replaced?: boolean }>("POST", "fixtures", body),
  getCredit: () =>
    call<{
      error?: string;
      usage?: number | null;
      limit?: number | null;
      limitRemaining?: number | null;
    }>("GET", "credit"),
  getCostHistory: () => call<CostHistory>("GET", "cost-history"),
  listRuns: () => call<{ runs: RunSummary[]; active: string[] }>("GET", "runs"),
  startRun: (body: {
    cases: string[];
    models: string[];
    repeats: number;
    concurrency: number;
    /** How many runs that makes, counting each How Much to Do option (runsOfCase). */
    expected?: number;
  }) => call<{ runId: string }>("POST", "runs", body),
  getRun: (run: string) => call<RunDetail>("GET", `run?${q({ run })}`),
  getReportRuns: () => call<{ runs: ReportRun[] }>("GET", "report/runs"),
  /** Where a result draws each of `texts` (server/textLocate.ts). */
  locateTexts: (run: string, folder: string, texts: string[]) =>
    call<{ locations: TextLocation[] }>("POST", `run/text-locations?${q({ run })}`, {
      folder,
      texts,
    }),
  /** Makes `model` the tool's default in components/tools/tools-registry.ts. */
  setToolDefault: (body: { tool: string; model: string; recommended: string[] }) =>
    call<{ recommendedModelIds: string[] }>("PUT", "tool/default", body),
  getReviewSummary: () => call<{ cases: CaseReviewSummary[] }>("GET", "review/summary"),
  getCaseHistory: (caseId: string) =>
    call<{ runs: CaseRunFolder[] }>("GET", `case/history?${q({ case: caseId })}`),
  getProgress: (run: string) => call<Progress>("GET", `run/progress?${q({ run })}`),
  stopRun: (run: string) => call<{ stopped: boolean }>("POST", `run/stop?${q({ run })}`),
  score: (run: string) => call<{ started: boolean }>("POST", `run/score?${q({ run })}`),
  saveRating: (run: string, folder: string, rating: Rating) =>
    call<{ ratings: Ratings }>("PUT", `run/rating?${q({ run })}`, { folder, rating }),
};

export type { Problem };
