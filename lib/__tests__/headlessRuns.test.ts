import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditImageOptions } from "../../services/openRouterService";
import type { IBloomHostFiles, IBloomHostInitPayload } from "../../services/host/BloomHostBridge";
import { TOOLS } from "../../components/tools/tools-registry";
import type {
  HeadlessEstimateReply,
  HeadlessRequest,
  HeadlessRunReply,
  HeadlessToolsReply,
} from "../headlessRuns";

const editImage = vi.fn();
vi.mock("../../services/openRouterService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/openRouterService")>()),
  editImage: (...args: unknown[]) => editImage(...args),
}));
const fetchKeyStatus = vi.fn();
vi.mock("../openRouterKeyStatus", () => ({
  fetchOpenRouterKeyStatus: (...args: unknown[]) => fetchKeyStatus(...args),
}));
// Reading pictures needs a browser.
vi.mock("../imageUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imageUtils")>()),
  getImageDimensions: () => Promise.resolve({ width: 1000, height: 800 }),
  ensureDataUrl: () => Promise.resolve("data:image/png;base64,c291cmNl"),
}));

// The catalog holds the free test model only on localhost, and decides that as it loads.
vi.stubGlobal("window", { location: { hostname: "localhost" } });
const { handleHeadlessRequest, resolveHeadlessParams, canRunHeadless } =
  await import("../headlessRuns");
const { LOCAL_DUMMY_MODEL_ID } = await import("../localModels");

const kPrintStyle = "print-black-and-white";
const credits = {
  copyrightNotice: "Copyright 2020, Ann",
  creator: "Ann",
  licenseUrl: "http://creativecommons.org/licenses/by/4.0/",
};
const makeInit = (overrides: Partial<IBloomHostInitPayload> = {}): IBloomHostInitPayload =>
  ({
    book: { id: "b", title: "A Book" },
    bookImages: ["p1:0", "p2:0", "p3:0"].map((id) => ({
      id,
      src: `http://localhost/${id}.png`,
      pageLabel: id,
      credits,
      fingerprint: `what ${id} shows`,
    })),
    references: [],
    httpBase: "http://localhost/api",
    sessionToken: "t",
    apiKey: "secret-key",
    ...overrides,
  }) as IBloomHostInitPayload;

const makeFiles = () => {
  const store = new Map<string, string>();
  const files = {
    getFile: (name: string) => Promise.resolve(store.get(name) ?? null),
    putFile: (name: string, data: string) => {
      store.set(name, data);
      return Promise.resolve();
    },
    deleteFile: () => Promise.resolve(),
    clearAllFiles: () => Promise.resolve(),
  } satisfies IBloomHostFiles;
  return { store, files };
};

const styleRequest = (overrides: Partial<HeadlessRequest> = {}): HeadlessRequest => ({
  init: makeInit(),
  action: "run",
  toolId: "change_style",
  params: { styleId: kPrintStyle },
  imageIds: ["p1:0", "p2:0", "p3:0"],
  maxCostUsd: 100,
  ...overrides,
});

const estimateTotal = async (request: HeadlessRequest) =>
  ((await handleHeadlessRequest(
    { ...request, action: "estimate" },
    makeFiles().files,
  )) as HeadlessEstimateReply)!.totalUsd!;

/** What editImage does when OpenRouter answers with a picture, or only bills for the answer. */
const bill = (options: EditImageOptions, cost: number) =>
  options.onResponse!({
    url: "",
    model: "m",
    status: 200,
    usage: { cost },
    imageCount: 1,
    request: null,
  });
const answerWithPicture =
  (cost: number) =>
  (...args: unknown[]) => {
    bill(args[4] as EditImageOptions, cost);
    return Promise.resolve({
      imageData: "data:image/png;base64,cmVzdWx0",
      images: ["data:image/png;base64,cmVzdWx0"],
      duration: 1000,
      cost,
      model: "m",
    });
  };

beforeEach(() => {
  fetchKeyStatus.mockReset();
  fetchKeyStatus.mockResolvedValue({ limitRemaining: 5, accountRemainingCredits: 3 });
  editImage.mockReset();
  editImage.mockImplementation(answerWithPicture(0.02));
});

