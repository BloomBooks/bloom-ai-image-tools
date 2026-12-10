// How a case's Results pane groups its runs, and what it says the runs were
// given. Improve Quality's runs go in one group per How Much to Do option, by
// the prompt each run sent; every other tool's runs are one group. Kept apart
// from the page so that it can be tested without React.

import { TOOLS } from "../../../../components/tools/tools-registry";
import { RESOLVED_IMAGE_KIND_PARAM } from "../../../../lib/imageKind";
import type { EvalCase } from "../shared/caseModel";
import { IMPROVE_QUALITY_TOOL_ID } from "../shared/caseModel";
import { IMPROVE_QUALITY_OPTION_PARAM } from "../shared/runModel";
import type { RunJson } from "./api";

/** What the summary says of a setting or prompt that is not the same in every run. */
export const VARIES = "Varies: see groups below";

export interface ResultSection {
  key: string;
  heading: string;
  /** The How Much to Do option whose prompt the group's runs sent. */
  option: string | null;
  /** The prompt's first paragraph that puts a run in this group; null for the last groups. */
  paragraph: string | null;
}

export const LINE_DRAWING_HEADING = "Line drawing (the option makes no difference)";
export const EARLIER_PROMPT_HEADING = "An earlier prompt";
export const NO_PROMPT_HEADING = "No prompt recorded";

/**
 * A prompt's first paragraph (the text before its first blank line), with each
 * run of white space as one space. Improve Quality's template puts the
 * option's paragraph first and the size or letterbox sentence after a blank
 * line, and the run path adds its closing sentences after another.
 */
export const firstParagraph = (prompt: string) =>
  prompt
    .trim()
    .split(/\r?\n[ \t]*\r?\n/)[0]
    .replace(/\s+/g, " ")
    .trim();

/** The How Much to Do options, in the menu's order. */
export const improveQualityOptions = (): string[] =>
  TOOLS.find((t) => t.id === IMPROVE_QUALITY_TOOL_ID)?.parameters.find(
    (p) => p.name === IMPROVE_QUALITY_OPTION_PARAM,
  )?.options ?? [];

/**
 * The groups of a tool's results, in the order the pane shows them, or null
 * for a tool whose results are one group. For Improve Quality: one per How
 * Much to Do option in the menu's order, each holding the runs whose prompt
 * starts with the paragraph that the tool's template gives today for that
 * option on a picture that is not a line drawing; then the runs that sent the
 * line-drawing paragraph; then runs whose prompt matches none of today's
 * paragraphs; then runs that recorded no prompt.
 */
export const resultSectionsOf = (toolId: string): ResultSection[] | null => {
  if (toolId !== IMPROVE_QUALITY_TOOL_ID) return null;
  const tool = TOOLS.find((t) => t.id === toolId);
  if (!tool) return null;
  const paragraphFor = (params: Record<string, string>) =>
    firstParagraph(tool.promptTemplate(params));
  return [
    ...improveQualityOptions().map((option) => ({
      key: `option:${option}`,
      heading: option,
      option,
      paragraph: paragraphFor({
        [IMPROVE_QUALITY_OPTION_PARAM]: option,
        [RESOLVED_IMAGE_KIND_PARAM]: "other",
      }),
    })),
    {
      key: "line-drawing",
      heading: LINE_DRAWING_HEADING,
      option: null,
      paragraph: paragraphFor({ [RESOLVED_IMAGE_KIND_PARAM]: "line-art" }),
    },
    { key: "earlier", heading: EARLIER_PROMPT_HEADING, option: null, paragraph: null },
    { key: "none", heading: NO_PROMPT_HEADING, option: null, paragraph: null },
  ];
};

/** The group of `sections` that a run with this prompt goes in. */
export const sectionOfPrompt = (
  sections: ResultSection[],
  promptUsed: string | null | undefined,
): ResultSection => {
  const byKey = (key: string) => sections.find((s) => s.key === key)!;
  if (!promptUsed?.trim()) return byKey("none");
  const first = firstParagraph(promptUsed);
  return sections.find((s) => s.paragraph !== null && s.paragraph === first) ?? byKey("earlier");
};

/**
 * The items in their groups, in the groups' order, leaving out empty groups.
 * A tool with no groups gives one group with no section.
 */
