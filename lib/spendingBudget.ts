import { formatCost } from "./formatters";

/** Whether an amount is over the limit, by more than what adding fractions of a cent can cause. */
export const isOverLimit = (usd: number, limitUsd: number) => usd > limitUsd + 1e-6;

/**
 * What a job has spent, against the most that it may. Every request for a picture is reserved
 * here before it is sent, a request that is sent again included, so that no request starts
 * which is expected to take the job past its limit.
 *
 * A price is known only from the answer. So requests that are under way together can still
 * cost more than was expected of them, and from then on each request is expected to cost as
 * much as the dearest one so far.
 */
export class SpendingBudget {
  private readonly limitUsd: number;
  private readonly reservedUsdByJob = new Map<string, number>();
  private dearestUsd = 0;
  private spent = 0;

  constructor(limitUsd: number) {
    this.limitUsd = limitUsd;
  }

  /** What was charged, with the expected price for a request whose price we never heard. */
  get spentUsd(): number {
    return this.spent;
  }

  /** Make room for the next request for one picture, or throw when it does not fit. */
  reserve(id: string, expectedUsd: number) {
    this.reservedUsdByJob.delete(id);
    const nextUsd = Math.max(expectedUsd, this.dearestUsd);
    const reservedUsd = [...this.reservedUsdByJob.values()].reduce((sum, usd) => sum + usd, 0);
    if (isOverLimit(this.spent + reservedUsd + nextUsd, this.limitUsd)) {
      throw new Error(
        `Not made: ${formatCost(this.spent)} is spent, and another request could go past the limit of ${formatCost(this.limitUsd)}.`,
      );
    }
    this.reservedUsdByJob.set(id, nextUsd);
  }

  /** The reserved request is answered. `costUsd` is null when the answer does not say it. */
  settle(id: string, costUsd: number | null) {
    this.spent += costUsd ?? this.reservedUsdByJob.get(id) ?? 0;
    this.dearestUsd = Math.max(this.dearestUsd, costUsd ?? 0);
    this.reservedUsdByJob.delete(id);
  }

  /** Give back what was reserved for a request that was never sent. */
  release(id: string) {
    this.reservedUsdByJob.delete(id);
  }
}