describe("what can run without the window", () => {
  it("lists the style for printing and the tools that make one picture from one", async () => {
    const reply = (await handleHeadlessRequest(
      { init: makeInit(), action: "tools" },
      makeFiles().files,
    )) as HeadlessToolsReply;
    const ids = reply.tools.map((tool) => tool.id);
    expect(ids).toContain("change_style");
    expect(ids).toContain("improve_quality");
    // Each of these needs a reference, or makes something other than one picture.
    expect(ids).not.toContain("apply_localized_characters");
    expect(ids).not.toContain("make_gif");
    expect(ids).not.toContain("generate_image");
    expect(reply.artStyles.map((style) => style.id)).toContain(kPrintStyle);
    expect(
      reply.tools
        .find((tool) => tool.id === "change_style")!
        .parameters.find((p) => p.artStyleIds?.includes(kPrintStyle))!.required,
    ).toBe(true);
    // Change Style does not take this one, and no other tool here takes a style.
    expect(reply.artStyles.map((style) => style.id)).not.toContain("coloring-book-page");
  });

  it("offers the free test model only when the host shows developer tools", async () => {
    const modelsWith = async (showDeveloperTools: boolean) => {
      const reply = (await handleHeadlessRequest(
        { init: makeInit({ showDeveloperTools }), action: "tools" },
        makeFiles().files,
      )) as HeadlessToolsReply;
      return reply.tools.flatMap((tool) => tool.models.map((model) => model.id));
    };
    expect(await modelsWith(true)).toContain(LOCAL_DUMMY_MODEL_ID);
    expect(await modelsWith(false)).not.toContain(LOCAL_DUMMY_MODEL_ID);
  });
});

describe("resolveHeadlessParams", () => {
  const changeStyle = TOOLS.find((tool) => tool.id === "change_style")!;
  const improveQuality = TOOLS.find((tool) => tool.id === "improve_quality")!;

  it("does not choose an art style by itself", () => {
    expect(() => resolveHeadlessParams(changeStyle, {})).toThrow(/needs the parameter "styleId"/);
  });
  it("refuses a style, an option and a name that do not exist", () => {
    expect(() => resolveHeadlessParams(changeStyle, { styleId: "black-and-white" })).toThrow(
      /print-black-and-white/,
    );
    expect(() => resolveHeadlessParams(improveQuality, { changeAmount: "A lot" })).toThrow(
      /Sharpen and clean up/,
    );
    expect(() => resolveHeadlessParams(changeStyle, { style: kPrintStyle })).toThrow(/styleId/);
  });
  it("fills in the defaults", () => {
    expect(resolveHeadlessParams(improveQuality, {}).changeAmount).toBe("Sharpen and clean up");
  });
  it("can be satisfied for every tool offered", () => {
    const offered = TOOLS.filter(canRunHeadless);
    expect(offered.length).toBeGreaterThan(3);
    offered.forEach((tool) => {
      const given = Object.fromEntries(
        tool.parameters
          .filter((p) => !p.optional && (p.type === "art-style" || !p.defaultValue))
          .map((p) => [p.name, p.type === "art-style" ? kPrintStyle : "something"]),
      );
      expect(() => resolveHeadlessParams(tool, given)).not.toThrow();
    });
  });
});