export const groupIntoSections = <T>(
  toolId: string,
  items: T[],
  promptOf: (item: T) => string | null | undefined,
): { section: ResultSection | null; items: T[] }[] => {
  const sections = resultSectionsOf(toolId);
  if (!sections) return items.length ? [{ section: null, items }] : [];
  const keyOf = new Map(items.map((item) => [item, sectionOfPrompt(sections, promptOf(item)).key]));
  return sections
    .map((section) => ({ section, items: items.filter((i) => keyOf.get(i) === section.key) }))
    .filter((g) => g.items.length);
};

/** One setting a run was given: a tool parameter, its reasoning level or its quality. */
export interface RunSetting {
  /** "params.<name>", "reasoningLevel" or "quality". */
  key: string;
  label: string;
  value: string;
}

/**
 * The settings one run was given, other than what the person typed (the pane
 * shows that at the top): the tool's params as run.json records them, else the
 * case's; for a run with no recorded How Much to Do in an option's group, that
 * option; and the reasoning level and quality when the run asked for them.
 */
export const runSettings = (
  run: RunJson | null,
  c: EvalCase,
  section: ResultSection | null,
): RunSetting[] => {
  const tool = TOOLS.find((t) => t.id === c.tool);
  const params: Record<string, string> = { ...(run?.params ?? c.params) };
  if (section?.option && !params[IMPROVE_QUALITY_OPTION_PARAM])
    params[IMPROVE_QUALITY_OPTION_PARAM] = section.option;
  const settings: RunSetting[] = [];
  for (const [name, value] of Object.entries(params)) {
    const param = tool?.parameters.find((p) => p.name === name);
    if (param?.type === "textarea" || param?.type === "text" || !value) continue;
    settings.push({ key: `params.${name}`, label: param?.label ?? name, value });
  }
  if (run?.reasoningLevel)
    settings.push({ key: "reasoningLevel", label: "Reasoning", value: run.reasoningLevel });
  if (run?.quality) settings.push({ key: "quality", label: "Quality", value: run.quality });
  return settings;
};

/** What a setting is in a run that does not set it. */
export const NOT_SET = "not set";

/** The values a setting has across runs, a run without it counting as NOT_SET. */
const valuesAcross = (runs: RunSetting[][], key: string) =>
  new Set(runs.map((settings) => settings.find((s) => s.key === key)?.value ?? NOT_SET));

/**
 * Each setting any of the runs was given, in the order first met, with its
 * value when every run has the same one (a run without it counts as NOT_SET),
 * else VARIES; and the prompt, when every run that recorded one sent the same,
 * else VARIES, or null when none recorded one.
 */
export const summarizeRuns = (
  runs: { settings: RunSetting[]; prompt: string | null | undefined }[],
): { settings: { key: string; label: string; value: string }[]; prompt: string | null } => {
  const order: { key: string; label: string }[] = [];
  for (const run of runs)
    for (const s of run.settings)
      if (!order.some((o) => o.key === s.key)) order.push({ key: s.key, label: s.label });
  const settings = order.map(({ key, label }) => {
    const values = valuesAcross(
      runs.map((run) => run.settings),
      key,
    );
    return { key, label, value: values.size === 1 ? [...values][0] : VARIES };
  });
  const prompts = new Set(
    runs.map((run) => run.prompt).filter((p): p is string => typeof p === "string" && !!p.trim()),
  );
  return {
    settings,
    prompt: prompts.size === 0 ? null : prompts.size === 1 ? [...prompts][0] : VARIES,
  };
};

/**
 * The settings of one run that differ between `runs` (its group), for its
 * card's title, leaving out `omit` (a setting its group's heading already says).
 */
export const differingSettings = (
  mine: RunSetting[],
  runs: RunSetting[][],
  omit: string[] = [],
): RunSetting[] => {
  const keys = new Set(runs.flatMap((settings) => settings.map((s) => s.key)));
  const differs = [...keys].filter(
    (key) => !omit.includes(key) && valuesAcross(runs, key).size > 1,
  );
  return differs.map(
    (key) =>
      mine.find((s) => s.key === key) ?? {
        key,
        label: runs.flatMap((r) => r).find((s) => s.key === key)!.label,
        value: NOT_SET,
      },
  );
};

/**
 * Whether the runs were given different pictures, as each recorded them (a
 * case's image or references can change between runs). Runs that recorded no
 * pictures are not compared.
 */
export const inputsVary = (outputs: { run?: { inputs?: { fixture: string }[] } | null }[]) =>
  new Set(
    outputs
      .map((o) => o.run?.inputs)
      .filter((inputs): inputs is { fixture: string }[] => !!inputs?.length)
      .map((inputs) => inputs.map((i) => i.fixture).join("|")),
  ).size > 1;
