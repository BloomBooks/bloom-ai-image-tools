// The service and both providers, run against stand-ins for the companies' programs
// (tests/plan-stand-ins). None of this reaches the real programs or anybody's plan.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionProviderId, SubscriptionState } from "../../../lib/subscriptionHost";
import { solidPng } from "../../../tests/plan-stand-ins/images.mjs";
import type { InputImage } from "../provider";
import { SubscriptionService } from "../service";
import { createStandInProviders } from "../standIns";

const SCRIPTS_FOLDER = path.resolve("vite-plugins/subscriptions");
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

const starts = () => calls("starts.jsonl") as { program: string; command: string; pid: number }[];
const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const picture = (...color: [number, number, number]) => solidPng(4, 4, color).toString("base64");
const asDataUrl = (base64: string) => `data:image/png;base64,${base64}`;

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
  service = new SubscriptionService(createStandInProviders(computer, SCRIPTS_FOLDER), (message) =>
    log.push(message),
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

  it("asks for no image when it is cancelled while the files are being written", async () => {
    const [, google] = createStandInProviders(computer, SCRIPTS_FOLDER);
    const controller = new AbortController();
    const image: InputImage = {
      type: "png",
      get bytes() {
        controller.abort();
        return solidPng(4, 4, [9, 9, 9]);
      },
    };
    await expect(
      google.makeImage({ prompt: "a fox", images: [image] }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(starts().map(({ command }) => command)).not.toContain("-p");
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
      { usedPercent: 28, periodMinutes: 300, resetsAt: 4102300000000 },
      { usedPercent: 9, periodMinutes: 10080, resetsAt: 4102600000000 },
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
    const [during] = service.getStatuses({ recheck: true, providerId: "chatgpt" });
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

  it("passes the pictures of an edit in order, and removes its copies afterwards", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    const pictures = [picture(250, 0, 0), picture(0, 250, 0), picture(0, 0, 250)];
    const job = await makeImage({ providerId: "chatgpt", images: pictures.map(asDataUrl) });
    expect(job).toMatchObject({ state: "done" });
    const [{ images }] = calls("codex-calls.jsonl") as {
      images: { path: string; base64: string }[];
    }[];
    expect(images.map(({ base64 }) => base64)).toEqual(pictures);
    await vi.waitFor(() => expect(existsSync(path.dirname(images[0].path))).toBe(false), 5000);
  });

  it("refuses more pictures than Codex takes, without starting it", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    const images = Array<string>(6).fill(asDataUrl(picture(1, 2, 3)));
    expect(await failureOf({ providerId: "chatgpt", images })).toMatchObject({ code: "bad-input" });
    expect(starts()).toEqual([]);
  });

  it("gives the page no sign-in address but OpenAI's", async () => {
    put("installed-codex");
    put("codex-sign-in-waits");
    await waitFor("chatgpt", "signed-out");
    for (const address of ["https://auth.openai.com.evil.example/", "http://auth.openai.com/"]) {
      put("codex-sign-in-url", address);
      service.signIn("chatgpt");
      await waitFor("chatgpt", "error");
      expect(statusOf("chatgpt").error).toMatchObject({ during: "sign-in", code: "failed" });
      expect(statusOf("chatgpt").signInUrl).toBeUndefined();
    }
  });

  it("can make another image at once after one is cancelled", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    put("codex-lingers");
    put("codex-behavior.json", '{"image":"never"}');
    const first = service.startImage({ providerId: "chatgpt", prompt: "a", images: [] });
    await vi.waitFor(() => expect(calls("codex-calls.jsonl")).toHaveLength(1), 8000);
    service.cancelJob(first);
    rmSync(path.join(computer, "codex-behavior.json"));
    // Codex would take 5 seconds to be given up on, if it were asked to end by itself.
    await vi.waitFor(() => service.startImage({ providerId: "chatgpt", prompt: "b", images: [] }), {
      timeout: 3000,
    });
    expect(isRunning(starts()[0].pid)).toBe(false);
    await vi.waitFor(() => expect(calls("codex-calls.jsonl")).toHaveLength(2), 8000);
  });

  it("gives a finished image without waiting for Codex to end, and stops it on dispose", async () => {
    put("installed-codex");
    put("codex-plan", "plus");
    put("codex-lingers");
    expect(await makeImage({ providerId: "chatgpt" })).toMatchObject({ state: "done" });
    const [{ pid }] = starts();
    expect(isRunning(pid)).toBe(true);
    service.dispose();
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 1000);
  });

  it("tells why there is no image, and when a used-up limit ends", async () => {
    put("installed-codex");
    expect(await failureOf({ providerId: "chatgpt" })).toMatchObject({ code: "not-signed-in" });
    put("codex-plan", "plus");
    put("codex-behavior.json", '{"image":"limit"}');
    expect(await failureOf({ providerId: "chatgpt" })).toMatchObject({
      code: "limit-reached",
      resetsAt: 4102600000000,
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
    service.getStatuses({ recheck: true, providerId: "google" });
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

  it("does not keep a quota that it began to read before an image was made", async () => {
    put("installed-agy");
    put("signed-in");
    put("agy-quota-left", "0.8");
    put("agy-usage-delay-ms", "4000");
    const [, google] = createStandInProviders(computer, SCRIPTS_FOLDER);
    const slowCheck = google.check();
    await vi.waitFor(() => expect(usageReads()).toBe(1), 8000);
    await google.makeImage({ prompt: "a fox", images: [] }, new AbortController().signal);
    await slowCheck;
    expect(usageReads()).toBe(1);

    rmSync(path.join(computer, "agy-usage-delay-ms"));
    put("agy-quota-left", "0.7");
    expect((await google.check()).usage![0].usedPercent).toBeCloseTo(30);
  });
});

it(
  "gives neither program its own company's API keys, which could be billed",
  { timeout: 60_000 },
  async () => {
    for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]) {
      vi.stubEnv(name, "a-key");
    }
    try {
      put("installed-agy");
      put("installed-codex");
      for (const providerId of ["google", "chatgpt"] as const) {
        await waitFor(providerId, "signed-out");
        service.signIn(providerId);
        await waitFor(providerId, "ready");
        expect(await makeImage({ providerId })).toMatchObject({ state: "done" });
      }
    } finally {
      vi.unstubAllEnvs();
    }
    expect(new Set(starts().map(({ program, command }) => `${program} ${command}`))).toEqual(
      new Set(["agy login", "agy usage", "agy models", "agy -p", "codex app-server"]),
    );
    // Each still sees the keys of the other company, which shows that the stand-ins do look.
    for (const { program, apiKeys } of calls("starts.jsonl")) {
      expect(apiKeys).toEqual(
        program === "agy"
          ? ["OPENAI_API_KEY", "CODEX_API_KEY"]
          : ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
      );
    }
  },
);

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
