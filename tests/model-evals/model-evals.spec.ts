import { test, expect, type Page } from "@playwright/test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { resetImageToolsPersistence, setOpenRouterApiKey } from "../playwright_helpers";
import { RESOLVED_IMAGE_KIND_PARAM } from "../../lib/imageKind";
import { LOCAL_DUMMY_MODEL_ID } from "../../lib/localModels";
import { IMPROVE_QUALITY_TOOL_ID } from "./manager/shared/caseModel";
import {
  IMPROVE_QUALITY_OPTION_PARAM,
  jobLabel,
  optionsWithDistinctPrompts,
  runFolderName,
  runsOfCase,
} from "./manager/shared/runModel";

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
// An Improve Quality case whose params do not set How Much to Do (changeAmount)
// runs once with each of its options, in the menu's order (runsOfCase in
// manager/shared/runModel.ts). When the app's pixel check (lib/imageKind.ts),
// run in the page before anything is queued, calls its picture a line drawing,
// the case runs only the options whose prompts for a line drawing differ
// (optionsWithDistinctPrompts), since the others send the same prompt.
//
// One page runs every (case, option, model, repeat), with MODEL_EVAL_CONCURRENCY
// of them (default 2) in flight at once. Before it starts any it prints
// "queued  <label>" for each, which the case manager's Run tab reads. Each writes
// <MODEL_EVAL_OUT>/<case>--<model with "/" as "_">--<repeat>/, or for one option
// <case>--<model>--<option in lower case, hyphenated>--<repeat>/, holding run.json and
// the images at full stored size as PNG: result-1.png for a single result, or
// piece-1.png, piece-2.png, ... plus source-sheet.png (the unsplit sheet) when
// the run split its output. An animated GIF is saved as it was stored
// (result-1.gif), because a PNG would keep only its first frame. run.json has
// case, tool, model, repeat, params (the tool's params as sent), seconds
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
  results: {
    base64: string;
    extension: "png" | "gif";
    width: number;
    height: number;
    role: ResultRole;
  }[];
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
// its own size, inside the page. A GIF keeps its own bytes, and so its frames.
const runThroughHook = (page: Page, request: Record<string, unknown>): Promise<HookRun> =>
  page.evaluate(async (request) => {
    const run = await (window as any).__bloomModelEvalRun(request);
    const results = [];
    for (const result of run.results) {
      const blob = await (await fetch(result.dataUrl)).blob();
      const isGif = blob.type === "image/gif";
      let encoded: Blob = blob;
      if (!isGif) {
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
        encoded = await canvas.convertToBlob({ type: "image/png" });
      }
      const bytes = new Uint8Array(await encoded.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      // width and height are the app's own measure of the stored image.
      results.push({
        base64: btoa(binary),
        extension: isGif ? "gif" : "png",
        width: result.width,
        height: result.height,
        role: result.role,
      });
    }
    return { ...run, results };
  }, request);

const imageSize = (bytes: Buffer, extension: "png" | "gif") =>
  extension === "gif"
    ? { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) }
    : { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };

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

type Job = {
  evalCase: EvalCase;
  modelId: string;
  rep: number;
  params: Record<string, string>;
  option: string | null;
};

// The How Much to Do options, in the menu's order, from the app that the page
// runs. The registry imports .json5 files, which only the dev server can load,
// so the spec cannot import it itself.
// With each, the prompt the tool sends a line drawing on that option.
const readImproveQualityOptions = (
  page: Page,
): Promise<{ option: string; lineDrawingPrompt: string }[]> =>
  page.evaluate(
    async ({ toolId, param, kindParam }) => {
      const registry = "/components/tools/tools-registry.ts";
      const { TOOLS } = await import(/* @vite-ignore */ registry);
      const tool = TOOLS.find((t: { id: string }) => t.id === toolId);
      const options: string[] =
        tool?.parameters.find((p: { name: string }) => p.name === param)?.options ?? [];
      return options.map((option) => ({
        option,
        lineDrawingPrompt: tool.promptTemplate({ [kindParam]: "line-art", [param]: option }),
      }));
    },
    {
      toolId: IMPROVE_QUALITY_TOOL_ID,
      param: IMPROVE_QUALITY_OPTION_PARAM,
      kindParam: RESOLVED_IMAGE_KIND_PARAM,
    },
  );

// The Improve Quality cases whose picture the app's pixel check calls a line
// drawing. The page imports the check from the dev server, the same module the
// app runs.
const findLineDrawings = async (page: Page): Promise<Set<string>> => {
  const found = new Set<string>();
  for (const evalCase of cases) {
    if (evalCase.tool !== IMPROVE_QUALITY_TOOL_ID || !evalCase.image) continue;
    const kind = await page.evaluate(
      async ([moduleUrl, dataUrl]) =>
        (await import(/* @vite-ignore */ moduleUrl)).detectImageKind(dataUrl),
      ["/lib/imageKind.ts", fixtureDataUrl(evalCase.image)],
    );
    if (kind === "line-art") found.add(evalCase.id);
  }
  return found;
};

const labelOf = (job: Job) => jobLabel(job.evalCase.id, job.modelId, job.rep, job.option);

const runJob = async (
  page: Page,
  { evalCase, modelId, rep, params, option }: Job,
): Promise<string | null> => {
  const runDir = path.join(outRoot, runFolderName(evalCase.id, modelId, rep, option));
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
    params,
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
          : `result-${++resultNumber}.${result.extension}`;
    const bytes = Buffer.from(result.base64, "base64");
    const size = imageSize(bytes, result.extension);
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
        params,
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
    // Long enough for every case on every model, with each Improve Quality case
    // that runs every option counted three times; set again once the jobs are known.
    test.setTimeout(
      Math.ceil((cases.length * 3 * models.length * repeat) / concurrency) * RUN_TIMEOUT_MS +
        120_000,
    );

    await resetImageToolsPersistence(page, "/");
    if (models.some((modelId) => modelId !== LOCAL_DUMMY_MODEL_ID)) {
      if (!apiKey) throw new Error("BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS is not set");
      await setOpenRouterApiKey(page, apiKey);
    }
    await expect
      .poll(() => page.evaluate(() => typeof (window as any).__bloomModelEvalRun))
      .toBe("function");

    const optionPrompts = await readImproveQualityOptions(page);
    const improveQualityOptions = optionPrompts.map((o) => o.option);
    const lineDrawingOptions = optionsWithDistinctPrompts(
      improveQualityOptions,
      (option) => optionPrompts.find((o) => o.option === option)!.lineDrawingPrompt,
    );
    if (!improveQualityOptions.length)
      throw new Error("The app's Improve Quality tool has no How Much to Do options");
    const lineDrawings = await findLineDrawings(page);
    const jobs: Job[] = [];
    for (const evalCase of cases) {
      const options = lineDrawings.has(evalCase.id) ? lineDrawingOptions : improveQualityOptions;
      for (const { params, option } of runsOfCase(evalCase, options)) {
        for (const modelId of models) {
          for (let rep = 1; rep <= repeat; rep += 1)
            jobs.push({ evalCase, modelId, rep, params, option });
        }
      }
    }
    for (const job of jobs) console.log(`queued  ${labelOf(job)}`);
    test.setTimeout(Math.ceil(jobs.length / concurrency) * RUN_TIMEOUT_MS + 120_000);

    // A pool: each lane takes the next job until none are left, so one slow or
    // failing case holds up only its own lane.
    const failures: string[] = [];
    let next = 0;
    const lane = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        const label = labelOf(job);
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
