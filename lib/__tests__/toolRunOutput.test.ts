import { GIFEncoder } from "gifenc";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition } from "../../types";
import { findGifFrameDelayOffsets } from "../gifBytes";

const extractDerivedImageItems = vi.fn();
const createAnimatedGif = vi.fn();
vi.mock("../toolDerivedResults", () => ({
  extractDerivedImageItems: (...args: unknown[]) => extractDerivedImageItems(...args),
}));
vi.mock("../animatedGif", () => ({
  createAnimatedGif: (...args: unknown[]) => createAnimatedGif(...args),
}));

const { deriveToolRunOutput, toolRunSplitsResult } = await import("../toolRunOutput");

const tool = (fields: Partial<ToolDefinition>): ToolDefinition =>
  ({
    id: "some_tool",
    title: "",
    description: "",
    parameters: [],
    promptTemplate: () => "",
    referenceImages: "0",
    ...fields,
  }) as ToolDefinition;

const extractCast = tool({
  id: "extract_cast_of_characters",
  derivedResultMode: "split-images",
  keepDerivedSourceSheet: true,
});
const breakComic = tool({
  id: "break_comic_into_images",
  derivedResultMode: "split-images",
  keepDerivedSourceSheet: true,
  captionsFromTextChannel: true,
  splitByComponents: true,
});

beforeEach(() => {
  extractDerivedImageItems.mockReset();
  createAnimatedGif.mockReset();
});

describe("toolRunSplitsResult", () => {
  it("splits Extract Cast only when its split box is ticked", () => {
    expect(toolRunSplitsResult(extractCast, { splitIntoSeparateFiles: "true" })).toBe(true);
    expect(toolRunSplitsResult(extractCast, { splitIntoSeparateFiles: "false" })).toBe(false);
    expect(toolRunSplitsResult(breakComic, {})).toBe(true);
    expect(toolRunSplitsResult(tool({ derivedResultMode: "animated-gif" }), {})).toBe(false);
    expect(toolRunSplitsResult(tool({}), {})).toBe(false);
  });
});

