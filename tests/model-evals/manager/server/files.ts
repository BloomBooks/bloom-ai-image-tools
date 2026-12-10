// File handling for the Model Evals Manager's dev-server middleware: atomic
// writes, the cases file, fixtures, and ratings.

import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  filesOfCase,
  isSafeRelativePath,
  lineEndingOf,
  serializeCases,
  validateCases,
  type EvalCase,
  type Problem,
} from "../shared/caseModel.ts";
import { mergeRating, type Rating, type Ratings } from "../shared/runModel.ts";

/**
 * Writes the whole file or nothing: the data goes to a temporary file beside the
 * target, which then replaces it. A reader never sees half a file, and a failed
 * write leaves the old one.
 */
export const writeFileAtomic = (target: string, data: string | Buffer) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(temp, data);
  // Windows refuses the rename while another process holds the target open
  // (an editor or a virus scanner, briefly), so try a few times.
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temp, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 9 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) {
        fs.rmSync(temp, { force: true });
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
};

export const hashOf = (data: string | Buffer) =>
  crypto.createHash("sha1").update(data).digest("hex");

/** Resolves a path written in a case against the cases folder, refusing one that leaves it. */
export const resolveInside = (baseDir: string, relativePath: string): string => {
  if (!isSafeRelativePath(relativePath)) throw new HttpError(400, `Bad path "${relativePath}".`);
  const full = path.resolve(baseDir, relativePath);
  const rel = path.relative(baseDir, full);
  if (rel.startsWith("..") || path.isAbsolute(rel))
    throw new HttpError(400, `"${relativePath}" is outside ${baseDir}.`);
  return full;
};

// No parameter properties here: vite.config.ts loads this file through Node's
// type stripping, which refuses them.
export class HttpError extends Error {
  status: number;
  body?: Record<string, unknown>;
  constructor(status: number, message: string, body?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

// ------------------------------------------------------------------ cases

export interface CasesFile {
  cases: EvalCase[];
  /** A hash of the file's text, which a save must name so it cannot overwrite a newer file. */
  version: string;
}

export const readCasesFile = (casesFile: string): CasesFile => {
  const text = fs.readFileSync(casesFile, "utf8");
  let cases: unknown;
  try {
    cases = JSON.parse(text);
  } catch (error) {
    throw new HttpError(500, `${casesFile} is not valid JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(cases)) throw new HttpError(500, `${casesFile} does not hold a list.`);
  return { cases: cases as EvalCase[], version: hashOf(text) };
};

/**
 * Saves the cases if the file is still the version the page loaded and they
 * have no errors. Throws HttpError 409 for a newer file, 400 with the problems
 * for invalid cases.
 */
export const saveCasesFile = (
  casesFile: string,
  cases: unknown,
  baseVersion: string,
): CasesFile => {
  const currentText = fs.readFileSync(casesFile, "utf8");
  if (hashOf(currentText) !== baseVersion)
    throw new HttpError(
      409,
      "cases.json changed on disk since this page loaded it. Reload the cases to see the changes; your edits are still in the page.",
    );
  const baseDir = path.dirname(casesFile);
  const problems = validateCases(cases, {
    fileExists: (rel) => fs.existsSync(resolveInside(baseDir, rel)),
  });
  const errors = problems.filter((p: Problem) => p.severity === "error");
  if (errors.length)
    throw new HttpError(400, `${errors.length} problem(s) stop the save.`, { problems: errors });
  const text = serializeCases(cases as unknown[], lineEndingOf(currentText));
  writeFileAtomic(casesFile, text);
  return { cases: cases as EvalCase[], version: hashOf(text) };
};

// ------------------------------------------------------------------ fixtures

export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

/**
 * A fixture path from what the person typed or the uploaded file's name:
 * lowercase words joined by hyphens, under "fixtures/", keeping any subfolders
 * they named ("app/my-page" -> "fixtures/app/my-page.jpg").
 */
export const fixturePathFor = (desiredName: string, originalFileName: string): string => {
  const extension = (() => {
    const ext = path.extname(originalFileName).toLowerCase();
    if (ext === ".jpeg") return ".jpg";
    if (!IMAGE_EXTENSIONS.includes(ext))
      throw new HttpError(400, `"${originalFileName}" is not a PNG, JPEG or WebP image.`);
    return ext;
  })();
  const raw = (desiredName.trim() || originalFileName)
    .replace(/\\/g, "/")
    .replace(/^fixtures\//, "");
  const parts = raw.split("/").filter(Boolean);
  const cleaned = parts.map((part, i) => {
    const withoutExt = i === parts.length - 1 ? part.replace(/\.(png|jpe?g|webp)$/i, "") : part;
    return (
      withoutExt
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/, "") || "image"
    );
  });
  return `fixtures/${cleaned.join("/")}${extension}`;
};

export type FixturePlan =
  | { kind: "write"; path: string; replaces: boolean }
  | { kind: "reuse"; path: string }
  | { kind: "conflict"; path: string; usedBy: string[]; suggestedPath: string };

/**
 * What to do with an upload whose wanted path is `wanted`. A file already there
 * with the same bytes is reused; a different file there is replaced only when
 * the person said so, and otherwise the page is told who uses it and offered
 * the next free name.
 */
export const planFixtureWrite = (options: {
  wanted: string;
  uploadHash: string;
  /** The hash of the file at a path, or null when there is none. */
  hashAt: (relativePath: string) => string | null;
  usedBy: (relativePath: string) => string[];
  overwrite: boolean;
}): FixturePlan => {
  const { wanted, uploadHash, hashAt, usedBy, overwrite } = options;
  const existing = hashAt(wanted);
  if (existing === null) return { kind: "write", path: wanted, replaces: false };
  if (existing === uploadHash) return { kind: "reuse", path: wanted };
  if (overwrite) return { kind: "write", path: wanted, replaces: true };
  const ext = path.posix.extname(wanted);
  const stem = wanted.slice(0, -ext.length);
  let n = 2;
  let suggested = `${stem}-${n}${ext}`;
  while (hashAt(suggested) !== null && hashAt(suggested) !== uploadHash) {
    n += 1;
    suggested = `${stem}-${n}${ext}`;
  }
  return { kind: "conflict", path: wanted, usedBy: usedBy(wanted), suggestedPath: suggested };
};

/** The cases that name a file, by id. */
export const casesUsing = (cases: EvalCase[], relativePath: string) =>
  cases.filter((c) => filesOfCase(c).some((f) => f.path === relativePath)).map((c) => c.id);

/** Every image under the fixtures folder, as paths relative to the cases folder. */
export const listFixtures = (baseDir: string): string[] => {
  const root = path.join(baseDir, "fixtures");
  const found: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (IMAGE_EXTENSIONS.includes(path.extname(entry.name).toLowerCase()))
        found.push(path.relative(baseDir, full).split(path.sep).join("/"));
    }
  };
  walk(root);
  return found.sort();
};

// ------------------------------------------------------------------ ratings

export const readJsonIfPresent = <T>(file: string): T | null => {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    throw new HttpError(500, `${file} is not valid JSON: ${(error as Error).message}`);
  }
};

/** Sets one run's rating in <run folder>/ratings.json, keeping every other entry. */
export const saveRating = (runDir: string, folder: string, rating: Rating): Ratings => {
  const file = path.join(runDir, "ratings.json");
  const merged = mergeRating(readJsonIfPresent<unknown>(file), folder, rating);
  writeFileAtomic(file, `${JSON.stringify(merged, null, 2)}\n`);
  return merged;
};

/** The content type the server sends for each file extension it serves. */
export const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json",
};
