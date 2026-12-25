// The service and both providers, run against stand-ins for the companies' programs
// (tests/plan-stand-ins). None of this reaches the real programs or anybody's plan.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionProviderId, SubscriptionState } from "../../../lib/subscriptionHost";
import { solidPng } from "../../../tests/plan-stand-ins/images.mjs";
import { SubscriptionService } from "../service";
import { createStandInProviders } from "../standIns";

let computer = "";
let service: SubscriptionService;
const log: string[] = [];

const put = (name: string, content = "") => writeFileSync(path.join(computer, name), content);
const calls = (name: string): Record<string, unknown>[] => {
  const file = path.join(computer, name);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};
const statusOf = (id: SubscriptionProviderId) =>
  service.getStatuses().find((status) => status.providerId === id)!;
const waitFor = (id: SubscriptionProviderId, state: SubscriptionState) =>
  vi.waitFor(() => expect(statusOf(id).state).toBe(state), { timeout: 15_000, interval: 50 });

const makeImage = async (request: object) => {
  const jobId = service.startImage({ prompt: "a fox", images: [], ...request });
  for (;;) {
    const job = service.getJob(jobId);
    if (job.state !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
const failureOf = async (request: object) => {
  const job = await makeImage(request);
  return job.state === "failed" ? job.error : null;
};

beforeEach(() => {
  computer = mkdtempSync(path.join(tmpdir(), "plan-stand-ins-"));
  log.length = 0;
  service = new SubscriptionService(
    createStandInProviders(computer, path.resolve("vite-plugins/subscriptions")),
    (message) => log.push(message),
  );
});
afterEach(async () => {
  service.dispose();
  await vi.waitFor(() => rmSync(computer, { recursive: true, force: true }), { timeout: 5000 });
});

describe("setting up Google's Antigravity", { timeout: 30_000 }, () => {
  it("goes from not installed, through installing and signing in, to ready", async () => {
    await waitFor("google", "not-installed");
    expect(statusOf("google").canInstall).toBe(true);

    service.install("google");
    expect(statusOf("google").state).toBe("installing");
    await vi.waitFor(() => expect(statusOf("google").log?.length).toBeGreaterThan(0), 5000);
    await waitFor("google", "signed-out");

    service.signIn("google");
    expect(statusOf("google").state).toBe("signing-in");
    await waitFor("google", "ready");
  });

  it("says what went wrong when the installer fails, without the secrets in its output", async () => {
    put("installer-fails");
    await waitFor("google", "not-installed");
    service.install("google");
    await waitFor("google", "error");
    const { error } = statusOf("google");
    expect(error).toMatchObject({ during: "install", code: "failed" });
    expect(error!.details).toContain("Failed to download binary");
    expect(`${error!.details} ${log.join(" ")}`).not.toContain("ya29");
  });

  it("goes back to where it was when the install is cancelled", async () => {
    await waitFor("google", "not-installed");
    service.install("google");
    await vi.waitFor(() => expect(statusOf("google").log?.length).toBeGreaterThan(0), 5000);
    service.cancelSetup("google");
    await waitFor("google", "not-installed");
  });

  it("refuses a second install while one runs, and an install of Codex", async () => {
    await waitFor("google", "not-installed");
    service.install("google");
    expect(() => service.install("google")).toThrow(/under way/);
    expect(() => service.install("chatgpt")).toThrow(/cannot be installed/);
  });
});

describe("making an image with a Google plan", { timeout: 30_000 }, () => {
  beforeEach(() => {
    put("installed-agy");
    put("signed-in");
  });

  it("asks for one image, with the prompt as it is and the pictures in order", async () => {
    const prompt = 'A fox says "50% & more" --model x\n/usage\n<é>';
    const image = `data:image/png;base64,${solidPng(4, 4, [9, 9, 9]).toString("base64")}`;
    const job = await makeImage({
      providerId: "google",
      prompt,
      images: [image, image],
      aspectRatio: "16:9",
    });
    expect(job).toMatchObject({ state: "done", image: /^data:image\/png;base64,/ });
    expect(calls("agy-calls.jsonl")).toMatchObject([
      {
        prompt,
        imagePaths: [/input-1\.png$/, /input-2\.png$/].map((name) => expect.stringMatching(name)),
        aspectRatio: "16:9",
        model: "gemini-4-hydrogen-low",
        skipsPermissions: false,
      },
    ]);
  });

  it("gets one image from an agent that tries to make two", async () => {
    put("agy-behavior.json", '{"image":"twice"}');
    expect(await makeImage({ providerId: "google" })).toMatchObject({ state: "done" });
    expect(calls("agy-calls.jsonl")).toMatchObject([{ imagesMade: 1 }]);
  });

  it.each([
    ["limit", "limit-reached"],
    ["none", "no-image"],
  ])("does not ask again after a failure (%s)", async (image, code) => {
    put("agy-behavior.json", JSON.stringify({ image }));
    expect(await failureOf({ providerId: "google" })).toMatchObject({ code });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls("agy-calls.jsonl")).toHaveLength(1);
  });

  it("refuses a second image while one is being made", async () => {
    const first = makeImage({ providerId: "google" });
    await expect(makeImage({ providerId: "google" })).rejects.toThrow(/still making/);
    expect(await first).toMatchObject({ state: "done" });
    expect(calls("agy-calls.jsonl")).toHaveLength(1);
  });

  it("stops the program when the image is cancelled, and can then make another", async () => {
    put("agy-behavior.json", '{"delayMs":20000}');
    const jobId = service.startImage({ providerId: "google", prompt: "a fox", images: [] });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    service.cancelJob(jobId);
    put("agy-behavior.json", "{}");
    await vi.waitFor(() => service.startImage({ providerId: "google", prompt: "b", images: [] }), {
      timeout: 5000,
    });
    await vi.waitFor(() => expect(calls("agy-calls.jsonl")).toMatchObject([{ prompt: "b" }]), 8000);
  });
});

describe("ChatGPT", { timeout: 30_000 }, () => {
  it("goes from signed out to ready, and reports the plan's limits", async () => {
    put("installed-codex");
    await waitFor("chatgpt", "signed-out");
    service.signIn("chatgpt");
    await vi.waitFor(
      () => expect(statusOf("chatgpt").signInUrl).toMatch(/^https:\/\/auth\.openai\.com\//),
      5000,
    );
    await waitFor("chatgpt", "ready");
    expect(statusOf("chatgpt").usage).toEqual([
      { usedPercent: 28, periodMinutes: 300, resetsAt: 1798300000000 },
      { usedPercent: 9, periodMinutes: 10080, resetsAt: 1798600000000 },
    ]);
  });

  it("can cancel a sign-in that nobody finishes", async () => {
    put("installed-codex");
    put("codex-sign-in-waits");
    await waitFor("chatgpt", "signed-out");
    service.signIn("chatgpt");
    await vi.waitFor(() => expect(statusOf("chatgpt").signInUrl).toBeTruthy(), 5000);
    service.cancelSetup("chatgpt");
    await waitFor("chatgpt", "signed-out");
  });

  it("says that the free plan makes no images", async () => {
    put("installed-codex");
    put("codex-plan", "free");
    await waitFor("chatgpt", "error");
    expect(statusOf("chatgpt")).toMatchObject({
      error: { code: "not-included-in-plan" },
      account: { email: "name@example.com", plan: "Free" },
    });
  });

  it("says which account is signed in, with its plan and workspace", async () => {
    put("installed-codex");
    put("codex-plan", "edu_pro");
    put("codex-workspace", "Hen House");
    await waitFor("chatgpt", "ready");
    expect(statusOf("chatgpt").account).toEqual({
      email: "name@example.com",
      plan: "Edu pro",
      workspaceName: "Hen House",
    });
  });

  it("keeps the last limits while it reads them again, and says that it does", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    await waitFor("chatgpt", "ready");
    put("codex-used-percent", "60");
    const [during] = service.getStatuses({ recheck: true });
    expect(during).toMatchObject({ state: "ready", isRefreshing: true });
    expect(during.usage![0].usedPercent).toBe(28);
    await vi.waitFor(() => expect(statusOf("chatgpt").isRefreshing).toBeUndefined(), 10_000);
    expect(statusOf("chatgpt").usage![0].usedPercent).toBe(60);
  });

  it("makes an image with the prompt as it is", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    const prompt = 'A "fox"\nand a hen';
    expect(await makeImage({ providerId: "chatgpt", prompt })).toMatchObject({ state: "done" });
    expect(calls("codex-calls.jsonl")).toEqual([{ prompt, images: [] }]);
  });

  it("tells why there is no image, and when a used-up limit ends", async () => {
    put("installed-codex");
    expect(await failureOf({ providerId: "chatgpt" })).toMatchObject({ code: "not-signed-in" });
    put("codex-plan", "plus");
    put("codex-behavior.json", '{"image":"limit"}');
    expect(await failureOf({ providerId: "chatgpt" })).toMatchObject({
      code: "limit-reached",
      resetsAt: 1798600000000,
    });
    put("codex-behavior.json", '{"image":"no-image"}');
    expect(await failureOf({ providerId: "chatgpt" })).toMatchObject({
      code: "no-image",
      details: expect.stringContaining("The request was refused.") as string,
    });
  });
});

describe("Google's account and quota", { timeout: 30_000 }, () => {
  const usageReads = () => readFileSync(path.join(computer, "agy-usage-reads"), "utf8").length;
  const recheck = async () => {
    service.getStatuses({ recheck: true });
    await vi.waitFor(() => expect(statusOf("google").isRefreshing).toBeUndefined(), 10_000);
  };

  it("says who is signed in and what is left, and reads that anew only after an image", async () => {
    put("installed-agy");
    put("signed-in");
    put("agy-quota-left", "0.8");
    await waitFor("google", "ready");
    expect(statusOf("google").account).toEqual({ email: "someone@example.com" });
    expect(statusOf("google").usage).toMatchObject([
      { name: "Gemini Models", periodMinutes: 10080 },
    ]);
    expect(statusOf("google").usage![0].usedPercent).toBeCloseTo(20);

    await recheck();
    await recheck();
    expect(usageReads()).toBe(1);

    put("agy-quota-left", "0.7");
    await makeImage({ providerId: "google" });
    await recheck();
    expect(usageReads()).toBe(2);
    expect(statusOf("google").usage![0].usedPercent).toBeCloseTo(30);
  });
});

it("keeps emails out of the log and the error details", { timeout: 60_000 }, async () => {
  for (const name of ["installed-agy", "signed-in", "installed-codex"]) put(name);
  put("codex-plan", "plus");
  await waitFor("google", "ready");
  await waitFor("chatgpt", "ready");
  put("agy-behavior.json", '{"image":"limit"}');
  put("codex-behavior.json", '{"image":"no-image"}');
  const failures = [
    await failureOf({ providerId: "google" }),
    await failureOf({ providerId: "chatgpt" }),
  ];
  expect(failures.every((failure) => failure?.details)).toBe(true);
  expect(log.length).toBeGreaterThan(0);
  expect(JSON.stringify([log, failures])).not.toContain("@example.com");
});

it("refuses a request that is not an image request", () => {
  const start = (request: object) => () => service.startImage(request);
  const good = { providerId: "google", prompt: "a fox", images: [] };
  expect(start({ ...good, providerId: "other" })).toThrow();
  expect(start({ ...good, prompt: " " })).toThrow();
  expect(start({ ...good, images: ["C:\\secret.png"] })).toThrow();
  expect(start({ ...good, images: ["data:image/png;base64,aGVsbG8="] })).toThrow();
  expect(start({ ...good, aspectRatio: '1:1"' })).toThrow();
});
