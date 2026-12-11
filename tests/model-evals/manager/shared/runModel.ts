// Run folders, ratings and cost estimates. Shared by the page and the
// dev-server middleware, so it imports nothing from Node or the browser.

import { IMPROVE_QUALITY_TOOL_ID, slugOf } from "./caseModel.ts";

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
  const rawRating = v.rating ?? null;
  if (
    rawRating !== null &&
    !(
      typeof rawRating === "number" &&
      Number.isInteger(rawRating) &&
      rawRating >= 0 &&
      rawRating <= 10
    )
  )
    throw new Error("rating must be a whole number from 0 to 10, or null.");
  // Checked above; TypeScript does not narrow through the negated test.
  const rating = rawRating as number | null;
  const rawVerdict = v.verdict ?? null;
  if (rawVerdict !== null && rawVerdict !== "pass" && rawVerdict !== "fail")
    throw new Error('verdict must be "pass", "fail" or null.');
  const verdict = rawVerdict as Rating["verdict"];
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

/**
 * The spec names each run's folder `<case>--<model with "/" as "_">--<repeat>`,
 * or `<case>--<model>--<option>--<repeat>` for a run of one option of a case
 * that runs every option (runsOfCase), with the option as slugOf gives it.
 */
export const runFolderName = (
  caseId: string,
  modelId: string,
  repeat: number,
  option?: string | null,
) => `${caseId}--${modelId.replace(/\//g, "_")}--${option ? `${slugOf(option)}--` : ""}${repeat}`;

export const parseRunFolderName = (
  name: string,
): { caseId: string; model: string; option: string | null; repeat: number } | null => {
  const parts = name.split("--");
  // A case id cannot hold "--" (CASE_ID_PATTERN), so the case is the first part.
  if (parts.length < 3 || parts.length > 4) return null;
  const repeat = Number(parts[parts.length - 1]);
  if (!Number.isInteger(repeat) || repeat < 1) return null;
  return {
    caseId: parts[0],
    model: parts[1],
    option: parts.length === 4 ? parts[2] : null,
    repeat,
  };
};

/**
 * Improve Quality's How Much to Do parameter (components/tools/tools-registry.ts).
 * Repeated here because the dev-server middleware cannot import the registry.
 */
export const IMPROVE_QUALITY_OPTION_PARAM = "changeAmount";

/**
 * Of `options`, the first of each set that `promptOf` gives the same prompt, in
 * the menu's order. A case whose picture the pixel check calls a line drawing
 * runs only these, because Sharpen and clean up and Recreate send a line
 * drawing the same line-drawing prompt.
 */
export const optionsWithDistinctPrompts = (
  options: readonly string[],
  promptOf: (option: string) => string,
): string[] => {
  const seen = new Set<string>();
  return options.filter((option) => {
    const prompt = promptOf(option);
    if (seen.has(prompt)) return false;
    seen.add(prompt);
    return true;
  });
};

/**
 * The runs one case makes on one model, for one repeat: the params of each and
 * the How Much to Do option it runs, if any. An Improve Quality case whose
 * params do not set How Much to Do runs once with each of `options` (the
 * parameter's options, in the menu's order); every other case runs once with
 * its own params.
 */
export const runsOfCase = (
  c: { tool: string; params?: Record<string, string> },
  options: readonly string[],
): { params: Record<string, string>; option: string | null }[] => {
  const params = c.params ?? {};
  if (
    c.tool !== IMPROVE_QUALITY_TOOL_ID ||
    !options.length ||
    params[IMPROVE_QUALITY_OPTION_PARAM]?.trim()
  )
    return [{ params, option: null }];
  return options.map((option) => ({
    params: { ...params, [IMPROVE_QUALITY_OPTION_PARAM]: option },
    option,
  }));
};

/**
 * The line the spec prints for one run as it queues and starts it:
 * "<case> | <model> | <repeat>", or "<case> | <model> | <option> | <repeat>".
 */
export const jobLabel = (caseId: string, model: string, repeat: number, option?: string | null) =>
  [caseId, model, ...(option ? [option] : []), String(repeat)].join(" | ");

export const parseJobLabel = (
  label: string,
): { caseId: string; model: string; option: string | null; repeat: number } | null => {
  const parts = label.trim().split(" | ");
  if (parts.length < 3 || parts.length > 4) return null;
  const repeat = Number(parts[parts.length - 1]);
  if (!Number.isInteger(repeat) || repeat < 1) return null;
  return {
    caseId: parts[0],
    model: parts[1],
    option: parts.length === 4 ? parts[2] : null,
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
  /** How many runs a case makes on one model for one repeat (runsOfCase); 1 when not given. */
  runsPerCase: (caseId: string) => number = () => 1,
): CostEstimate => {
  let runsUsd = 0;
  let guessed = 0;
  let runCount = 0;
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
      const runs = runsPerCase(caseId) * repeats;
      runsUsd += each * runs;
      runCount += runs;
    }
  return { runsUsd, scoringUsd: runCount * SCORING_USD_PER_RUN, runCount, guessed };
};

/** One case on one model, one repeat, as the Run tab lists it while a run goes. */
export interface JobProgress {
  case: string;
  model: string;
  /** The How Much to Do option the job runs, for an Improve Quality case that runs each one. */
  option: string | null;
  repeat: number;
  state: "waiting" | "running" | "ok" | "failed";
  seconds: number | null;
  costUsd: number | null;
  error: string | null;
}

