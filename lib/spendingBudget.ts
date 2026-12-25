import { formatCost } from "./formatters";

/** Whether an amount is over the limit, by more than what adding fractions of a cent can cause. */
export const isOverLimit = (usd: number, limitUsd: number) => usd > limitUsd + 1e-6;

/**
 * What a job has spent, against the most that it may. Every request for a picture is reserved
 * here before it is sent, a request that is sent again included, so that no request starts
 * which is expected to take the job past its limit.
 *
 * A price is known only from the answer. So requests that are under way together can still
 * cost more than was expected of them. From then on, each request is expected to go over its
 * estimate in the same proportion as the worst one so far.
 */
export class SpendingBudget {
  private readonly limitUsd: number;
  /** For each picture whose request is reserved: its estimate, and what we set aside for it. */
  private readonly reservedByJob = new Map<string, { estimateUsd: number; usd: number }>();
  private worstOverrun = 1;
  private spent = 0;

  constructor(limitUsd: number) {
    this.limitUsd = limitUsd;
  }

  /** What was charged, with the expected price for a request whose price we never heard. */
  get spentUsd(): number {
    return this.spent;
  }

  /** Make room for the next request for one picture, or throw when it does not fit. */
  reserve(id: string, estimateUsd: number) {
    this.reservedByJob.delete(id);
    const usd = estimateUsd * this.worstOverrun;
    const reservedUsd = [...this.reservedByJob.values()].reduce((sum, r) => sum + r.usd, 0);
    if (isOverLimit(this.spent + reservedUsd + usd, this.limitUsd)) {
      throw new Error(
        `Not made: ${formatCost(this.spent)} is spent, and another request could go past the limit of ${formatCost(this.limitUsd)}.`,
      );
    }
    this.reservedByJob.set(id, { estimateUsd, usd });
  }

  /** The reserved request is answered. `costUsd` is null when the answer does not say it. */
  settle(id: string, costUsd: number | null) {
    const reserved = this.reservedByJob.get(id);
    this.reservedByJob.delete(id);
    this.spent += costUsd ?? reserved?.usd ?? 0;
    if (costUsd && reserved?.estimateUsd) {
      this.worstOverrun = Math.max(this.worstOverrun, costUsd / reserved.estimateUsd);
    }
  }

  /** Give back what was reserved for a request that was never sent. */
  release(id: string) {
    this.reservedByJob.delete(id);
  }
}
