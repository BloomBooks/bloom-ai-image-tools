import {
  type AnalyticsProperties,
  buildGenerateEventProperties,
  type GenerateEventContext,
} from "./analyticsEvents";
import {
  BATCH_CONCURRENCY,
  BATCH_RATE_LIMIT_MAX_RETRIES,
  resolveBatchRetryDelaysMs,
} from "./batchPool";
import {
  MissingApiKeyError,
  runToolOnImage,
  type RunToolOnImageArgs,
  type RunToolOnImageResult,
} from "./runToolOnImage";
import { OpenRouterApiError } from "../services/openRouterService";
import { SubscriptionError } from "./subscriptionHost";
import { getSubscriptionModel } from "./subscriptionModels";

/**
 * How a generation attempt ended, for analytics. Kept to a small set of values rather than the
 * error text, which is unbounded and can quote the model or the user. "no api key", "rate
 * limited" and "insufficient credits" are separated out because each points at a different fix.
 */
export const classifyGenerationFailure = (error: unknown): string => {
  if (error instanceof MissingApiKeyError) return "no api key";
  if (isAbortError(error)) return "cancelled";
  if (isRateLimitedError(error)) return "rate limited";
  if (error instanceof OpenRouterApiError && error.reason === "insufficient-credits") {
    return "insufficient credits";
  }
  // A small set of values, like the rest: "not signed in", "limit reached" and so on.
  if (error instanceof SubscriptionError) return error.code.replaceAll("-", " ");
  return "error";
};

/** Whether an error says that the run was cancelled. */
export const isAbortError = (error: unknown): boolean =>
  (error as { name?: unknown } | null | undefined)?.name === "AbortError";

/** Whether an error says that the service is busy, so that the same request can work later. */
const isRateLimitedError = (error: unknown): boolean =>
  error instanceof OpenRouterApiError && error.reason === "rate-limited";

/**
 * How a pool of generations behaves (see runBatchPool), whether the window or a run without it
 * started them. The caller adds its signal, and how it waits.
 *
 * A model that the person's own plan pays for makes one image at a time and is never asked
 * again by itself: the allowance is small, and Google's terms do not allow more.
 */
export const getGenerationPoolPolicy = (modelId: string | null | undefined) => {
  const usesPlan = Boolean(getSubscriptionModel(modelId));
  return {
    concurrency: usesPlan ? 1 : BATCH_CONCURRENCY,
    retryDelaysMs: resolveBatchRetryDelaysMs(),
    maxRetries: usesPlan ? 0 : BATCH_RATE_LIMIT_MAX_RETRIES,
    isRateLimited: isRateLimitedError,
    isAbortError,
  };
};

/** What the generate event needs to know beyond the arguments of the run itself. */
export type TrackedRunContext = Pick<
  GenerateEventContext,
  "batch" | "batchSize" | "slotId" | "launchedBookImageId" | "bookImageSlotIds" | "targetSlotEmpty"
>;

/**
 * Run one generation, telling `report` how the attempt went. Only the generation call is
 * wrapped, not what the caller does with the result, so there is exactly one event per attempt:
 * a later post-processing failure is not a failed generation -- the model already ran and was
 * paid for. Retries inside a batch run legitimately arrive as separate attempts.
 *
 * `report` must not throw: these calls sit either side of the generation, and telling the host
 * about one must never be able to affect it.
 *
 * `attempts` counts the attempts of the session that actually reached a model, so the host can
 * tell a first try from a tenth -- someone still generating on their tenth attempt is telling us
 * something about output quality that a plain total never would.
 */
export const runToolOnImageReporting = async (
  args: RunToolOnImageArgs,
  context: TrackedRunContext,
  attempts: { count: number },
  report: (properties: AnalyticsProperties) => void,
): Promise<RunToolOnImageResult> => {
  // Not every "generation" costs anything: remove_background is done locally, and the free
  // Local Dummy model can be picked for any tool. Counting those alongside paid ones would
  // inflate the totals and drag average cost down. They are tagged rather than skipped -- the
  // usage is still worth knowing, it just has to be filterable. The rule for a local-only tool
  // is the one modelsCatalog uses, remove_background included; the model-level case is caught
  // by spentCredits on success, which is the only thing that knows for certain.
  const common = buildGenerateEventProperties({
    ...context,
    tool: args.tool,
    params: args.params,
    toolModel: args.toolModel ?? null,
    reasoningByTool: args.reasoningByTool,
    qualityByTool: args.qualityByTool,
    referenceCount: args.constrainedReferences.length,
    hasTargetImage: Boolean(args.targetImage),
    runsLocally: args.tool.id === "remove_background" || !!args.tool.localOnly,
  });
  try {
    const result = await runToolOnImage(args);
    report({
      ...common,
      result: "success",
      attemptNumber: ++attempts.count,
      durationSeconds: Number.isFinite(result.durationMs)
        ? Math.round(result.durationMs / 1000)
        : 0,
      costUSD: Number.isFinite(result.cost) ? Number(result.cost.toFixed(4)) : 0,
      // The one field that knows whether real OpenRouter credit was actually spent.
      spentCredits: !!result.shouldRefreshCredits,
    });
    return result;
  } catch (error) {
    const outcome = classifyGenerationFailure(error);
    // A missing API key is thrown before anything is sent, so it must not consume an attempt
    // number. Otherwise clicking Apply a few times without credentials would push every later,
    // real generation up the count and blunt exactly the "still trying on the tenth go" signal
    // the number exists for. The event is still worth sending -- it says someone tried to
    // generate and was stopped by the key -- it just reports the count so far.
    report({
      ...common,
      result: outcome,
      attemptNumber: outcome === "no api key" ? attempts.count : ++attempts.count,
    });
    throw error;
  }
};
