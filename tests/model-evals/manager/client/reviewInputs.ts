// Which pictures the review shows as a run's inputs. Kept apart from the page
// so that it can be tested without React.

import { IMPROVE_QUALITY_TOOL_ID, type EvalCase } from "../shared/caseModel";
import { fixtureUrl, runFileUrl, type RunJson, type Score, type ScorerFailure } from "./api";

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

/** One failed check, with the check's name when the scorer recorded one. */
interface Failure {
  check?: string;
  message: string;
  text?: string;
}

const failureOf = (f: ScorerFailure): Failure => (typeof f === "string" ? { message: f } : f);

/**
 * Whether a failure is of the named check (score_model_evals.py's failure()),
 * and when `text` is given, about that text. A score from before the scorer
 * named its checks has only the message, which `oldMessage` matches instead.
 */
const isCheck = (
  f: Failure,
  check: string,
  oldMessage: (message: string) => boolean,
  text?: string,
) =>
  f.check !== undefined
    ? f.check === check && (text === undefined || f.text === text)
    : oldMessage(f.message);

interface CheckSpec {
  label: string;
  /** Whether one of the scorer's failures is this check failing. */
  failedBy: (failure: Failure) => boolean;
  /** Checked on the text the scorer read from the picture, so not checked when it read none. */
  readsText?: boolean;
}

/** The scorer's failure when it could not read the result's text (check_text). */
const TEXT_NOT_READ = "could not read the result's text";
const textNotRead = (f: Failure) => isCheck(f, "textRead", (m) => m === TEXT_NOT_READ);

export const PICTURE_CHECK: CheckSpec = {
  label: "A picture came back",
  failedBy: (f) => isCheck(f, "result", (m) => m.startsWith("no result")),
};

/**
 * The checks that tests/model-evals/score_model_evals.py (score_run) passes or
 * fails a result of this case on, beyond "a picture came back", with the
 * failure messages it writes for each.
 */
const checkSpecs = (c: EvalCase): CheckSpec[] => {
  const specs: CheckSpec[] = [];
  if (c.expectedLongEdge)
    specs.push({
      label: `At least ${c.expectedLongEdge}px on its long edge, in the input's shape`,
      failedBy: (f) =>
        isCheck(f, "size", (m) => m.startsWith("long edge ") || m.startsWith("shape off by ")),
    });
  if (c.groundTruth && c.tool === IMPROVE_QUALITY_TOOL_ID)
    specs.push({
      label: "At least as close to the clean original (SSIM) as a plain enlargement",
      failedBy: (f) => isCheck(f, "ssim", (m) => m.startsWith("SSIM ")),
    });
  if (c.expectedPieces !== undefined)
    specs.push({
      label: `Split into exactly ${c.expectedPieces} piece(s)`,
      failedBy: (f) => isCheck(f, "pieces", (m) => /^\d+ pieces, expected /.test(m)),
    });
  for (const phrase of c.expectText ?? [])
    specs.push({
      label: `The lettering "${phrase}" is readable`,
      failedBy: (f) =>
        isCheck(f, "lettering", (m) => m === `lettering '${phrase}' not readable`, phrase),
      readsText: true,
    });
  for (const [oldText, newText] of c.textEdits ?? [])
    specs.push({
      label: `The text has "${newText}" and no longer "${oldText}"`,
      failedBy: (f) =>
        isCheck(f, "newText", (m) => m.startsWith(`'${newText}' missing`), newText) ||
        isCheck(f, "oldText", (m) => m === `'${oldText}' still there`, oldText),
      readsText: true,
    });
  if (c.textEdits?.length)
    specs.push({
      label: `At most ${c.maxWordErrors ?? 0} other word(s) changed`,
      failedBy: (f) => isCheck(f, "otherWords", (m) => / words wrong elsewhere: /.test(m)),
      readsText: true,
    });
  if (c.tool === IMPROVE_QUALITY_TOOL_ID && c.judge)
    specs.push({
      label: JUDGE_CHECK,
      failedBy: (f) => isCheck(f, "judgeThreshold", (m) => /^judge \d+ < \d+$/.test(m)),
    });
  return specs;
};

/** The checks of `checkSpecs`, in words. */
export const scorerChecks = (c: EvalCase | undefined): string[] =>
  c ? checkSpecs(c).map((spec) => spec.label) : [];

/** One automatic check of a result: passed, failed, or not checked (null). */
export interface CheckLine {
  label: string;
  passed: boolean | null;
  /** The scorer's own words for the failure. */
  detail?: string;
}

/**
 * How a scored result did on each automatic check of its case. A failure the
 * case's checks do not account for (such as text the reader could not read)
 * is a failed line of its own. A result with no picture was checked for
 * nothing else.
 */
