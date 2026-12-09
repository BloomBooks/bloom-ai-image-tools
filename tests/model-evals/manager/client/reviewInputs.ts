// Which pictures the review shows as a run's inputs. Kept apart from the page
// so that it can be tested without React.

import type { EvalCase } from "../shared/caseModel";
import { fixtureUrl, runFileUrl, type RunJson, type Score } from "./api";

export interface Output {
  folder: string;
  run: RunJson | null;
  caseId: string;
  score: Score | undefined;
  images: { label: string; url: string }[];
}

export interface ViewerImage {
  label: string;
  url: string;
  /** The fixture's path, for a case's own pictures. */
  path?: string;
}

export const caseInputs = (c: EvalCase | undefined): ViewerImage[] => {
  if (!c) return [];
  const inputs: ViewerImage[] = [];
  if (c.groundTruth)
    inputs.push({ label: "Ground truth", url: fixtureUrl(c.groundTruth), path: c.groundTruth });
  if (c.image) inputs.push({ label: "Image to edit", url: fixtureUrl(c.image), path: c.image });
  (c.references ?? []).forEach((r, i) => {
    const name = c.referenceNames?.[i];
    inputs.push({
      label: name ? `Reference ${i + 1}: ${name}` : `Reference ${i + 1}`,
      url: fixtureUrl(r),
      path: r,
    });
  });
  return inputs;
};

/**
 * The pictures one run was given, from the copies the spec saved in its
 * folder, plus the case's ground truth, which the scorer compares with and no
 * model sees. A run from before the spec saved copies gets the case's current
 * pictures, and `recorded` is false.
 */
export const runInputs = (
  runId: string,
  output: Output | undefined,
  c: EvalCase | undefined,
): { inputs: ViewerImage[]; recorded: boolean } => {
  const saved = output?.run?.inputs;
  if (!output || !saved?.length) return { inputs: caseInputs(c), recorded: false };
  const inputs: ViewerImage[] = c?.groundTruth
    ? [{ label: "Ground truth", url: fixtureUrl(c.groundTruth), path: c.groundTruth }]
    : [];
  for (const input of saved)
    inputs.push({
      label: input.label,
      url: runFileUrl(runId, `${output.folder}/${input.file}`),
      path: input.fixture,
    });
  return { inputs, recorded: true };
};

/** One request's settings, as the "what the models were given" panel lists them. */
export interface SentSettings {
  model: string;
  /** The body's fields other than the prompt and messages, as JSON text; null when not recorded. */
  settings: [string, string][] | null;
  /** The whole body, images replaced by a description; null when not recorded. */
  request: unknown;
}

/**
 * What one run folder's runs of a case were given beyond their pictures: each
 * different prompt with the models that got it, and each model's request
 * settings, from the request that produced its result (the last successful
 * one, else the last).
 */
export const whatWasSent = (outputs: Output[]) => {
  const prompts: { text: string; models: string[] }[] = [];
  const settings: SentSettings[] = [];
  for (const o of outputs) {
    const model = o.run?.model ?? o.folder;
    const text = o.run?.promptUsed;
    if (text !== undefined) {
      const same = prompts.find((p) => p.text === text);
      if (same) {
        if (!same.models.includes(model)) same.models.push(model);
      } else prompts.push({ text, models: [model] });
    }
    if (settings.some((s) => s.model === model)) continue;
    const requests = o.run?.requests ?? [];
    const sent =
      [...requests].reverse().find((r) => r.status === 200 && r.request) ??
      [...requests].reverse().find((r) => r.request);
    const body = sent?.request as Record<string, unknown> | undefined;
    settings.push({
      model,
      settings: body
        ? Object.entries(body)
            .filter(([k]) => k !== "messages" && k !== "prompt" && k !== "model")
            .map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])
        : null,
      request: body ?? null,
    });
  }
  return { prompts, settings };
};

/** The scorer applies this check only to a result that has a judge's score. */
export const JUDGE_CHECK = "The judge scores it 8 or more";

/**
 * The checks that tests/model-evals/score_model_evals.py (score_run) passes or
 * fails a result of this case on, beyond "a picture came back", in words. An
 * empty list means a "scorer pass" says only that a picture came back.
 */
export const scorerChecks = (c: EvalCase | undefined): string[] => {
  if (!c) return [];
  const checks: string[] = [];
  if (c.expectedLongEdge)
    checks.push(`At least ${c.expectedLongEdge}px on its long edge, in the input's shape`);
  if (c.groundTruth && c.category === "improve-quality")
    checks.push("At least as close to the clean original (SSIM) as a plain enlargement");
  if (c.expectedPieces !== undefined)
    checks.push(`Split into exactly ${c.expectedPieces} piece(s)`);
  for (const phrase of c.expectText ?? []) checks.push(`The lettering "${phrase}" is readable`);
  for (const [oldText, newText] of c.textEdits ?? [])
    checks.push(`The text has "${newText}" and no longer "${oldText}"`);
  if (c.textEdits?.length) checks.push(`At most ${c.maxWordErrors ?? 0} other word(s) changed`);
  if (c.category === "improve-quality" && c.judge) checks.push(JUDGE_CHECK);
  return checks;
};

/** The note under a group's pictures, when they may not be what every run was given. */
export const inputsNote = (runId: string, outputs: Output[], c: EvalCase | undefined) => {
  if (!outputs.length) return undefined;
  if (!runInputs(runId, outputs[0], c).recorded)
    return "These runs saved no copy of their pictures; these are the case's pictures as they are now.";
  const given = (o: Output) => JSON.stringify(o.run?.inputs?.map((i) => i.fixture) ?? []);
  return outputs.every((o) => given(o) === given(outputs[0]))
    ? undefined
    : "These runs were given different pictures; open a run to see its own.";
};
