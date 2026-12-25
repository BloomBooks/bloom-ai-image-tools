// The rules of the service itself, with a provider that starts no program.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { solidPng } from "../../../tests/plan-stand-ins/images.mjs";
import type { CheckResult, PlanProvider, SetupWork } from "../provider";
import { SubscriptionService } from "../service";

const PNG = solidPng(1, 1, [1, 2, 3]);
const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason as Error)),
  );

const createFakeProvider = (id: PlanProvider["id"]) => ({
  id,
  check: vi.fn<() => Promise<CheckResult>>().mockResolvedValue({ state: "ready" }),
  signIn: vi.fn<SetupWork>((signal) => untilAborted(signal)),
  makeImage: vi.fn<PlanProvider["makeImage"]>((_request, signal) => untilAborted(signal)),
  dispose: vi.fn<() => void>(),
});

let chatgpt: ReturnType<typeof createFakeProvider>;
let google: ReturnType<typeof createFakeProvider>;
let service: SubscriptionService;
const settle = () => vi.advanceTimersByTimeAsync(0);
const startImage = () => service.startImage({ providerId: "google", prompt: "a fox", images: [] });
const signalOf = (work: { mock: { calls: unknown[][] } }) =>
  work.mock.calls[0].find((argument) => argument instanceof AbortSignal)!;

beforeEach(() => {
  vi.useFakeTimers();
  chatgpt = createFakeProvider("chatgpt");
  google = createFakeProvider("google");
  service = new SubscriptionService([chatgpt, google], () => {});
});
afterEach(() => {
  service.dispose();
  vi.useRealTimers();
});

describe("an image", () => {
  it("is dropped when nobody asks about it any more", async () => {
    const forgotten = startImage();
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(signalOf(google.makeImage).aborted).toBe(true);
    expect(() => service.getJob(forgotten)).toThrow(/no such image/);
  });

  it("ends with a timeout when it takes too long, though the page still asks", async () => {
    const jobId = startImage();
    for (let minute = 0; minute < 7; minute++) {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(service.getJob(jobId)).toEqual({ state: "running" });
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.getJob(jobId)).toMatchObject({ state: "failed", error: { code: "timeout" } });
    google.makeImage.mockResolvedValueOnce(PNG);
    const next = startImage();
    await settle();
    expect(service.getJob(next)).toMatchObject({ state: "done" });
  });
});

it("stops everything on dispose", () => {
  startImage();
  service.signIn("chatgpt");
  return settle().then(() => {
    service.dispose();
    expect(signalOf(google.makeImage).aborted).toBe(true);
    expect(signalOf(chatgpt.signIn).aborted).toBe(true);
    expect(google.dispose).toHaveBeenCalled();
    expect(chatgpt.dispose).toHaveBeenCalled();
  });
});

describe("a look at the providers", () => {
  const checks = () => [chatgpt.check.mock.calls.length, google.check.mock.calls.length];
  const look = async (options?: Parameters<SubscriptionService["getStatuses"]>[0]) => {
    service.getStatuses(options);
    await settle();
    return checks();
  };

  it("asks only the provider that it is about, however lately that one was ready", async () => {
    expect(await look()).toEqual([1, 1]);
    expect(await look({ recheck: true, providerId: "google" })).toEqual([1, 2]);
    expect(await look({ recheck: true, providerId: "chatgpt" })).toEqual([2, 2]);
  });

  it("at all of them passes over one that was ready a moment ago, and no other", async () => {
    chatgpt.check.mockResolvedValue({ state: "signed-out" });
    expect(await look()).toEqual([1, 1]);
    expect(await look({ recheck: true })).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await look({ recheck: true })).toEqual([3, 2]);
  });

  it("does not write over a sign-in that began meanwhile", async () => {
    let answer = (_result: CheckResult) => {};
    google.check.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    service.getStatuses();
    service.signIn("google");
    answer({ state: "signed-out" });
    await settle();
    expect(service.getStatuses()[1].state).toBe("signing-in");
  });
});
