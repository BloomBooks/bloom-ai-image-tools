import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ISubscriptionHost, SubscriptionState, SubscriptionStatus } from "../subscriptionHost";
import { followSubscriptionStatuses, type SubscriptionKnowledge } from "../useSubscriptionStatuses";

const google = (state: SubscriptionState): SubscriptionStatus[] => [
  { providerId: "google", state, canInstall: true },
];

describe("followSubscriptionStatuses", () => {
  const getStatuses = vi.fn<ISubscriptionHost["getStatuses"]>();
  const onChange = vi.fn<(knowledge: SubscriptionKnowledge) => void>();
  let follower: ReturnType<typeof followSubscriptionStatuses>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    getStatuses.mockReset();
    onChange.mockReset();
    follower = followSubscriptionStatuses({ getStatuses }, onChange);
  });
  afterEach(() => {
    follower.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("asks until nothing is in a passing state, and tells only of what changed", async () => {
    getStatuses
      .mockImplementationOnce(() => Promise.resolve(google("checking")))
      .mockImplementationOnce(() => Promise.resolve(google("checking")))
      .mockImplementation(() => Promise.resolve(google("ready")));
    await follower.ask();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getStatuses).toHaveBeenCalledTimes(3);
    expect(onChange.mock.calls).toEqual([
      [{ statuses: google("checking"), isSettled: false }],
      [{ statuses: google("ready"), isSettled: true }],
    ]);
    await follower.ask({ recheck: true });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("does not let a slow older answer undo a newer one", async () => {
    let answerSlowly = (_statuses: SubscriptionStatus[]) => {};
    getStatuses
      .mockReturnValueOnce(new Promise((resolve) => (answerSlowly = resolve)))
      .mockResolvedValueOnce(google("ready"));
    const older = follower.ask();
    await follower.ask();
    answerSlowly(google("signed-out"));
    await older;
    expect(onChange.mock.calls).toEqual([[{ statuses: google("ready"), isSettled: true }]]);
  });

  it("settles when the host does not answer, and asks no more by itself", async () => {
    getStatuses.mockRejectedValue(new Error("no answer"));
    await follower.ask();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onChange.mock.calls).toEqual([[{ statuses: null, isSettled: true }]]);
    expect(getStatuses).toHaveBeenCalledTimes(1);
  });

  it("goes on waiting for an install when one answer is lost", async () => {
    getStatuses
      .mockResolvedValueOnce(google("installing"))
      .mockRejectedValueOnce(new Error("no answer"))
      .mockResolvedValue(google("signed-out"));
    await follower.ask();
    await vi.advanceTimersByTimeAsync(3000);
    expect(onChange).toHaveBeenLastCalledWith({ statuses: google("signed-out"), isSettled: true });
  });

  it("looks again when the person comes back, but only after a while", async () => {
    getStatuses.mockResolvedValue(google("ready"));
    await follower.ask();
    follower.onPageShown();
    expect(getStatuses).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    follower.onPageShown();
    expect(getStatuses).toHaveBeenLastCalledWith({ recheck: true });
  });
});
