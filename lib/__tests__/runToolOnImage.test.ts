import { beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_TOOLS } from "../../components/tools/tools-registry";
import type { ImageRecord } from "../../types";

const editImage = vi.fn();
vi.mock("../../services/openRouterService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/openRouterService")>()),
  editImage: (...args: unknown[]) => editImage(...args),
}));
// Reading and shrinking pictures needs a browser; the sizes do not matter here.
vi.mock("../imageProcessing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imageProcessing")>()),
  shrinkReferenceImage: (dataUrl: string) => Promise.resolve(dataUrl),
}));
vi.mock("../imageUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../imageUtils")>()),
  getImageDimensions: () => Promise.resolve({ width: 1024, height: 1024 }),
}));

const { runToolOnImage } = await import("../runToolOnImage");
const { getModelInfoById } = await import("../modelsCatalog");

const makeGif = ALL_TOOLS.find((tool) => tool.id === "make_gif")!;
const removeObject = ALL_TOOLS.find((tool) => tool.id === "remove_object")!;
const reference = {
  id: "ref",
  imageData: "data:image/png;base64,iVBORw0KGgo=",
} as ImageRecord;

const run = (modelId: string) =>
  runToolOnImage({
    tool: makeGif,
    toolModel: getModelInfoById(modelId),
    requiresEditImage: false,
    targetImage: null,
    params: { ending: "Loops back to the start", frameCount: "12" },
    constrainedReferences: [reference],
    reasoningByTool: {},
    qualityByTool: {},
    generationTiming: { promptDurationsByKey: {}, toolDurationsByKey: {} } as never,
    resolvedApiKey: "key",
    useEnvDefaultModelId: false,
    signal: new AbortController().signal,
    onProgressStart: () => {},
    onPhase: () => {},
  });

beforeEach(() => {
  editImage.mockReset();
  editImage.mockResolvedValue({
    imageData: "data:image/gif;base64,R0lGODlh",
    images: ["data:image/gif;base64,R0lGODlh"],
    duration: 1,
    cost: 0.09,
    model: "m",
  });
});

describe("runToolOnImage for Make GIF", () => {
  it("asks a model that makes GIFs for one, with no shape or size", async () => {
    await run("openai/gpt-image-2.6-sunburst");
    const [, prompt, , , options] = editImage.mock.calls[0];
    expect(options.outputFormat).toBe("gif");
    expect(options.imageConfig.aspectRatio).toBe("auto");
    expect(options.imageConfig.size).toBeUndefined();
    expect(options.imageConfig.targetDimensions).toBeUndefined();
    expect(prompt).toContain("animated GIF");
    expect(prompt).not.toContain("magenta");
  });

  it("asks Nano Banana 3 for a 2K sheet of boxed frames", async () => {
    await run("google/gemini-nano-banana-3");
    const [, prompt, , , options] = editImage.mock.calls[0];
    expect(options.outputFormat).toBeUndefined();
    expect(options.imageConfig.aspectRatio).toBe("16:9");
    expect(options.imageConfig.size).toBe("2k");
    expect(prompt).toContain("magenta");
  });
});

describe("runToolOnImage for an edit of a 2:1 page", () => {
  const page = {
    id: "page",
    imageData: "data:image/png;base64,iVBORw0KGgo=",
    resolution: { width: 2000, height: 1000 },
  } as ImageRecord;
  const edit = (modelId: string) =>
    runToolOnImage({
      tool: removeObject,
      toolModel: getModelInfoById(modelId),
      requiresEditImage: true,
      targetImage: page,
      params: { target: "the cap" },
      constrainedReferences: [],
      reasoningByTool: {},
      qualityByTool: {},
      generationTiming: { promptDurationsByKey: {}, toolDurationsByKey: {} } as never,
      resolvedApiKey: "key",
      useEnvDefaultModelId: false,
      signal: new AbortController().signal,
      onProgressStart: () => {},
      onPhase: () => {},
    });

  it("names no shape to Nano Banana 3, which keeps the page's own", async () => {
    await edit("google/gemini-nano-banana-3");
    const [, prompt, , , options] = editImage.mock.calls[0];
    expect(options.imageConfig.aspectRatio).toBe("auto");
    expect(prompt).not.toContain("composition with");
  });

  it("still names the nearest shape to a model without that ability", async () => {
    await edit("openai/gpt-image-2.5-sunburst");
    const [, prompt, , , options] = editImage.mock.calls[0];
    expect(options.imageConfig.aspectRatio).not.toBe("auto");
    expect(prompt).toContain("composition with");
  });
});
