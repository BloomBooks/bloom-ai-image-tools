import { GIFEncoder } from "gifenc";
import { describe, expect, it } from "vitest";
import { findGifFrameDelayOffsets, isGifDataUrl, setFinalGifFrameDelay } from "../gifBytes";

// A real three-frame GIF from the same encoder the app uses. The second frame
// carries its own palette, so the walk has to step over a local color table.
const makeGif = (delaysMs: number[]): Uint8Array => {
  const gif = GIFEncoder();
  const pixels = new Uint8Array(16).fill(1);
  delaysMs.forEach((delay, index) => {
    gif.writeFrame(pixels, 4, 4, {
      palette: [
        [0, 0, 0],
        [255, index * 60, 0],
      ],
      delay,
      repeat: 0,
    });
  });
  gif.finish();
  return gif.bytes();
};

const toDataUrl = (bytes: Uint8Array) =>
  `data:image/gif;base64,${Buffer.from(bytes).toString("base64")}`;
const fromDataUrl = (dataUrl: string) =>
  new Uint8Array(Buffer.from(dataUrl.split(",")[1], "base64"));
const delaysOf = (bytes: Uint8Array) =>
  findGifFrameDelayOffsets(bytes).map((offset) => (bytes[offset] | (bytes[offset + 1] << 8)) * 10);

describe("findGifFrameDelayOffsets", () => {
  it("finds every frame's delay, in order", () => {
    expect(delaysOf(makeGif([100, 200, 300]))).toEqual([100, 200, 300]);
  });

  it("finds nothing in bytes that are not a GIF", () => {
    expect(findGifFrameDelayOffsets(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]))).toEqual([]);
  });

  it("finds nothing in a GIF cut off before its end", () => {
    const bytes = makeGif([100, 100]);
    expect(findGifFrameDelayOffsets(bytes.subarray(0, bytes.length - 20))).toEqual([]);
  });
});

describe("setFinalGifFrameDelay", () => {
  it("changes the last frame's delay and no other byte", () => {
    const original = makeGif([200, 200, 200]);
    const changed = fromDataUrl(setFinalGifFrameDelay(toDataUrl(original), 1200));

    expect(delaysOf(changed)).toEqual([200, 200, 1200]);
    const lastDelayOffset = findGifFrameDelayOffsets(original).at(-1)!;
    const differingOffsets = [...original.keys()].filter(
      (offset) => original[offset] !== changed[offset],
    );
    expect(differingOffsets.every((offset) => offset - lastDelayOffset <= 1)).toBe(true);
    expect(changed.length).toBe(original.length);
  });

  it("returns a picture that is not a GIF unchanged", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    expect(isGifDataUrl(png)).toBe(false);
    expect(setFinalGifFrameDelay(png, 1200)).toBe(png);
  });
});
