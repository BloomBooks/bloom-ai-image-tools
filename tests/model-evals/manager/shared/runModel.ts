// Run folders, ratings and cost estimates. Shared by the page and the
// dev-server middleware, so it imports nothing from Node or the browser.

/**
 * A person's rating of one run, kept in <run folder>/ratings.json under the run
 * subfolder's name: {"<case>--<model>--<repeat>": Rating}.
 */
export interface Rating {
  /** 0 (useless) to 10 (flawless), or null when not rated yet. */
  rating: number | null;
  /** The person's verdict, which overrides the scorer's; null leaves the scorer's. */
  verdict: "pass" | "fail" | null;
  note: string;
}

export type Ratings = Record<string, Rating>;

export const isEmptyRating = (r: Rating) =>
  r.rating === null && r.verdict === null && !r.note.trim();

/** The rating as sent by the page, checked; throws an Error that says what is wrong. */
export const parseRating = (value: unknown): Rating => {
  if (typeof value !== "object" || value === null) throw new Error("A rating must be an object.");
  const v = value as Record<string, unknown>;
  const rating = v.rating ?? null;
  if (
    rating !== null &&
    !(typeof rating === "number" && Number.isInteger(rating) && rating >= 0 && rating <= 10)
  )
    throw new Error("rating must be a whole number from 0 to 10, or null.");
  const verdict = v.verdict ?? null;
  if (verdict !== null && verdict !== "pass" && verdict !== "fail")
    throw new Error('verdict must be "pass", "fail" or null.');
  const note = v.note ?? "";
  if (typeof note !== "string") throw new Error("note must be text.");
  return { rating, verdict, note };
};

/**
 * ratings.json with one run's rating set. An empty rating removes the run's
 * entry. Other entries, including ones this page does not understand, are kept.
 */
export const mergeRating = (existing: unknown, folder: string, rating: Rating): Ratings => {
  const base: Ratings =
    typeof existing === "object" && existing !== null && !Array.isArray(existing)
      ? { ...(existing as Ratings) }
      : {};
  if (isEmptyRating(rating)) delete base[folder];
  else base[folder] = { rating: rating.rating, verdict: rating.verdict, note: rating.note };
  return base;
};

/** The spec names each run's folder `<case>--<model with "/" as "_">--<repeat>`. */
export const runFolderName = (caseId: string, modelId: string, repeat: number) =>
  `${caseId}--${modelId.replace(/\//g, "_")}--${repeat}`;

export const parseRunFolderName = (
  name: string,
): { caseId: string; model: string; repeat: number } | null => {
  const parts = name.split("--");
  if (parts.length < 3) return null;
  const repeat = Number(parts[parts.length - 1]);
  if (!Number.isInteger(repeat) || repeat < 1) return null;
  return {
    caseId: parts.slice(0, -2).join("--"),
    model: parts[parts.length - 2],
    repeat,
  };
};

/** Mean cost of past runs, from every run.json found. */
export interface CostHistory {
  /** Keyed by `${caseId}|${modelId}`. */
  byCaseAndModel: Record<string, { meanUsd: number; runs: number }>;
  byModel: Record<string, { meanUsd: number; runs: number }>;
}

/** When no run of a model has been seen: the middle of the skill's $0.04-0.25 per run. */
export const UNKNOWN_MODEL_RUN_USD = 0.15;
/** The scorer's reading and judging calls, per run, from the skill. */
export const SCORING_USD_PER_RUN = 0.02;

export interface CostEstimate {
  runsUsd: number;
  scoringUsd: number;
  runCount: number;
  /** How many (case, model) pairs fell back to a guess rather than past runs of that pair. */
  guessed: number;
}

export const estimateCost = (
  caseIds: string[],
  modelIds: string[],
  repeats: number,
  history: CostHistory,
  freeModelIds: string[] = [],
): CostEstimate => {
  let runsUsd = 0;
  let guessed = 0;
  for (const caseId of caseIds)
    for (const modelId of modelIds) {
      let each: number;
      if (freeModelIds.includes(modelId)) each = 0;
      else {
        const exact = history.byCaseAndModel[`${caseId}|${modelId}`];
        if (exact) each = exact.meanUsd;
        else {
          guessed += 1;
          each = history.byModel[modelId]?.meanUsd ?? UNKNOWN_MODEL_RUN_USD;
        }
      }
      runsUsd += each * repeats;
    }
  const runCount = caseIds.length * modelIds.length * repeats;
  return { runsUsd, scoringUsd: runCount * SCORING_USD_PER_RUN, runCount, guessed };
};

/** One case on one model, one repeat, as the Run tab lists it while a run goes. */
export interface JobProgress {
  case: string;
  model: string;
  repeat: number;
  state: "waiting" | "running" | "ok" | "failed";
  seconds: number | null;
  costUsd: number | null;
  error: string | null;
}
