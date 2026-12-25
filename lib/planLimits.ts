import type { SubscriptionUsageLimit } from "./subscriptionHost";

/** How much of a limit is left, from 0 to 100. It is 0 only when nothing at all is left. */
export const percentLeft = ({ usedPercent }: SubscriptionUsageLimit): number => {
  const left = Math.min(100, 100 - usedPercent);
  return left <= 0 ? 0 : Math.max(1, Math.round(left));
};

/** Whether the limit has started afresh since it was read, so that its figure means nothing now. */
export const hasReset = ({ resetsAt }: SubscriptionUsageLimit, now: number): boolean =>
  resetsAt !== undefined && resetsAt <= now;

/** The limit that will stop the person first: of those still current, the one with least left. */
export const findTightestLimit = (
  limits: readonly SubscriptionUsageLimit[] | undefined,
  now: number,
): SubscriptionUsageLimit | null =>
  (limits ?? [])
    .filter((limit) => !hasReset(limit, now))
    .reduce<SubscriptionUsageLimit | null>(
      (tightest, limit) =>
        !tightest || limit.usedPercent > tightest.usedPercent ? limit : tightest,
      null,
    );

/** When the next of these limits starts afresh; null when none says so. */
export const findNextReset = (
  limits: readonly SubscriptionUsageLimit[] | undefined,
  now: number,
): number | null => {
  const times = (limits ?? []).flatMap(({ resetsAt }) =>
    resetsAt !== undefined && resetsAt > now ? [resetsAt] : [],
  );
  return times.length ? Math.min(...times) : null;
};
