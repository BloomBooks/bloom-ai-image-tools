/** The kinds of image file that are told apart by their first bytes. */
export type ImageFileType = "png" | "jpeg" | "webp" | "gif" | "bmp" | "unknown";

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((b, i) => bytes[at + i] === b);
const ascii = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));

/** What an image file is, read from its first 12 bytes and never from its name. */
export const sniffImageType = (bytes: Uint8Array): ImageFileType => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "webp";
  if (startsWith(bytes, ascii("GIF8"))) return "gif";
  if (startsWith(bytes, ascii("BM"))) return "bmp";
  return "unknown";
};

/** The same, of a data URL in base64, 16 characters of which hold those 12 bytes. */
export const sniffDataUrlType = (dataUrl: string): ImageFileType => {
  const start = dataUrl.indexOf(",") + 1;
  const bytes = atob(dataUrl.slice(start, start + 16));
  return sniffImageType(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
};
