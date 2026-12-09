// Reading and changing a GIF's bytes directly, without decoding its frames.
// Make GIF uses it on a GIF that the model made itself.

const GIF_DATA_URL_PREFIX = "data:image/gif;base64,";

/** Whether a data URL holds a GIF. */
export const isGifDataUrl = (dataUrl: string | null | undefined): boolean =>
  Boolean(dataUrl?.startsWith(GIF_DATA_URL_PREFIX));

/**
 * The byte offsets of every frame's delay field (a little-endian count of
 * hundredths of a second inside the frame's Graphic Control Extension), in
 * frame order. Walks the GIF block structure, because the same byte pattern
 * can turn up inside compressed image data. Returns [] for bytes that are not
 * a well-formed GIF.
 */
export const findGifFrameDelayOffsets = (bytes: Uint8Array): number[] => {
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (signature !== "GIF89a" && signature !== "GIF87a") return [];
  // A color table's size is coded in the low three bits of its flags byte.
  const colorTableLength = (flags: number) => ((flags & 0x80) !== 0 ? 3 * (2 << (flags & 7)) : 0);
  const skipSubBlocks = (start: number) => {
    let offset = start;
    while (offset < bytes.length && bytes[offset] !== 0) offset += bytes[offset] + 1;
    return offset + 1;
  };

  const offsets: number[] = [];
  let offset = 13 + colorTableLength(bytes[10]);
  while (offset < bytes.length) {
    const blockType = bytes[offset];
    if (blockType === 0x3b) return offsets;
    if (blockType === 0x21) {
      // Extension. A Graphic Control Extension is 0x21 0xF9 0x04, then a
      // flags byte, then the two delay bytes.
      if (bytes[offset + 1] === 0xf9) offsets.push(offset + 4);
      offset = skipSubBlocks(offset + 2);
    } else if (blockType === 0x2c) {
      // Image descriptor: 10 bytes, an optional local color table, the LZW
      // code size byte, then the image data's sub-blocks.
      offset = skipSubBlocks(offset + 10 + colorTableLength(bytes[offset + 9]) + 1);
    } else {
      return [];
    }
  }
  return [];
};

/**
 * Returns the GIF with its last frame shown for `delayMs`, leaving every other
 * byte as it was. Make GIF uses it to hold a one-way action's end state on a
 * GIF that the model made itself. A data URL that is not a well-formed GIF
 * comes back unchanged.
 */
export const setFinalGifFrameDelay = (gifDataUrl: string, delayMs: number): string => {
  if (!isGifDataUrl(gifDataUrl)) return gifDataUrl;
  const binary = atob(gifDataUrl.slice(GIF_DATA_URL_PREFIX.length));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const offsets = findGifFrameDelayOffsets(bytes);
  const lastOffset = offsets[offsets.length - 1];
  if (lastOffset === undefined) return gifDataUrl;
  const hundredths = Math.min(0xffff, Math.max(0, Math.round(delayMs / 10)));
  bytes[lastOffset] = hundredths & 0xff;
  bytes[lastOffset + 1] = hundredths >> 8;
  let rebuilt = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    rebuilt += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return GIF_DATA_URL_PREFIX + btoa(rebuilt);
};