export const objectiveChecks = (c: EvalCase | undefined, s: Score | undefined): CheckLine[] => {
  if (!s) return [];
  const failures = (s.failures ?? []).map(failureOf);
  const specs = [PICTURE_CHECK, ...(c ? checkSpecs(c) : [])];
  const failed = (f: Failure): CheckLine => ({ passed: false, ...describeFailure(f.message) });
  const noPicture = failures.filter(PICTURE_CHECK.failedBy);
  if (noPicture.length) return noPicture.map(failed);
  const lines: CheckLine[] = [];
  for (const spec of specs) {
    const mine = failures.filter(spec.failedBy);
    if (mine.length) lines.push(...mine.map(failed));
    else
      lines.push({
        label: spec.label,
        passed:
          (spec.label === JUDGE_CHECK && s.judge === undefined) ||
          (spec.readsText && failures.some(textNotRead))
            ? null
            : true,
      });
  }
  for (const f of failures) if (!specs.some((spec) => spec.failedBy(f))) lines.push(failed(f));
  return lines;
};

/** "'a' -> 'b'; 'c' -> 'd'" as "a → b, c → d", or "" (nothing) for a word added or dropped. */
const changesInWords = (changes: string) =>
  changes
    .split("; ")
    .map((change) => {
      const m = /^'(.*)' -> '(.*)'$/s.exec(change);
      if (!m) return change;
      const [, was, now] = m;
      return `${was || "(nothing)"} → ${now || "(nothing)"}`;
    })
    .join(", ");

/**
 * One failure message that tests/model-evals/score_model_evals.py writes, as a
 * sentence that says what is wrong, and any particulars on a line of their own.
 * A message of a kind not listed here is shown as the scorer wrote it.
 */
export const describeFailure = (f: string): { label: string; detail?: string } => {
  let m: RegExpExecArray | null;
  if ((m = /^no result: (.*)$/s.exec(f))) return { label: "No picture came back", detail: m[1] };
  if ((m = /^'(.*)' missing(?:: (.*))?$/s.exec(f)))
    return m[2]
      ? { label: `The new text "${m[1]}" came out wrong`, detail: changesInWords(m[2]) }
      : { label: `The new text "${m[1]}" is not there` };
  if ((m = /^'(.*)' still there$/s.exec(f)))
    return { label: `The old text "${m[1]}" is still there` };
  if ((m = /^lettering '(.*)' not readable$/s.exec(f)))
    return { label: `The lettering "${m[1]}" can't be read` };
  if ((m = /^(\d+) words wrong elsewhere: (.*)$/s.exec(f)))
    return {
      label: `${m[1]} word${m[1] === "1" ? "" : "s"} changed outside the edit`,
      detail: changesInWords(m[2]),
    };
  if ((m = /^long edge (\d+) < (\d+)$/.exec(f)))
    return { label: `Its long edge is ${m[1]}px, short of ${m[2]}px` };
  if ((m = /^shape off by (.*)$/.exec(f))) return { label: `Its shape is ${m[1]} off the input's` };
  if ((m = /^(\d+) pieces, expected (\d+)$/.exec(f)))
    return { label: `Split into ${m[1]} pieces, not ${m[2]}` };
  if ((m = /^judge (\d+) < (\d+)$/.exec(f)))
    return { label: `The judge scored it ${m[1]}, under ${m[2]}` };
  if ((m = /^SSIM (\S+) below plain enlargement (\S+)$/.exec(f)))
    return {
      label: "Further from the clean original than a plain enlargement",
      detail: `SSIM ${m[1]}, where a plain enlargement gets ${m[2]}`,
    };
  if (f === TEXT_NOT_READ) return { label: "The text reader could not read the picture" };
  if (f === "judge gave no score") return { label: "The AI judge gave no score" };
  return { label: f };
};

/**
 * What the AI judge said about a result: its problems and its strengths, one
 * per item. A judgment from before the judge listed them is one paragraph,
 * which comes back as `notes`, a sentence per item, since it cannot be told
 * apart into the two. A paragraph that is the developer's own note (their
 * rating replaced the judge's score) is left out; the note field shows it.
 */