/** One run, with its review, as the Models by tool report adds them up. */
export interface ReportRun {
  runId: string;
  folder: string;
  case: string;
  tool: string;
  model: string;
  costUsd: number | null;
  seconds: number | null;
  /** The run's error, when the app reported one. */
  error: string | null;
  /** The scorer's verdict from scores.json; null when the run has not been scored. */
  scorerPassed: boolean | null;
  /** The scorer's judge score, before any rating of the developer's; null when not judged. */
  judge: number | null;
  /**
   * The scorer has not scored the run, or its case asks for a judge and the run
   * has neither the judge's score nor a rating.
   */
  awaitingScore: boolean;
  /** The developer's rating and verdict from ratings.json. */
  rating: number | null;
  verdict: "pass" | "fail" | null;
}

/** One model's runs of one tool, added up. */
export interface ModelOnTool {
  model: string;
  runs: number;
  cases: number;
  /** Runs that came back with an error or no picture. */
  errors: number;
  /** Runs that the scorer has not scored, or that still wait for a judge's score or a rating. */
  awaitingScore: number;
  /** Runs with a verdict (the developer's, else the scorer's), and how many of those passed. */
  checked: number;
  passed: number;
  /** The mean of each run's score: the developer's rating where there is one, else the judge's. */
  meanScore: number | null;
  scored: number;
  meanRating: number | null;
  rated: number;
  meanJudge: number | null;
  meanCostUsd: number | null;
  meanSeconds: number | null;
}

const mean = (values: number[]) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

/** Each tool's runs, by model, from every run folder. */
export const summarizeByTool = (runs: ReportRun[]): Map<string, ModelOnTool[]> => {
  const byTool = new Map<string, Map<string, ReportRun[]>>();
  for (const run of runs) {
    const models = byTool.get(run.tool) ?? new Map<string, ReportRun[]>();
    const list = models.get(run.model) ?? [];
    list.push(run);
    models.set(run.model, list);
    byTool.set(run.tool, models);
  }
  const result = new Map<string, ModelOnTool[]>();
  for (const [tool, models] of byTool) {
    result.set(
      tool,
      [...models].map(([model, list]) => {
        const verdicts = list
          .map((r) => (r.verdict ? r.verdict === "pass" : r.scorerPassed))
          .filter((v): v is boolean => v !== null);
        const scores = list.map((r) => r.rating ?? r.judge).filter((v): v is number => v !== null);
        const ratings = list.map((r) => r.rating).filter((v): v is number => v !== null);
        const judges = list.map((r) => r.judge).filter((v): v is number => v !== null);
        const ok = list.filter((r) => !r.error);
        return {
          model,
          runs: list.length,
          cases: new Set(list.map((r) => r.case)).size,
          errors: list.length - ok.length,
          awaitingScore: list.filter((r) => r.awaitingScore).length,
          checked: verdicts.length,
          passed: verdicts.filter(Boolean).length,
          meanScore: mean(scores),
          scored: scores.length,
          meanRating: mean(ratings),
          rated: ratings.length,
          meanJudge: mean(judges),
          meanCostUsd: mean(ok.map((r) => r.costUsd).filter((v): v is number => v !== null)),
          meanSeconds: mean(ok.map((r) => r.seconds).filter((v): v is number => v !== null)),
        };
      }),
    );
  }
  return result;
};

/**
 * How far below the best mean score a cheaper model may be and still be picked.
 * score_model_evals.py's JUDGE_MARGIN is the same value; a test checks that they agree.
 */
export const JUDGE_MARGIN = 1;

/**
 * The model these evals favor, by the rule the scorer's report recommends by:
 * of the models with a score that passed every run that has a verdict and had
 * no errors, the cheapest whose mean score is within JUDGE_MARGIN of the best such
 * mean score (the audience cares more about cost than time). Only models that
 * ran as many of the tool's cases as the most-tested model are compared, so a
 * model with one lucky run does not win. Null when none qualifies.
 */
export const cheapestNearBest = (models: ModelOnTool[]): string | null => {
  const mostCases = Math.max(0, ...models.map((m) => m.cases));
  const eligible = models.filter(
    (m) =>
      m.cases === mostCases &&
      m.meanScore !== null &&
      // Every run has been scored and judged, so a model cannot win on the few
      // runs that have a score. A case that asks for no judge waits for no judge.
      m.awaitingScore === 0 &&
      m.errors === 0 &&
      m.passed === m.checked,
  );
  if (!eligible.length) return null;
  const best = Math.max(...eligible.map((m) => m.meanScore!));
  const near = eligible.filter((m) => m.meanScore! >= best - JUDGE_MARGIN);
  near.sort((a, b) => (a.meanCostUsd ?? Infinity) - (b.meanCostUsd ?? Infinity));
  return near[0].model;
};

/** Where a result picture draws one text (server/textLocate.ts). */
export interface TextLocation {
  /** The text that was looked for. */
  find: string;
  /** What the picture draws there, as the model reads it; null when not found. */
  drawn: string | null;
  /** Left, top, right and bottom, as fractions of the picture's size; null when not found. */
  box: [number, number, number, number] | null;
}
