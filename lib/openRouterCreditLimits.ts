import { formatCreditsValue } from "./formatters";
import type { L10nFunc } from "./localization";
import type { OpenRouterKeyStatus } from "./openRouterKeyStatus";

export interface CreditLimit {
  name: string;
  /** What is left, in words. */
  left: string;
  /** Null when there is nothing to measure against. */
  percentLeft: number | null;
  /** In dollars; null when there is no limit. */
  remaining: number | null;
}

const percent = (remaining: number, total: number) =>
  total > 0 ? Math.min(100, Math.max(0, (remaining / total) * 100)) : 0;

const nameKeyLimit = (l10n: L10nFunc, limitReset: string | null): string => {
  switch (limitReset) {
    case "daily":
      return l10n("AiImageEditor.Credits.KeyLimitDaily", "This key's daily limit");
    case "weekly":
      return l10n("AiImageEditor.Credits.KeyLimitWeekly", "This key's weekly limit");
    case "monthly":
      return l10n("AiImageEditor.Credits.KeyLimitMonthly", "This key's monthly limit");
    default:
      return l10n("AiImageEditor.Credits.KeyLimit", "This key's limit");
  }
};

/**
 * The two things that can each stop a run on OpenRouter: the limit that the person set on this
 * key, and the credits of the whole account, which all of its keys share. OpenRouter lets only
 * some keys read the account's credits, and for the others that line is left out.
 */
export const describeCreditLimits = (
  l10n: L10nFunc,
  status: Pick<
    OpenRouterKeyStatus,
    "limit" | "limitRemaining" | "limitReset" | "accountTotalCredits" | "accountRemainingCredits"
  >,
): CreditLimit[] => {
  const { limit, limitRemaining, limitReset, accountTotalCredits, accountRemainingCredits } =
    status;
  const describeLeft = (remaining: number, total: number) =>
    l10n(
      "AiImageEditor.Credits.AmountLeftOfAmount",
      "{0} left of {1}",
      formatCreditsValue(remaining),
      formatCreditsValue(total),
    );
  const lines: CreditLimit[] = [];
  if (limit === null) {
    lines.push({
      name: nameKeyLimit(l10n, null),
      left: l10n("AiImageEditor.Credits.NoKeyLimit", "None set"),
      percentLeft: null,
      remaining: null,
    });
  } else if (limitRemaining !== null) {
    lines.push({
      name: nameKeyLimit(l10n, limitReset),
      left: describeLeft(limitRemaining, limit),
      percentLeft: percent(limitRemaining, limit),
      remaining: limitRemaining,
    });
  }
  if (accountTotalCredits !== null && accountRemainingCredits !== null) {
    lines.push({
      name: l10n("AiImageEditor.Credits.WholeAccount", "Your whole OpenRouter account"),
      left: describeLeft(accountRemainingCredits, accountTotalCredits),
      percentLeft: percent(accountRemainingCredits, accountTotalCredits),
      remaining: accountRemainingCredits,
    });
  }
  return lines;
};

/**
 * The limit that will stop the person first. That is the one with the least money left, however
 * full its bar is: $5 of a $10 key runs out before $20 of a $500 account.
 */
export const findTightestCreditLimit = (
  limits: CreditLimit[],
): { percentLeft: number; remaining: number } | null =>
  limits
    .flatMap(({ percentLeft, remaining }) =>
      percentLeft === null || remaining === null ? [] : [{ percentLeft, remaining }],
    )
    .sort((a, b) => a.remaining - b.remaining)[0] ?? null;