export const judgeLines = (s: Score | undefined) => {
  const list = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
  const cons = list(s?.judgeCons);
  const pros = list(s?.judgePros);
  const prose =
    s?.judgeBy === "human" || cons.length || pros.length ? "" : (s?.judgeProblems ?? "");
  const notes = prose
    .split(/(?<=[.!?])\s+(?=["'(A-Z0-9])/)
    .map((x) => x.trim())
    .filter(Boolean);
  return { cons, pros, notes };
};

/**
 * Whether the runs were given different pictures, as each recorded them (a
 * case's image or references can change between runs). A run that recorded
 * none counts as different from one that did.
 */
export const inputsVary = (outputs: Pick<Output, "run">[]) => {
  const given = (o: Pick<Output, "run">) =>
    JSON.stringify(o.run?.inputs?.map((i) => i.fixture) ?? []);
  return outputs.some((o) => given(o) !== given(outputs[0]));
};

/** The note under a group's pictures, when they may not be what every run was given. */
export const inputsNote = (runId: string, outputs: Output[], c: EvalCase | undefined) => {
  if (!outputs.length) return undefined;
  if (!runInputs(runId, outputs[0], c).recorded)
    return "These runs saved no copy of their pictures; these are the case's pictures as they are now.";
  return inputsVary(outputs)
    ? "These runs were given different pictures; open a run to see its own."
    : undefined;
};

/** One text that a result's text checks found wrong, and what the review shows for it. */
export interface TextProblem {
  /** The text to find in the picture. */
  find: string;
  /** What should be drawn there; null when the text should not be there at all. */
  expected: string | null;
  /** What the scorer's reader read there, when the scorer recorded it. */
  readAs?: string;
}

const quoted = (failure: string, pattern: RegExp) => pattern.exec(failure)?.[1];

/**
 * The texts that a result's score says are wrong, from the failures that
 * check_text in tests/model-evals/score_model_evals.py writes, and from its
 * wordChanges. A changed word inside a text already listed is not listed again.
 */
export const textProblems = (score: Score | undefined): TextProblem[] => {
  const problems: TextProblem[] = [];
  for (const f of (score?.failures ?? []).map(failureOf)) {
    const textOf = (check: string, oldPattern: RegExp) =>
      f.check !== undefined
        ? f.check === check
          ? f.text
          : undefined
        : quoted(f.message, oldPattern);
    const wanted =
      textOf("newText", /^'(.*)' missing(?:: .*)?$/s) ??
      textOf("lettering", /^lettering '(.*)' not readable$/s);
    if (wanted !== undefined) problems.push({ find: wanted, expected: wanted });
    const stale = textOf("oldText", /^'(.*)' still there$/s);
    if (stale !== undefined) problems.push({ find: stale, expected: null });
  }
  const changes = Array.isArray(score?.wordChanges) ? (score.wordChanges as string[]) : [];
  for (const change of changes) {
    const match = /^'(.*)' -> '(.*)'$/s.exec(change);
    if (!match) continue;
    const [, want, got] = match;
    const inside = problems.find(
      (p) => p.expected !== null && want && p.expected.toLowerCase().includes(want.toLowerCase()),
    );
    if (inside) {
      inside.readAs = inside.readAs ? `${inside.readAs} · ${got}` : got;
      continue;
    }
    if (want) problems.push({ find: want, expected: want, readAs: got });
    else if (got) problems.push({ find: got, expected: null, readAs: got });
  }
  return problems;
};

/**
 * The CSS background that shows one box of a picture, with a margin around it,
 * filling an element of the returned aspect ratio. `box` is left, top, right
 * and bottom as fractions of the picture's size.
 */
export const cropBackground = (
  box: [number, number, number, number],
  width: number,
  height: number,
  margin = 0.15,
) => {
  const [l0, t0, r0, b0] = box;
  const padX = (r0 - l0) * margin + 0.005;
  const padY = (b0 - t0) * margin + 0.01;
  const l = Math.max(0, l0 - padX);
  const r = Math.min(1, r0 + padX);
  const t = Math.max(0, t0 - padY);
  const b = Math.min(1, b0 + padY);
  const bw = r - l;
  const bh = b - t;
  // A background larger than its element moves by (element - background) x
  // position, so the box's left edge lands at the element's left edge when the
  // position is l / (1 - bw).
  const at = (start: number, span: number) => (span >= 1 ? 0 : (start / (1 - span)) * 100);
  return {
    backgroundSize: `${100 / bw}% ${100 / bh}%`,
    backgroundPosition: `${at(l, bw)}% ${at(t, bh)}%`,
    aspectRatio: (bw * width) / (bh * height),
  };
};

/**
 * A run's cost and time, as its card heads them. Either may be missing or
 * null: the scorer writes null for a run whose run.json has none, as in a run
 * folder made by hand from an experiment.
 */
export const costAndTime = (run: RunJson | null | undefined) => {
  const cost = typeof run?.costUsd === "number" ? `$${run.costUsd.toFixed(3)}` : "$?";
  const time = typeof run?.seconds === "number" ? `${run.seconds.toFixed(0)} s` : "? s";
  return `${cost} · ${time}`;
};
