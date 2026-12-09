import { test, expect, type Page } from "@playwright/test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { resetImageToolsPersistence, setOpenRouterApiKey } from "../playwright_helpers";
import { LOCAL_DUMMY_MODEL_ID } from "../../lib/localModels";

// Model evaluations through the app's own tool-running code. Each case in
// cases.json goes to the `window.__bloomModelEvalRun` test hook
// (lib/modelEvalRun.ts), which runs the tool the way the Go button does
// (prompt assembly, reference downscaling, Improve Quality's scale-up
// pipeline, splitting into pieces) without clicking through the UI. The
// images that the run stored and every OpenRouter response it received are
// written to MODEL_EVAL_OUT for the scorer in this folder.
//
// Real models spend real money, so this file runs only with MODEL_EVALS=1:
//   MODEL_EVALS=1 MODEL_EVAL_MODELS=<id,id> MODEL_EVAL_OUT=<folder>
//     [MODEL_EVAL_CASES=<id,id>] [MODEL_EVAL_REPEAT=<n>] [MODEL_EVAL_CONCURRENCY=<n>]
//     [MODEL_EVAL_REASONING=<level>] [MODEL_EVAL_QUALITY=<level>]
//     vp run e2e model-evals
// MODEL_EVAL_REASONING and MODEL_EVAL_QUALITY set the tool's reasoning and
// quality, as the model picker does, on every model in the run; a model that
// does not list the level uses its own default. The run folder's name does not
// say the level, so give a run with a level its own MODEL_EVAL_OUT.
// The key comes from BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS. The model is
// chosen per case by the developer, with their permission, instead of
// inexpensive_model_for_testing: choosing it is the point of the eval.
// "debug/local-dummy-extract-cast" (the Local Dummy) needs no key and costs nothing.
// A case with "disabled": true is left out unless MODEL_EVAL_CASES names it.
//
// One page runs every (case, model, repeat), with MODEL_EVAL_CONCURRENCY of
// them (default 2) in flight at once. Each writes
// <MODEL_EVAL_OUT>/<case>--<model with "/" as "_">--<repeat>/ holding run.json and
// the images at full stored size as PNG: result-1.png for a single result, or
// piece-1.png, piece-2.png, ... plus source-sheet.png (the unsplit sheet) when
// the run split its output. run.json has case, tool, model, repeat, seconds
// (the time the hook took), costUsd (sum of usage.cost), requests (each
// OpenRouter response of this run: url, model, status, usage, imageCount),
// results ({file, width, height, role}), error (the message the app would
// show, or null), appModelShown (the model's name in the picker),
// modelRecorded (the model ids the app stored on the results) and promptUsed.
// A run that makes no image still writes run.json, and the test then fails
// after every run has finished.

type EvalCase = {
  id: string;
  tool: string;
  params?: Record<string, string>;
  image?: string;
  references?: string[];
  /** Character names, matched by position to references; "" leaves one unnamed. */
  referenceNames?: string[];
  disabled?: boolean;
};

type ResultRole = "result" | "piece" | "source-sheet";

type HookRun = {
  results: { pngBase64: string; width: number; height: number; role: ResultRole }[];
  requests: {
    url: string;
    model: string;
    status: number;
    usage: Record<string, unknown> | null;
    imageCount: number;
  }[];
  error: string | null;
  seconds: number;
  promptUsed: string | null;
  modelRecorded: string[];
  modelShown: string | null;
};

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const enabled = process.env.MODEL_EVALS === "1";

