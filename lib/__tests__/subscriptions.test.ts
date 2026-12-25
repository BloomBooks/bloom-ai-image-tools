import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_TOOLS, TOOLS } from "../../components/tools/tools-registry";
import type { ImageRecord } from "../../types";
import { runBatchPool } from "../batchPool";
import {
  type ConnectionFacts,
  findConnectionProblem,
  loadChosenConnection,
  resolveConnection,
  saveChosenConnection,
} from "../connections";
import { createHttpSubscriptionHost } from "../httpSubscriptionHost";
import {
  getModelInfoById,
  getToolModelOptions,
  isPlanWeakAtTool,
  resolveToolModelId,
} from "../modelsCatalog";
import {
  type ISubscriptionHost,
  SubscriptionError,
  type SubscriptionErrorCode,
  subscriptionFailureEndsBatch,
  type SubscriptionImageRequest,
  type SubscriptionStatus,
} from "../subscriptionHost";
import { setPlanInUse } from "../subscriptionModels";
import { getGenerationPoolPolicy } from "../trackedToolRun";

const getImageDimensions = vi.fn();
vi.mock("../imageUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imageUtils")>()),
  getImageDimensions: () => getImageDimensions() as unknown,
}));
vi.mock("../imageProcessing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imageProcessing")>()),
  shrinkReferenceImage: (dataUrl: string) => Promise.resolve(dataUrl),
}));
const { runToolOnImage } = await import("../runToolOnImage");

const CHATGPT = "subscription/chatgpt";
const GOOGLE = "subscription/google";
const NANO_BANANA = "google/gemini-nano-banana-3";
const tool = (id: string) => ALL_TOOLS.find((candidate) => candidate.id === id)!;
const status = (
  providerId: SubscriptionStatus["providerId"],
  state: SubscriptionStatus["state"],
): SubscriptionStatus => ({ providerId, state, canInstall: false });
const failure = (providerId: SubscriptionStatus["providerId"], code: SubscriptionErrorCode) =>
  new SubscriptionError(providerId, { code, message: code });

afterEach(() => setPlanInUse(null));

describe("the engines that a tool offers", () => {
  const ids = (toolId: string) => getToolModelOptions(tool(toolId)).map((model) => model.id);

  it("are OpenRouter's when no plan is in use, and none of a plan's", () => {
    for (const each of TOOLS) {
      expect(ids(each.id).some((id) => id.startsWith("subscription/"))).toBe(false);
    }
    expect(ids("generate_image").length).toBeGreaterThan(1);
  });

  it("are only the plan's own, on the tools that its family can do", () => {
    setPlanInUse("google");
    expect(ids("generate_image")).toEqual([GOOGLE]);
    // OpenRouter's menu leaves Google's model out of this one, where it does poorly.
    expect(ids("improve_quality")).toEqual([GOOGLE]);
    expect(ids("make_gif")).toEqual([GOOGLE]);
    setPlanInUse("chatgpt");
    expect(ids("generate_image")).toEqual([CHATGPT]);
    expect(ids("improve_quality")).toEqual([CHATGPT]);
    expect(ids("make_gif")).toEqual([]);
  });

  it("come with a warning only on a plan that does the tool's job poorly", () => {
    const isWeak = (toolId: string) => isPlanWeakAtTool(tool(toolId));
    expect(isWeak("improve_quality")).toBe(false);
    setPlanInUse("google");
    expect(["improve_quality", "coloring_book", "custom"].map(isWeak)).toEqual([true, true, false]);
    setPlanInUse("chatgpt");
    expect(isWeak("improve_quality")).toBe(false);
  });

  it("never give a tool an OpenRouter model while a plan is in use", () => {
    for (const plan of ["google", "chatgpt"] as const) {
      setPlanInUse(plan);
      for (const each of TOOLS) {
        const saved = { [each.id]: NANO_BANANA };
        expect([`subscription/${plan}`, ""]).toContain(resolveToolModelId(each, saved));
      }
    }
  });

  it("go back to the remembered OpenRouter model when the plan is no longer in use", () => {
    const saved = { generate_image: NANO_BANANA };
    setPlanInUse("google");
    expect(resolveToolModelId(tool("generate_image"), saved)).toBe(GOOGLE);
    setPlanInUse(null);
    expect(resolveToolModelId(tool("generate_image"), saved)).toBe(NANO_BANANA);
  });
});

