// Turning a paste into an image file the fixture upload accepts. The type
// comes from the file's own bytes, not from the type the clipboard reports.

/** One entry of a paste's clipboard data, as DataTransferItem has it. */
export interface PastedItem {
  kind: string;
  type: string;
  getAsFile: () => File | null;
}

/** The image types a fixture may be, with the extension and MIME type each is saved with. */
const FIXTURE_TYPES = {
  png: { extension: "png", mime: "image/png" },
  jpeg: { extension: "jpg", mime: "image/jpeg" },
  webp: { extension: "webp", mime: "image/webp" },
} as const;

export type SniffedType = keyof typeof FIXTURE_TYPES | "gif" | "bmp" | "unknown";

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((b, i) => bytes[at + i] === b);
const ascii = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));

/** What an image file is, read from its first 12 bytes. */
export const sniffImageType = (bytes: Uint8Array): SniffedType => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "webp";
  if (startsWith(bytes, ascii("GIF8"))) return "gif";
  if (startsWith(bytes, ascii("BM"))) return "bmp";
  return "unknown";
};

const two = (n: number) => String(n).padStart(2, "0");

/** A name for a pasted image, which has no name of its own: pasted-20261209-103215.png. */
export const pastedFileName = (extension: string, now: Date): string =>
  `pasted-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.${extension}`;

/**
 * The image in a paste, named by the time and by the type its bytes show.
 * Resolves to null when the paste holds no image (plain text, say), and to an
 * error when its bytes are not a PNG, JPEG or WebP image.
 */
export const imageFromPaste = async (
  items: Iterable<PastedItem>,
  now: Date,
): Promise<{ file: File } | { error: string } | null> => {
  for (const item of items) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (!file) continue;
    const sniffed = sniffImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (sniffed === "png" || sniffed === "jpeg" || sniffed === "webp") {
      const { extension, mime } = FIXTURE_TYPES[sniffed];
      return { file: new File([file], pastedFileName(extension, now), { type: mime }) };
    }
    return {
      error:
        sniffed === "unknown"
          ? "The pasted data is not an image this page can read. Paste a PNG, JPEG or WebP image."
          : `The pasted image is a ${sniffed.toUpperCase()}, which a fixture cannot be. Paste a PNG, JPEG or WebP image.`,
    };
  }
  return null;
};