const listFromEnv = (name: string) =>
  (process.env[name] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

const RUN_TIMEOUT_MS = 8 * 60_000;

const loadCases = (): EvalCase[] => {
  const all = JSON.parse(
    fs.readFileSync(path.join(currentDir, "cases.json"), "utf8"),
  ) as EvalCase[];
  const wanted = listFromEnv("MODEL_EVAL_CASES");
  if (!wanted.length) return all.filter((c) => !c.disabled);
  const unknown = wanted.filter((id) => !all.some((c) => c.id === id));
  if (unknown.length)
    throw new Error(`MODEL_EVAL_CASES names unknown cases: ${unknown.join(", ")}`);
  return all.filter((c) => wanted.includes(c.id));
};

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const fixtureDataUrl = (file: string) => {
  const mime = MIME_BY_EXTENSION[path.extname(file).toLowerCase()];
  if (!mime) throw new Error(`Fixture ${file} is not an image type this spec knows`);
  return `data:${mime};base64,${fs.readFileSync(path.join(currentDir, file)).toString("base64")}`;
};

// Runs one case through the hook, then re-encodes each stored image as PNG at
// its own size, inside the page.
const runThroughHook = (page: Page, request: Record<string, unknown>): Promise<HookRun> =>
  page.evaluate(async (request) => {
    const run = await (window as any).__bloomModelEvalRun(request);
    const results = [];
    for (const result of run.results) {
      const blob = await (await fetch(result.dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      const png = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await png.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      // width and height are the app's own measure of the stored image.
      results.push({
        pngBase64: btoa(binary),
        width: result.width,
        height: result.height,
        role: result.role,
      });
    }
    return { ...run, results };
  }, request);

const pngSize = (bytes: Buffer) => ({
  width: bytes.readUInt32BE(16),
  height: bytes.readUInt32BE(20),
});

const cases = enabled ? loadCases() : [];
const models = listFromEnv("MODEL_EVAL_MODELS");
const repeat = Math.max(1, Number(process.env.MODEL_EVAL_REPEAT ?? 1) || 1);
const outRoot = process.env.MODEL_EVAL_OUT ?? "";
const apiKey = process.env.BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS ?? "";
const reasoningLevel = process.env.MODEL_EVAL_REASONING || undefined;
const quality = process.env.MODEL_EVAL_QUALITY || undefined;
const concurrency = Math.max(1, Number(process.env.MODEL_EVAL_CONCURRENCY ?? 2) || 2);

if (enabled) {
  if (!models.length)
    throw new Error("MODEL_EVALS=1 needs MODEL_EVAL_MODELS (comma-separated ids)");
  if (!outRoot) throw new Error("MODEL_EVALS=1 needs MODEL_EVAL_OUT (an output folder)");
  for (const evalCase of cases) {
    for (const file of [evalCase.image, ...(evalCase.references ?? [])].filter(Boolean)) {
      if (!fs.existsSync(path.join(currentDir, file!))) {
        throw new Error(`Case ${evalCase.id}: missing fixture ${file}`);
      }
    }
  }
}

type Job = { evalCase: EvalCase; modelId: string; rep: number };

const runJob = async (page: Page, { evalCase, modelId, rep }: Job): Promise<string | null> => {
  const runDir = path.join(outRoot, `${evalCase.id}--${modelId.replace(/\//g, "_")}--${rep}`);
  fs.mkdirSync(runDir, { recursive: true });
  // The pictures this run is given, copied beside its results, so a review
  // shows what the run had even after the case or a fixture changes.
  const inputs = [
    ...(evalCase.image ? [{ fixture: evalCase.image, label: "Image to edit" }] : []),
    ...(evalCase.references ?? []).map((fixture, i) => {
      const name = evalCase.referenceNames?.[i];
      return { fixture, label: name ? `Reference ${i + 1}: ${name}` : `Reference ${i + 1}` };
    }),
  ].map(({ fixture, label }, i) => {
    const file = `input-${i + 1}${path.extname(fixture)}`;
    fs.copyFileSync(path.join(currentDir, fixture), path.join(runDir, file));
    return { file, label, fixture };
  });
  const request = {
    toolId: evalCase.tool,
    params: evalCase.params ?? {},
    targetImage: evalCase.image ? { dataUrl: fixtureDataUrl(evalCase.image) } : undefined,
    referenceImages: (evalCase.references ?? []).map((file, i) => ({
      dataUrl: fixtureDataUrl(file),
      ...(evalCase.referenceNames?.[i] && { name: evalCase.referenceNames[i] }),
    })),
    modelId,
    ...(reasoningLevel && { reasoningLevel }),
    ...(quality && { quality }),
  };

  let run: HookRun;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The dev server reloads the page when a file it watches changes, and the
    // hook is gone until the workspace mounts again.
    await page.waitForFunction(() => typeof (window as any).__bloomModelEvalRun === "function");
    run = await Promise.race([
      runThroughHook(page, request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer after ${RUN_TIMEOUT_MS / 60_000} minutes`)),
          RUN_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    run = {
      results: [],
      requests: [],
      error: `The spec could not run the case: ${error instanceof Error ? error.message : String(error)}`,
      seconds: 0,
      promptUsed: null,
      modelRecorded: [],
      modelShown: null,
    };
  } finally {
    clearTimeout(timer);
  }

  const results: { file: string; width: number; height: number; role: ResultRole }[] = [];
  let problem: string | null = run.error;
  let pieceNumber = 0;
  let resultNumber = 0;
  for (const result of run.results) {
    const file =
      result.role === "source-sheet"
        ? "source-sheet.png"
        : result.role === "piece"
          ? `piece-${++pieceNumber}.png`
          : `result-${++resultNumber}.png`;
    const bytes = Buffer.from(result.pngBase64, "base64");
    const size = pngSize(bytes);
    // The saved file must be the stored image at its own size.
    if (size.width !== result.width || size.height !== result.height) {
      problem ??= `${file} is ${size.width}x${size.height}, the stored image ${result.width}x${result.height}`;
    }
    fs.writeFileSync(path.join(runDir, file), bytes);
    results.push({ file, width: result.width, height: result.height, role: result.role });
  }

  const costUsd = run.requests.reduce(
    (sum, request) => sum + (typeof request.usage?.cost === "number" ? request.usage.cost : 0),
    0,
  );
  fs.writeFileSync(
    path.join(runDir, "run.json"),
    JSON.stringify(
      {
        case: evalCase.id,
        tool: evalCase.tool,
        model: modelId,
        repeat: rep,
        ...(reasoningLevel && { reasoningLevel }),
        ...(quality && { quality }),
        inputs,
        seconds: run.seconds,
        costUsd,
        requests: run.requests,
        results,
        error: run.error,
        appModelShown: run.modelShown,
        modelRecorded: run.modelRecorded,
        promptUsed: run.promptUsed,
      },
      null,
      2,
    ),
  );
  if (!results.length) return problem ?? "the run produced no image";
  return problem;
};

test.describe("model evals", () => {
  if (!enabled) {
    test("skipped unless MODEL_EVALS=1", () => {
      test.skip(true, "Model evals spend money; set MODEL_EVALS=1 to run them.");
    });
    return;
  }

  test("runs every case on every model", async ({ page }) => {
    const jobs: Job[] = [];
    for (const evalCase of cases) {
      for (const modelId of models) {
        for (let rep = 1; rep <= repeat; rep += 1) jobs.push({ evalCase, modelId, rep });
      }
    }
    test.setTimeout(Math.ceil(jobs.length / concurrency) * RUN_TIMEOUT_MS + 120_000);

    await resetImageToolsPersistence(page, "/");
    if (models.some((modelId) => modelId !== LOCAL_DUMMY_MODEL_ID)) {
      if (!apiKey) throw new Error("BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS is not set");
      await setOpenRouterApiKey(page, apiKey);
    }
    await expect
      .poll(() => page.evaluate(() => typeof (window as any).__bloomModelEvalRun))
      .toBe("function");

    // A pool: each lane takes the next job until none are left, so one slow or
    // failing case holds up only its own lane.
    const failures: string[] = [];
    let next = 0;
    const lane = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const label = `${job.evalCase.id} | ${job.modelId} | ${job.rep}`;
        // The case manager's Run tab reads these lines to show what is in flight.
        console.log(`started  ${label}`);
        const problem = await runJob(page, job);
        console.log(`${problem ? "FAILED" : "ok"}  ${label}${problem ? `: ${problem}` : ""}`);
        if (problem) failures.push(`${label}: ${problem}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, lane));

    // Every run is recorded either way; a run with nothing to score fails the test.
    expect(failures, failures.join("\n")).toEqual([]);
  });
});