describe("deriveToolRunOutput", () => {
  it("stores the first image of a tool without a derived result as it came", async () => {
    const output = await deriveToolRunOutput({
      tool: tool({}),
      params: {},
      processedImages: ["a", "b"],
      generationText: null,
    });
    expect(output).toEqual({ kind: "single", imageData: "a", extraDurationMs: 0 });
    expect(extractDerivedImageItems).not.toHaveBeenCalled();
  });

  it("stores Extract Cast's sheet whole when the split box is not ticked", async () => {
    const output = await deriveToolRunOutput({
      tool: extractCast,
      params: { splitIntoSeparateFiles: "false" },
      processedImages: ["sheet"],
      generationText: null,
    });
    expect(output).toMatchObject({ kind: "single", imageData: "sheet" });
    expect(extractDerivedImageItems).not.toHaveBeenCalled();
  });

  it("splits a sheet, keeps it, and zeroes the pieces' cost since the sheet carries it", async () => {
    extractDerivedImageItems.mockResolvedValue({ imageDataItems: ["p1", "p2"], durationMs: 7 });
    const output = await deriveToolRunOutput({
      tool: extractCast,
      params: { splitIntoSeparateFiles: "true" },
      processedImages: ["sheet"],
      generationText: null,
    });
    expect(extractDerivedImageItems).toHaveBeenCalledWith(
      "sheet",
      expect.objectContaining({ preferSeparatedSubjects: true }),
    );
    expect(output).toEqual({
      kind: "split",
      sheet: { imageData: "sheet", caption: null },
      pieces: [
        { imageData: "p1", caption: null, zeroCost: true },
        { imageData: "p2", caption: null, zeroCost: true },
      ],
      modelReturnedMultipleImages: false,
      mismatchedCaptionCount: null,
      extraDurationMs: 7,
    });
  });

  it("uses the model's own several images as pieces, with no sheet, charging the first", async () => {
    const output = await deriveToolRunOutput({
      tool: extractCast,
      params: { splitIntoSeparateFiles: "true" },
      processedImages: ["m1", "m2", "m3"],
      generationText: null,
    });
    expect(extractDerivedImageItems).not.toHaveBeenCalled();
    expect(output).toMatchObject({
      kind: "split",
      sheet: null,
      modelReturnedMultipleImages: true,
      pieces: [
        { imageData: "m1", zeroCost: false },
        { imageData: "m2", zeroCost: true },
        { imageData: "m3", zeroCost: true },
      ],
    });
  });

  it("pairs captions with pieces after dropping a leading title, which the sheet keeps", async () => {
    extractDerivedImageItems.mockResolvedValue({ imageDataItems: ["x", "y"], durationMs: 0 });
    const output = await deriveToolRunOutput({
      tool: breakComic,
      params: {},
      processedImages: ["page"],
      generationText: JSON.stringify(["The Title", "1. First", "2. Second"]),
    });
    expect(extractDerivedImageItems).toHaveBeenCalledWith(
      "page",
      expect.objectContaining({ targetPieceCount: 2, detectColoredFrames: true }),
    );
    expect(output).toMatchObject({
      kind: "split",
      sheet: { imageData: "page", caption: "The Title\n\n1. First\n\n2. Second" },
      pieces: [
        { imageData: "x", caption: "1. First" },
        { imageData: "y", caption: "2. Second" },
      ],
      mismatchedCaptionCount: null,
    });
  });

  it("orders pieces by the panel number in their caption", async () => {
    extractDerivedImageItems.mockResolvedValue({ imageDataItems: ["x", "y"], durationMs: 0 });
    const output = await deriveToolRunOutput({
      tool: breakComic,
      params: {},
      processedImages: ["page"],
      generationText: JSON.stringify(["2. Second", "1. First"]),
    });
    expect(output).toMatchObject({
      kind: "split",
      pieces: [
        { imageData: "y", caption: "1. First" },
        { imageData: "x", caption: "2. Second" },
      ],
    });
  });

  it("reports a caption count that the split does not match, and pairs none", async () => {
    extractDerivedImageItems.mockResolvedValue({ imageDataItems: ["x", "y", "z"], durationMs: 0 });
    const output = await deriveToolRunOutput({
      tool: breakComic,
      params: {},
      processedImages: ["page"],
      generationText: JSON.stringify(["1. One", "2. Two"]),
    });
    expect(output).toMatchObject({ kind: "split", mismatchedCaptionCount: 2 });
    if (output.kind !== "split") throw new Error("expected a split");
    expect(output.pieces.map((piece) => piece.caption)).toEqual([null, null, null]);
  });

  it("encodes a GIF from the grid's frames and keeps the sheet beside it", async () => {
    extractDerivedImageItems.mockResolvedValue({ imageDataItems: ["f1", "f2"], durationMs: 3 });
    createAnimatedGif.mockResolvedValue("gif");
    const output = await deriveToolRunOutput({
      tool: tool({ derivedResultMode: "animated-gif", keepDerivedSourceSheet: true }),
      params: { frameCount: "8", ending: "Plays once (ends on the final state)" },
      processedImages: ["sheet"],
      generationText: null,
    });
    expect(extractDerivedImageItems).toHaveBeenCalledWith(
      "sheet",
      expect.objectContaining({ uniformGridFrameCount: 8 }),
    );
    expect(createAnimatedGif).toHaveBeenCalledWith(
      ["f1", "f2"],
      expect.objectContaining({ finalDelayMs: 1200 }),
    );
    expect(output).toEqual({
      kind: "gif",
      gifImageData: "gif",
      sheetImageData: "sheet",
      extraDurationMs: 3,
    });
  });

  describe("a GIF that the model made itself", () => {
    const modelGif = (() => {
      const gif = GIFEncoder();
      for (let frame = 0; frame < 3; frame += 1) {
        gif.writeFrame(new Uint8Array(4).fill(frame % 2), 2, 2, {
          palette: [
            [0, 0, 0],
            [255, 255, 255],
          ],
          delay: 200,
        });
      }
      gif.finish();
      return `data:image/gif;base64,${Buffer.from(gif.bytes()).toString("base64")}`;
    })();
    const frameDelaysMs = (dataUrl: string) => {
      const bytes = new Uint8Array(Buffer.from(dataUrl.split(",")[1], "base64"));
      return findGifFrameDelayOffsets(bytes).map(
        (offset) => (bytes[offset] | (bytes[offset + 1] << 8)) * 10,
      );
    };
    const makeGif = tool({ derivedResultMode: "animated-gif", keepDerivedSourceSheet: true });

    it("stores a looping GIF as it came, with no sheet and no cutting", async () => {
      const output = await deriveToolRunOutput({
        tool: makeGif,
        params: { ending: "Loops back to the start" },
        processedImages: [modelGif],
        generationText: null,
      });
      expect(output).toEqual({
        kind: "gif",
        gifImageData: modelGif,
        sheetImageData: null,
        extraDurationMs: 0,
      });
      expect(extractDerivedImageItems).not.toHaveBeenCalled();
      expect(createAnimatedGif).not.toHaveBeenCalled();
    });

    it("holds a one-way GIF's last frame", async () => {
      const output = await deriveToolRunOutput({
        tool: makeGif,
        params: { ending: "Plays once (ends on the final state)" },
        processedImages: [modelGif],
        generationText: null,
      });
      if (output.kind !== "gif") throw new Error("expected a GIF");
      expect(frameDelaysMs(output.gifImageData)).toEqual([200, 200, 1200]);
    });
  });
});
