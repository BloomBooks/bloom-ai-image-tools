import type { L10nFunc } from "../lib/localization";
import { hasReset, percentLeft } from "../lib/planLimits";
import type { SubscriptionStatus, SubscriptionUsageLimit } from "../lib/subscriptionHost";
import { formatResetTime } from "./describeSubscriptionError";

/** What a limit is called: "5-hour limit", or "Gemini Models, 7-day limit". */
export const describeLimitName = (
  l10n: L10nFunc,
  { periodMinutes, name }: SubscriptionUsageLimit,
): string => {
  const hours = Math.round((periodMinutes ?? 0) / 60);
  const period = !hours
    ? l10n("AiImageEditor.Plan.Limit", "Limit")
    : hours < 48
      ? l10n("AiImageEditor.Plan.LimitHours", "{0}-hour limit", String(hours))
      : l10n("AiImageEditor.Plan.LimitDays", "{0}-day limit", String(Math.round(hours / 24)));
  return name ? `${name}, ${period}` : period;
};

/** What is left of a limit, and until when. */
export const describeLimitLeft = (
  l10n: L10nFunc,
  limit: SubscriptionUsageLimit,
  now: number,
): string => {
  if (hasReset(limit, now)) {
    return l10n("AiImageEditor.Plan.HasReset", "Has started again since the last look");
  }
  const left = percentLeft(limit);
  const resets = limit.resetsAt === undefined ? null : formatResetTime(limit.resetsAt);
  if (left === 0) {
    return resets
      ? l10n("AiImageEditor.Plan.UsedUpUntil", "Used up until {0}", resets)
      : l10n("AiImageEditor.Plan.UsedUp", "Used up");
  }
  return resets
    ? l10n("AiImageEditor.Plan.LeftUntil", "{0}% left, resets {1}", String(left), resets)
    : l10n("AiImageEditor.Plan.Left", "{0}% left", String(left));
};

const WEEK_IN_MINUTES = 7 * 24 * 60;

/**
 * Google's program does not name the plan. Its manual says that only the starter quota, which
 * free and AI Plus accounts get, has a weekly limit and no shorter one.
 */
const isStarterQuota = ({ providerId, usage }: Partial<SubscriptionStatus>): boolean =>
  providerId === "google" &&
  Boolean(usage?.length) &&
  usage!.every((limit) => limit.periodMinutes === WEEK_IN_MINUTES);

/** The account that is signed in, a line for each part; empty when the provider does not say. */
export const describeAccount = (l10n: L10nFunc, status: Partial<SubscriptionStatus>): string[] => {
  const { email, plan, workspaceName } = status.account ?? {};
  if (!email) return [];
  return [
    plan
      ? l10n("AiImageEditor.Plan.SignedInAsWithPlan", "Signed in as {0}, {1} plan", email, plan)
      : isStarterQuota(status)
        ? l10n(
            "AiImageEditor.Plan.Google.SignedInWithStarterQuota",
            "Signed in as {0}, Starter quota (free or AI Plus)",
            email,
          )
        : l10n("AiImageEditor.Plan.SignedInAs", "Signed in as {0}", email),
    ...(workspaceName
      ? [l10n("AiImageEditor.Plan.Workspace", "Workspace: {0}", workspaceName)]
      : []),
  ];
};
