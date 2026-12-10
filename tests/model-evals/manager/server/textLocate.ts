// Finds where a result picture draws the texts that its text checks found
// wrong, so the review can show each one enlarged beside what was expected.
// It asks the model the scorer reads text with (OCR_MODEL in
// tests/model-evals/score_model_evals.py), once per result and list of texts,
// and keeps the answer in text-locations.json in the result's folder.

import fs from "fs";
import path from "path";
import type { TextLocation } from "../shared/runModel.ts";
import { CONTENT_TYPES, HttpError, readJsonIfPresent, writeFileAtomic } from "./files.ts";

// The scorer's OCR_MODEL, which the scorer reads text with; keep the two the same.
const LOCATE_MODEL = "google/gemini-3.8-flash";
const CACHE_FILE = "text-locations.json";

export const locatePrompt = (texts: string[]) =>
  [
    "This picture was supposed to contain each of the texts below.",
    "For each one, find where the picture draws it, or draws text in its place (it may be misspelled or changed),",
    "and transcribe exactly what is drawn there, letter for letter.",
    "Reply with only a JSON array, one object per text, in the same order:",
    '{"index": <the text\'s number>, "box_2d": [ymin, xmin, ymax, xmax] scaled 0-1000, "drawn": "<the text as drawn>"}.',
    'Box only that text. If nothing like it is in the picture, give "box_2d": null and "drawn": null.',
    "",
    ...texts.map((t, i) => `${i + 1}. ${t}`),
  ].join("\n");

const fraction = (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n / 1000)) : null;

/** The model's reply, as one location for each text; a text the reply does not place gets nulls. */
export const parseLocations = (reply: string, texts: string[]): TextLocation[] => {
  const json = /\[[\s\S]*\]/.exec(reply)?.[0];
  let items: unknown[] = [];
  try {
    const parsed: unknown = json ? JSON.parse(json) : [];
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    items = [];
  }
  return texts.map((find, i) => {
    const item = (items.find(
      (x) => typeof x === "object" && x !== null && (x as { index?: unknown }).index === i + 1,
    ) ?? items[i]) as { box_2d?: unknown; drawn?: unknown } | undefined;
    const b = Array.isArray(item?.box_2d) ? item.box_2d.map(fraction) : [];
    const [top, left, bottom, right] = b;
    const box =
      b.length === 4 && b.every((n) => n !== null) && right! > left! && bottom! > top!
        ? ([left!, top!, right!, bottom!] as [number, number, number, number])
        : null;
    return { find, drawn: typeof item?.drawn === "string" ? item.drawn : null, box };
  });
};

/** The picture a result folder's text checks read: its result, else its first picture. */
const resultPicture = (folderDir: string) => {
  const run = readJsonIfPresent(path.join(folderDir, "run.json")) as {
    results?: { file: string; role?: string }[];
  } | null;
  const results = run?.results ?? [];
  const file = (results.find((r) => (r.role ?? "result") === "result") ?? results[0])?.file;
  if (!file) throw new HttpError(400, "This result has no picture.");
  return path.join(folderDir, file);
};

export const locateTexts = async (folderDir: string, texts: string[]): Promise<TextLocation[]> => {
  if (!texts.length) return [];
  const cacheFile = path.join(folderDir, CACHE_FILE);
  const cache = (readJsonIfPresent(cacheFile) ?? {}) as Record<string, TextLocation[]>;
  const key = JSON.stringify(texts);
  if (cache[key]) return cache[key];

  const apiKey = process.env.BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS;
  if (!apiKey)
    throw new HttpError(400, "The dev server has no BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS.");
  const picture = resultPicture(folderDir);
  const mime = CONTENT_TYPES[path.extname(picture).toLowerCase()] ?? "image/png";
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-Title": "Bloom model evals",
    },
    body: JSON.stringify({
      model: LOCATE_MODEL,
      max_tokens: 4000,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: locatePrompt(texts) },
            {
              type: "image_url",
              image_url: {
                url: `data:${mime};base64,${fs.readFileSync(picture).toString("base64")}`,
              },
            },
          ],
        },
      ],
    }),
  });
  if (!response.ok) throw new HttpError(502, `OpenRouter answered ${response.status}.`);
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const locations = parseLocations(data.choices?.[0]?.message?.content ?? "", texts);
  // A reply that placed nothing is not kept, so that opening the comparison again asks again.
  if (locations.some((l) => l.box))
    writeFileAtomic(cacheFile, JSON.stringify({ ...cache, [key]: locations }, null, 2));
  return locations;
};