describe("estimate", () => {
  it("gives the total of the whole job and the credit left, and makes nothing", async () => {
    const { files, store } = makeFiles();
    const reply = (await handleHeadlessRequest(
      styleRequest({ action: "estimate" }),
      files,
    )) as HeadlessEstimateReply;
    expect(reply.costsMoney).toBe(true);
    expect(reply.pictures).toHaveLength(3);
    expect(reply.pictures[0].usd).toBeGreaterThan(0);
    expect(reply.totalUsd).toBeCloseTo(reply.pictures[0].usd! * 3);
    expect(reply.creditLeftUsd).toBe(3);
    expect(reply.refusal).toBeNull();
    expect(editImage).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it("says that a run over the limit would be refused", async () => {
    const reply = (await handleHeadlessRequest(
      styleRequest({ action: "estimate", maxCostUsd: 0.001 }),
      makeFiles().files,
    )) as HeadlessEstimateReply;
    expect(reply.refusal?.reason).toBe("over-limit");
  });

  it("works when the person has not connected the editor", async () => {
    const reply = (await handleHeadlessRequest(
      styleRequest({ action: "estimate", init: makeInit({ apiKey: null }) }),
      makeFiles().files,
    )) as HeadlessEstimateReply;
    expect(reply.refusal?.reason).toBe("not-connected");
    expect(reply.totalUsd).toBeGreaterThan(0);
    expect(fetchKeyStatus).not.toHaveBeenCalled();
  });

  it("uses the model that the person chose for the tool in this book", async () => {
    const { files, store } = makeFiles();
    const tools = (await handleHeadlessRequest(
      { init: makeInit(), action: "tools" },
      files,
    )) as HeadlessToolsReply;
    const models = tools.tools.find((tool) => tool.id === "change_style")!.models;
    const chosen = models[1].id;
    store.set(
      "state.json",
      JSON.stringify({
        version: (await import("../../services/persistence/constants")).IMAGE_TOOLS_STATE_VERSION,
        appState: { history: [], referenceImageIds: [] },
        modelByTool: { change_style: chosen },
      }),
    );
    const reply = (await handleHeadlessRequest(
      styleRequest({ action: "estimate" }),
      files,
    )) as HeadlessEstimateReply;
    expect(reply.model.id).toBe(chosen);
    const again = (await handleHeadlessRequest(
      { init: makeInit(), action: "tools" },
      files,
    )) as HeadlessToolsReply;
    expect(again.tools.find((tool) => tool.id === "change_style")!.models[0].id).toBe(chosen);
  });
});

describe("run", () => {
  it("adds each result and the picture it came from to history, with the credits", async () => {
    const { files, store } = makeFiles();
    const progress: string[] = [];
    const reply = (await handleHeadlessRequest(styleRequest(), files, (done, total) =>
      progress.push(`${done}/${total}`),
    )) as HeadlessRunReply;
    expect(reply.failures).toEqual([]);
    expect(reply.results.map((result) => result.imageId).sort()).toEqual(["p1:0", "p2:0", "p3:0"]);
    expect(reply.spentUsd).toBeCloseTo(0.06);
    expect(progress[0]).toBe("0/3");
    expect(progress.at(-1)).toBe("3/3");

    const { resultId, imageId } = reply.results[0];
    expect(store.get(`history/${resultId}.png`)).toBe("data:image/png;base64,cmVzdWx0");
    const sidecar = JSON.parse(store.get(`history/${resultId}.json`)!);
    expect(sidecar).toMatchObject({
      toolId: "change_style",
      incomingSlotId: imageId,
      sourceStyleId: kPrintStyle,
      sourceFingerprint: `what ${imageId} shows`,
      credits,
    });
    const original = JSON.parse(store.get(`history/${sidecar.parentId}.json`)!);
    expect(original).toMatchObject({ origin: "bookOriginal", incomingSlotId: imageId, credits });
    // The key must never reach the book's folder, nor the host's reply.
    expect([...store.values(), JSON.stringify(reply)].join()).not.toContain("secret-key");
  });

  it("asks the model for the chosen style", async () => {
    await handleHeadlessRequest(styleRequest({ imageIds: ["p1:0"] }), makeFiles().files);
    expect(editImage.mock.calls[0][1]).toContain("Black-and-white technical-pen illustration");
  });

  it("reports the same analytics events as the window", async () => {
    const reply = (await handleHeadlessRequest(
      styleRequest(),
      makeFiles().files,
    )) as HeadlessRunReply;
    expect(reply.analyticsEvents.map(({ event }) => event)).toEqual([
      "AI Image Editor Batch Run",
      ...Array(3).fill("AI Image Editor Generate"),
      "AI Image Editor Batch Run",
    ]);
    expect(reply.analyticsEvents[1].properties).toMatchObject({
      tool: "change_style",
      result: "success",
      spentCredits: true,
      batchSize: 3,
    });
  });

  it("does not start when the estimate is over the limit", async () => {
    const total = await estimateTotal(styleRequest());
    await expect(
      handleHeadlessRequest(styleRequest({ maxCostUsd: total * 0.9 }), makeFiles().files),
    ).rejects.toThrow(/more than the limit/);
    expect(editImage).not.toHaveBeenCalled();
  });

  it("does not start without a limit, without a key, or in a Playground book", async () => {
    const refusal = (overrides: Partial<HeadlessRequest>) =>
      expect(handleHeadlessRequest(styleRequest(overrides), makeFiles().files)).rejects;
    await refusal({ maxCostUsd: undefined }).toThrow(/the most that a run may cost/);
    await refusal({ init: makeInit({ apiKey: null }) }).toThrow(/not connected/);
    await refusal({ init: makeInit({ playgroundMode: true }) }).toThrow(/Playground/);
    expect(editImage).not.toHaveBeenCalled();
  });

  it("stops before the picture that would go past the limit", async () => {
    const total = await estimateTotal(styleRequest());
    // Each picture costs the whole limit, though the estimate said that all three fit.
    editImage.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return answerWithPicture(total)(...args);
    });
    const ids = Array.from({ length: 6 }, (_, i) => `p${i}:0`);
    const init = makeInit({
      bookImages: ids.map((id) => ({ id, src: `http://localhost/${id}.png` })),
    });
    const reply = (await handleHeadlessRequest(
      styleRequest({ init, imageIds: ids, maxCostUsd: total * 2 }),
      makeFiles().files,
    )) as HeadlessRunReply;
    // The four that start together are paid for before anything is known of their cost.
    expect(reply.results).toHaveLength(4);
    expect(reply.failures).toHaveLength(2);
    expect(reply.failures[0].error).toMatch(/past the limit/);
  });

  it("runs a job whose estimate is exactly the limit, whatever the rounding", async () => {
    const total = await estimateTotal(styleRequest());
    const reply = (await handleHeadlessRequest(
      styleRequest({ maxCostUsd: total - 1e-12 }),
      makeFiles().files,
    )) as HeadlessRunReply;
    expect(reply.results).toHaveLength(3);
  });

  it("refuses a limit that is not an amount", async () => {
    for (const maxCostUsd of [NaN, Infinity, -1, "5" as unknown as number, null as never]) {
      await expect(
        handleHeadlessRequest(styleRequest({ maxCostUsd }), makeFiles().files),
      ).rejects.toThrow(/number of US dollars/);
    }
    expect(editImage).not.toHaveBeenCalled();
  });

  it("makes a picture that is named twice only once", async () => {
    const reply = (await handleHeadlessRequest(
      styleRequest({ imageIds: ["p1:0", "p2:0", "p1:0"] }),
      makeFiles().files,
    )) as HeadlessRunReply;
    expect(editImage).toHaveBeenCalledTimes(2);
    expect(reply.results.map((result) => result.imageId)).toEqual(["p1:0", "p2:0"]);
  });

  it("does not ask again for a picture when that could go past the limit", async () => {
    const one = styleRequest({ imageIds: ["p1:0"] });
    const total = await estimateTotal(one);
    let requests = 0;
    // As editImage does: an answer without a picture is charged for, and asked for again.
    editImage.mockImplementation((...args) => {
      const options = args[4] as EditImageOptions;
      for (;;) {
        options.beforeRequest!();
        requests += 1;
        bill(options, total);
      }
    });
    const reply = (await handleHeadlessRequest(
      { ...one, maxCostUsd: total * 2.5 },
      makeFiles().files,
    )) as HeadlessRunReply;
    expect(requests).toBe(2);
    expect(reply.failures[0].error).toMatch(/past the limit/);
    expect(reply.spentUsd).toBeCloseTo(total * 2);
  });

  it("counts what was charged for an answer that held no picture", async () => {
    editImage.mockImplementationOnce((...args) => {
      bill(args[4] as EditImageOptions, 0.05);
      return Promise.reject(new Error("No picture came."));
    });
    const reply = (await handleHeadlessRequest(
      styleRequest(),
      makeFiles().files,
    )) as HeadlessRunReply;
    expect(reply.failures).toHaveLength(1);
    expect(reply.spentUsd).toBeCloseTo(0.05 + 2 * 0.02);
  });

  it("keeps the pictures that worked when another one fails", async () => {
    editImage.mockRejectedValueOnce(new Error("The model refused."));
    const { files, store } = makeFiles();
    const reply = (await handleHeadlessRequest(styleRequest(), files)) as HeadlessRunReply;
    expect(reply.failures).toEqual([{ imageId: "p1:0", error: "The model refused." }]);
    expect(reply.results).toHaveLength(2);
    reply.results.forEach(({ resultId }) => {
      expect(store.has(`history/${resultId}.png`)).toBe(true);
    });
  });

  it("spends nothing with the free test model, and still keeps to the limit", async () => {
    const init = makeInit({ apiKey: null, showDeveloperTools: true });
    const request = styleRequest({ init, useFreeTestModel: true });
    const total = await estimateTotal(request);
    expect(total).toBeGreaterThan(0);
    await handleHeadlessRequest(request, makeFiles().files);
    expect(editImage).toHaveBeenCalledTimes(3);
    editImage.mock.calls.forEach(([, , apiKey, modelId]) => {
      expect(apiKey).toBeUndefined();
      expect(modelId).toBe(LOCAL_DUMMY_MODEL_ID);
    });
    await expect(
      handleHeadlessRequest({ ...request, maxCostUsd: total / 2 }, makeFiles().files),
    ).rejects.toThrow(/more than the limit/);
    await expect(
      handleHeadlessRequest(
        { ...request, init: { ...init, showDeveloperTools: false } },
        makeFiles().files,
      ),
    ).rejects.toThrow(/not offered/);
  });

  it("refuses an empty slot and a picture that the book does not have", async () => {
    const init = makeInit();
    init.bookImages[0].isPlaceholder = true;
    for (const id of ["p1:0", "p9:0"]) {
      await expect(
        handleHeadlessRequest(styleRequest({ init, imageIds: [id] }), makeFiles().files),
      ).rejects.toThrow(/has no picture/);
    }
  });
});
