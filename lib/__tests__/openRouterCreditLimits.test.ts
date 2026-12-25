import { describe, expect, it } from "vitest";
import { describeCreditLimits, findTightestCreditLimit } from "../openRouterCreditLimits";

const l10n = (_id: string, english: string, p0 = "", p1 = "") =>
  english.replace("{0}", p0).replace("{1}", p1);
const status = {
  limit: 50,
  limitRemaining: 5,
  limitReset: null,
  accountTotalCredits: 200,
  accountRemainingCredits: 100,
};
const percents = (changes: Partial<Parameters<typeof describeCreditLimits>[1]>) =>
  describeCreditLimits(l10n, { ...status, ...changes }).map((line) => line.percentLeft);

describe("describeCreditLimits", () => {
  it("measures the key against its own limit, and the account against its own credits", () => {
    const [key, account] = describeCreditLimits(l10n, status);
    expect(key.percentLeft).toBe(10);
    expect(key.left).toMatch(/5\.00 left of .*50\.00/);
    expect(account.percentLeft).toBe(50);
    expect(account.left).toMatch(/100\.00 left of .*200\.00/);
  });

  it("never lets the account's credits stand in for the limit of a key that has none", () => {
    expect(percents({ limit: null, limitRemaining: null })).toEqual([null, 50]);
  });

  it("leaves the account out when the key may not read it", () => {
    expect(percents({ accountTotalCredits: null, accountRemainingCredits: null })).toEqual([10]);
  });

  it("names the period after which the key's limit starts again", () => {
    const names = ["daily", "weekly", "monthly", null].map(
      (limitReset) => describeCreditLimits(l10n, { ...status, limitReset })[0].name,
    );
    expect(new Set(names).size).toBe(4);
  });

  it("shows an empty bar for a limit or an account of zero", () => {
    expect(
      percents({
        limit: 0,
        limitRemaining: 0,
        accountTotalCredits: 0,
        accountRemainingCredits: 0,
      }),
    ).toEqual([0, 0]);
  });
});

describe("findTightestCreditLimit", () => {
  const tightest = (changes: Partial<typeof status>) =>
    findTightestCreditLimit(describeCreditLimits(l10n, { ...status, ...changes }))?.remaining;

  it("is the one with the least money left, not the emptier bar", () => {
    expect(tightest({ limit: 10, limitRemaining: 5, accountRemainingCredits: 20 })).toBe(5);
    expect(tightest({ limit: 50, limitRemaining: 40, accountRemainingCredits: 3 })).toBe(3);
  });

  it("passes over a key without a limit", () => {
    const account = describeCreditLimits(l10n, { ...status, limit: null, limitRemaining: null });
    expect(findTightestCreditLimit(account)?.remaining).toBe(100);
  });
});