describe("resolveConnection", () => {
  const facts = (hasOpenRouterKey: boolean, ...ready: ("chatgpt" | "google")[]) => ({
    hasOpenRouterKey,
    statuses: ready.map((id) => status(id, "ready")),
  });

  it("is OpenRouter before any choice when there is a key, else a plan that is ready", () => {
    expect(resolveConnection(null, facts(true, "chatgpt", "google"))).toBe("openrouter");
    expect(resolveConnection(null, facts(false, "google"))).toBe("google");
    expect(resolveConnection(null, facts(false))).toBeNull();
  });

  it("keeps to the choice, whether or not it is ready", () => {
    expect(resolveConnection("google", facts(true, "chatgpt"))).toBe("google");
    expect(resolveConnection("openrouter", facts(false, "chatgpt", "google"))).toBe("openrouter");
  });
});

describe("findConnectionProblem", () => {
  const facts = (state: SubscriptionStatus["state"] | null): ConnectionFacts => ({
    hasOpenRouterKey: true,
    statuses: state && [status("google", state)],
  });
  const create = tool("generate_image");

  it("stops a tool on a plan that has no engine for it or is not ready, key or no key", () => {
    expect(findConnectionProblem(create, "google", facts("ready"), true)).toBeNull();
    expect(findConnectionProblem(create, "google", facts("ready"), false)).toBe("no-engine");
    expect(findConnectionProblem(create, "google", facts("signed-out"), true)).toBe("not-ready");
    expect(findConnectionProblem(create, "google", facts("error"), true)).toBe("not-ready");
    expect(findConnectionProblem(create, "google", facts("checking"), true)).toBe("checking");
    expect(findConnectionProblem(create, "google", facts(null), true)).toBe("checking");
  });

  it("lets a tool run that needs no connection", () => {
    const local = tool("remove_background");
    expect(findConnectionProblem(local, "google", facts("signed-out"), false)).toBeNull();
  });
});

