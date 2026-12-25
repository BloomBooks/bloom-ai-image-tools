import { describe, expect, it } from "vitest";
import { describeAccount, describeLimitLeft } from "../../components/planLimitText";
import { findNextReset, findTightestLimit, percentLeft } from "../planLimits";

const NOW = 1_000_000;
const fiveHours = { usedPercent: 40, periodMinutes: 300, resetsAt: NOW + 10 };
const week = { usedPercent: 70, periodMinutes: 10080, resetsAt: NOW + 1000 };
const l10n = (_id: string, english: string, p0 = "", p1 = "") =>
  english.replace("{0}", p0).replace("{1}", p1);

describe("findTightestLimit", () => {
  it("is the limit with the least left", () => {
    expect(findTightestLimit([fiveHours, week], NOW)).toBe(week);
    expect(findTightestLimit([{ ...fiveHours, usedPercent: 71 }, week], NOW)?.usedPercent).toBe(71);
  });

  it("passes over a limit that has reset since, however much of it was used", () => {
    const used = { ...week, usedPercent: 100, resetsAt: NOW - 1 };
    expect(findTightestLimit([fiveHours, used], NOW)).toBe(fiveHours);
    expect(findTightestLimit([used], NOW)).toBeNull();
  });

  it("is none when no limits are reported", () => {
    expect(findTightestLimit([], NOW)).toBeNull();
    expect(findTightestLimit(undefined, NOW)).toBeNull();
  });
});

it("finds the next reset that is still to come", () => {
  expect(findNextReset([week, fiveHours], NOW)).toBe(NOW + 10);
  expect(findNextReset([week, fiveHours], NOW + 500)).toBe(NOW + 1000);
  expect(findNextReset([{ usedPercent: 1 }], NOW)).toBeNull();
});

it("says 0% only when nothing is left", () => {
  expect(percentLeft({ usedPercent: 99.9 })).toBe(1);
  expect(percentLeft({ usedPercent: 100 })).toBe(0);
  expect(percentLeft({ usedPercent: 130 })).toBe(0);
});

it("never gives the old figure of a limit that has reset, and says when a used-up one ends", () => {
  expect(describeLimitLeft(l10n, week, NOW)).toMatch(/^30% left, resets /);
  expect(describeLimitLeft(l10n, week, NOW + 1000)).not.toMatch(/30%/);
  expect(describeLimitLeft(l10n, { ...week, usedPercent: 100 }, NOW)).toMatch(/^Used up until /);
});

describe("describeAccount", () => {
  const account = { email: "name@example.com" };
  const isCalledStarter = (status: Parameters<typeof describeAccount>[1]) =>
    describeAccount(l10n, { account, ...status }).some((line) => line.includes("Starter quota"));

  it("tells Google's starter quota by its having only a weekly limit", () => {
    expect(isCalledStarter({ providerId: "google", usage: [week] })).toBe(true);
    expect(isCalledStarter({ providerId: "google", usage: [fiveHours, week] })).toBe(false);
    expect(isCalledStarter({ providerId: "google", usage: [] })).toBe(false);
    expect(isCalledStarter({ providerId: "chatgpt", usage: [week] })).toBe(false);
  });
});
