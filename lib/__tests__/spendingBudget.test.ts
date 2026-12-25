import { describe, expect, it } from "vitest";
import { SpendingBudget } from "../spendingBudget";

describe("SpendingBudget", () => {
  it("counts the requests that are under way", () => {
    const budget = new SpendingBudget(0.25);
    budget.reserve("a", 0.1);
    budget.reserve("b", 0.1);
    expect(() => budget.reserve("c", 0.1)).toThrow(/limit of \$0\.25/);
    budget.settle("a", 0.02);
    budget.reserve("c", 0.1);
    expect(budget.spentUsd).toBeCloseTo(0.02);
  });

  it("does not count one picture's earlier reservation against its next request", () => {
    const budget = new SpendingBudget(0.1);
    budget.reserve("a", 0.1);
    expect(() => budget.reserve("a", 0.1)).not.toThrow();
  });

  it("expects more of each request after one that cost more than its estimate", () => {
    const budget = new SpendingBudget(0.3);
    budget.reserve("a", 0.05);
    budget.settle("a", 0.2);
    expect(() => budget.reserve("b", 0.03)).toThrow(/limit/);
    expect(() => budget.reserve("c", 0.02)).not.toThrow();
  });

  it("makes all of a job whose pictures cost what was estimated, dear and cheap ones", () => {
    const budget = new SpendingBudget(0.18);
    ["a", "b", "c", "d"].forEach((id) => {
      budget.reserve(id, 0.04);
      budget.settle(id, 0.04);
    });
    expect(() => budget.reserve("e", 0.02)).not.toThrow();
  });

  it("counts the expected price when it never heard the real one", () => {
    const budget = new SpendingBudget(1);
    budget.reserve("a", 0.05);
    budget.settle("a", null);
    expect(budget.spentUsd).toBeCloseTo(0.05);
  });

  it("gives back what was reserved for a request that was not sent", () => {
    const budget = new SpendingBudget(0.1);
    budget.reserve("a", 0.1);
    budget.release("a");
    expect(() => budget.reserve("b", 0.1)).not.toThrow();
    expect(budget.spentUsd).toBe(0);
  });
});