it("remembers the choice, and passes over one that it does not know", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  });
  try {
    expect(loadChosenConnection()).toBeNull();
    saveChosenConnection("google");
    expect(loadChosenConnection()).toBe("google");
    stored.set([...stored.keys()][0], "somebody-else");
    expect(loadChosenConnection()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("a batch on a plan", () => {
  const runBatch = async (modelId: string, error: unknown) => {
    let running = 0;
    let mostAtOnce = 0;
    let asked = 0;
    await runBatchPool(
      ["a", "b", "c", "d", "e"],
      async (id) => {
        asked++;
        mostAtOnce = Math.max(mostAtOnce, ++running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
        if (id === "b") throw error;
      },
      {
        ...getGenerationPoolPolicy(modelId),
        // Even if the failure were taken for a passing one, there must be no second try.
        isRateLimited: () => true,
        signal: new AbortController().signal,
        wait: () => Promise.resolve(),
      },
    );
    return { mostAtOnce, asked };
  };

  it.each([GOOGLE, CHATGPT])("asks for one image at a time and never twice (%s)", async (id) => {
    expect(await runBatch(id, failure("google", "limit-reached"))).toEqual({
      mostAtOnce: 1,
      asked: 5,
    });
  });

  it("leaves OpenRouter batches as they were", async () => {
    const { mostAtOnce, asked } = await runBatch("google/gemini-nano-banana-3", new Error("busy"));
    expect(mostAtOnce).toBeGreaterThan(1);
    expect(asked).toBe(5 + 3);
  });

  it("ends at any failure of Google's, and at ChatGPT's when the rest would fail too", () => {
    expect(subscriptionFailureEndsBatch(failure("google", "no-image"))).toBe(true);
    expect(subscriptionFailureEndsBatch(failure("chatgpt", "limit-reached"))).toBe(true);
    expect(subscriptionFailureEndsBatch(failure("chatgpt", "no-image"))).toBe(false);
    expect(subscriptionFailureEndsBatch(new Error("other"))).toBe(false);
  });
});

describe("runToolOnImage on a plan", () => {
  const PICTURE = "data:image/png;base64,iVBORw0KGgo=";
  const makeImage = vi.fn<ISubscriptionHost["makeImage"]>();
  const host = { makeImage } as unknown as ISubscriptionHost;
  const record = (id: string, name?: string) => ({ id, name, imageData: PICTURE }) as ImageRecord;
  const run = (toolId: string, modelId: string, more: object = {}) =>
    runToolOnImage({
      tool: tool(toolId),
      toolModel: getModelInfoById(modelId),
      requiresEditImage: tool(toolId).editImage !== false,
      targetImage: tool(toolId).editImage !== false ? record("target") : null,
      params: { prompt: "a red hen", size: "4k", aspectRatio: "16:9" },
      constrainedReferences: [],
      reasoningByTool: {},
      qualityByTool: {},
      generationTiming: {
        lastDurationMs: null,
        promptDurationsByKey: {},
        toolDurationsByKey: {},
      },
      resolvedApiKey: undefined,
      subscriptionHost: host,
      useEnvDefaultModelId: false,
      signal: new AbortController().signal,
      onProgressStart: () => {},
      onPhase: () => {},
      ...more,
    });
  const sent = (): SubscriptionImageRequest => makeImage.mock.calls[0][0];

  beforeEach(() => {
    getImageDimensions.mockResolvedValue({ width: 1200, height: 800 });
    makeImage.mockReset();
    makeImage.mockResolvedValue(PICTURE);
  });

  it("needs no OpenRouter key and costs nothing there", async () => {
    const result = await run("generate_image", CHATGPT);
    expect(result).toMatchObject({ cost: 0, model: CHATGPT, shouldRefreshCredits: false });
    expect(sent()).toMatchObject({ providerId: "chatgpt", images: [], aspectRatio: "16:9" });
    expect(sent().prompt).toContain("a red hen");
    // It could not be honored, so it is not promised.
    expect(result.requestedSize).toBeUndefined();
  });

  it("names the pictures in the prompt, the one to edit first", async () => {
    await run("custom", CHATGPT, {
      params: { prompt: "add Maria" },
      constrainedReferences: [record("ref", "Maria")],
    });
    expect(sent().images).toHaveLength(2);
    expect(sent().prompt).toMatch(/1\. the image to edit\n2\. a reference image, showing "Maria"/);
  });

  it.each([GOOGLE, CHATGPT])(
    "lets %s keep the shape of the picture that it edits",
    async (model) => {
      await run("custom", model, { params: { prompt: "brighter" } });
      expect(sent().aspectRatio).toBeUndefined();
    },
  );

  it("asks for no size when it improves a picture", async () => {
    await run("improve_quality", CHATGPT, {
      params: {},
      hostSuggestedTarget: { width: 3000, height: 2000 },
    });
    expect(sent().prompt).not.toMatch(/pixels/);
  });

  it("refuses more pictures than ChatGPT takes, without asking", async () => {
    const references = ["1", "2", "3", "4", "5"].map((id) => record(id));
    await expect(
      run("custom", CHATGPT, { constrainedReferences: references }),
    ).rejects.toMatchObject({ code: "bad-input" });
    expect(makeImage).not.toHaveBeenCalled();
  });

  it("asks once, and passes on why there is no image", async () => {
    makeImage.mockRejectedValue(failure("google", "no-image"));
    await expect(run("generate_image", GOOGLE)).rejects.toMatchObject({ code: "no-image" });
    expect(makeImage).toHaveBeenCalledTimes(1);
  });
});

describe("createHttpSubscriptionHost", () => {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const answer = (body: object, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const host = createHttpSubscriptionHost("/x", { pollMs: 1 });
  const request: SubscriptionImageRequest = { providerId: "google", prompt: "a fox", images: [] };
  const urls = () => fetchMock.mock.calls.map(([url]) => url);

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks for the image once, then waits for it", async () => {
    const jobs = [{ state: "running" }, { state: "running" }, { state: "done", image: "data:x" }];
    fetchMock.mockImplementation((url) =>
      url === "/x/images" ? answer({ jobId: "7" }) : answer(jobs.shift()!),
    );
    const { signal } = new AbortController();
    expect(await host.makeImage(request, { signal })).toBe("data:x");
    expect(urls()).toEqual(["/x/images", ...Array<string>(3).fill("/x/images/status")]);
  });

  it("rejects with the host's reason", async () => {
    fetchMock.mockImplementation((url) =>
      url === "/x/images"
        ? answer({ jobId: "7" })
        : answer({ state: "failed", error: { code: "limit-reached", message: "m", resetsAt: 5 } }),
    );
    const { signal } = new AbortController();
    await expect(host.makeImage(request, { signal })).rejects.toMatchObject({
      providerId: "google",
      code: "limit-reached",
      resetsAt: 5,
    });
  });

  it("stops the host's work when the person cancels", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation((url) => {
      if (url === "/x/images/status") controller.abort();
      return answer(url === "/x/images" ? { jobId: "7" } : { state: "running" });
    });
    await expect(host.makeImage(request, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(urls().at(-1)).toBe("/x/images/cancel");
  });
});
