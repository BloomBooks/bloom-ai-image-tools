// The case format of tests/model-evals/cases.json, and the checks the Model Evals
// Manager runs before it saves the file. Shared by the page and the dev-server
// middleware, so it imports nothing from Node or the browser.

/**
 * The sections of the app's tool list, in the order the app shows them
 * (components/tools/ImageTool.tsx). A tool's `group` names its section; a tool
 * with no group is in "default", which the app shows first with no heading.
 */
export const TOOL_SECTIONS = ["default", "enhance", "localize", "text", "games", "more"] as const;
export type ToolSection = (typeof TOOL_SECTIONS)[number];

/** The app's heading for each section; "default" has none. */
export const TOOL_SECTION_TITLES: Record<ToolSection, string> = {
  default: "",
  enhance: "Enhance",
  localize: "Localize",
  text: "Text",
  games: "Games",
  more: "More",
};

/** What grouping needs to know about a tool (a subset of ToolDefinition). */
export interface ToolInfo {
  id: string;
  title: string;
  group?: string;
  stepNumber?: number;
}

const sectionOf = (tool: ToolInfo): ToolSection =>
  TOOL_SECTIONS.includes(tool.group as ToolSection) ? (tool.group as ToolSection) : "default";

/**
 * The tools in each section of the app's list, in the app's order: the sections
 * in TOOL_SECTIONS order, and within a section the tools in the order given,
 * except that numbered tools (the localize steps) go in step order.
 */
export const toolsBySection = <T extends ToolInfo>(
  tools: T[],
): { section: ToolSection; title: string; tools: T[] }[] =>
  TOOL_SECTIONS.map((section) => {
    const inSection = tools
      .map((tool, index) => ({ tool, index }))
      .filter(({ tool }) => sectionOf(tool) === section)
      .sort(
        (a, b) =>
          (a.tool.stepNumber ?? Infinity) - (b.tool.stepNumber ?? Infinity) || a.index - b.index,
      )
      .map(({ tool }) => tool);
    return { section, title: TOOL_SECTION_TITLES[section], tools: inSection };
  });

/**
 * The cases (by index) under each tool, under each section of the app's tool
 * list, in the app's order; cases keep their order in the file. Every section
 * and every tool is listed, with or without cases. `unknownTool` holds the
 * cases whose tool is not in `tools`.
 */
export const groupCasesByTool = <T extends ToolInfo>(
  cases: { tool: string }[],
  tools: T[],
): {
  sections: { section: ToolSection; title: string; tools: { tool: T; cases: number[] }[] }[];
  unknownTool: number[];
} => {
  const known = new Set(tools.map((t) => t.id));
  return {
    sections: toolsBySection(tools).map(({ section, title, tools: inSection }) => ({
      section,
      title,
      tools: inSection.map((tool) => ({
        tool,
        cases: cases.flatMap((c, i) => (c.tool === tool.id ? [i] : [])),
      })),
    })),
    unknownTool: cases.flatMap((c, i) => (known.has(c.tool) ? [] : [i])),
  };
};

/**
 * Words as part of an id or a folder name: lower case, with a hyphen for each
 * run of anything but letters and digits. A tool's title starts each case id
 * ("Create an Image" gives "create-an-image"); a How Much to Do option names a
 * run folder ("Sharpen and clean up" gives "sharpen-and-clean-up").
 */
/** The Improve Quality tool's id, whose cases need an image and a clean original. */
export const IMPROVE_QUALITY_TOOL_ID = "improve_quality";

export const slugOf = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * A case's id as a reader would say it: without the slug of its tool's title
 * that every id starts with (the list already shows the tool), hyphens as
 * spaces, first letter capital. "custom-edit-text-replace" under Custom Edit
 * reads "Text replace".
 */
export const caseTitle = (c: { id: string }, toolTitle: string): string => {
  const prefix = `${slugOf(toolTitle)}-`;
  const rest =
    prefix.length > 1 && c.id.startsWith(prefix) && c.id.length > prefix.length
      ? c.id.slice(prefix.length)
      : c.id;
  const words = rest.replace(/-+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "(no id)";
};

/**
 * The heading over a case's results: its tool's title, then its title as
 * caseTitle derives it from the id but left in lower case, e.g. "Create an
 * Image: with references".
 */
export const caseHeading = (c: { id: string }, toolTitle: string): string => {
  const title = caseTitle(c, toolTitle);
  return `${toolTitle}: ${title === "(no id)" ? title : title[0].toLowerCase() + title.slice(1)}`;
};

/**
 * One case. Fields that this type does not name are kept as they are: the page
 * edits a case by copying it with the changed field, so a field that someone
 * added by hand survives a save.
 */
export interface EvalCase {
  id: string;
  about?: string;
  tool: string;
  params?: Record<string, string>;
  image?: string;
  references?: string[];
  /**
   * Character names, matched by position to `references`. The spec sends each
   * one beside its picture, the way the app sends the name of a character in
   * the Characters strip. An empty string leaves that reference unnamed.
   */
  referenceNames?: string[];
  groundTruth?: string;
  textEdits?: [string, string][];
  maxWordErrors?: number;
  editRegion?: [number, number, number, number];
  expectedLongEdge?: number;
  expectText?: string[];
  expectedPieces?: number;
  /**
   * The most of the result's pixels, from 0 to 1, that may be colored rather
   * than black, white or grey (a pixel whose red, green and blue differ by
   * more than 40). For a tool or style that must give a black-and-white picture.
   */
  maxColoredPixelShare?: number;
  /** For an animated GIF result: the fewest frames it may have. */
  minFrames?: number;
  judge?: string;
  /** Present and true when the spec and the scorer skip this case. */
  disabled?: boolean;
  [key: string]: unknown;
}

/** What the validation needs to know about a tool (a subset of ToolDefinition). */
export interface ToolShape {
  id: string;
  /** When given, a case's id should start with this title's slugOf. */
  title?: string;
  editImage?: boolean;
  referenceImages: "0" | "0+" | "1" | "1+";
  parameters: { name: string }[];
}

export interface Problem {
  severity: "error" | "warning";
  /** Index of the case in the list, or null for a problem with the whole file. */
  caseIndex: number | null;
  caseId?: string;
  field?: string;
  message: string;
}

export interface ValidationOptions {
  /** Whether a path written in a case (relative to the cases file's folder) names a file. */
  fileExists: (relativePath: string) => boolean;
  /** When given, each case's tool, image and references are checked against it. */
  tools?: ToolShape[];
}

/**
 * cases.json as the repo keeps it: two-space JSON with a trailing newline, in
 * the line endings the file already has.
 */
export const serializeCases = (cases: unknown[], eol: "\n" | "\r\n" = "\n"): string =>
  `${JSON.stringify(cases, null, 2)}\n`.replace(/\n/g, eol);

export const lineEndingOf = (text: string): "\n" | "\r\n" =>
  text.includes("\r\n") ? "\r\n" : "\n";

/**
 * A case id names the run folders `<case>--<model>--<repeat>`, so it may not
 * hold "--" or anything a folder name cannot.
 */
export const CASE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPositiveInteger = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

/** Paths in a case are relative to the cases file's folder and must stay inside it. */
export const isSafeRelativePath = (value: string) =>
  value.length > 0 &&
  !value.startsWith("/") &&
  !value.includes("\\") &&
  !/^[a-zA-Z]:/.test(value) &&
  !value.split("/").some((part) => part === ".." || part === "." || part === "");

const withNames = (c: EvalCase, names: string[]): EvalCase => {
  const trimmed = [...names];
  while (trimmed.length && !trimmed[trimmed.length - 1]) trimmed.pop();
  const copy: EvalCase = { ...c, referenceNames: trimmed };
  if (!trimmed.length) delete copy.referenceNames;
  return copy;
};

/**
 * The case with reference `index` named `name`. Unnamed references at the end
 * of the list leave no entry, and a case with no named reference has no
 * `referenceNames` field.
 */
export const withReferenceName = (c: EvalCase, index: number, name: string): EvalCase => {
  const names = Array.from({ length: (c.references ?? []).length }, (_, i) =>
    i === index ? name : (c.referenceNames?.[i] ?? ""),
  );
  return withNames(c, names);
};

/** The case without reference `index`, and without that reference's name. */
export const withoutReference = (c: EvalCase, index: number): EvalCase => {
  const references = (c.references ?? []).filter((_, i) => i !== index);
  const names = (c.referenceNames ?? []).filter((_, i) => i !== index);
  const copy: EvalCase = { ...c, references };
  if (!references.length) delete copy.references;
  return withNames(copy, names);
};

/** Every file a case names, with the field that names it. */
export const filesOfCase = (c: Partial<EvalCase>): { field: string; path: string }[] => {
  const files: { field: string; path: string }[] = [];
  if (typeof c.image === "string") files.push({ field: "image", path: c.image });
  if (Array.isArray(c.references))
    c.references.forEach((ref, i) => {
      if (typeof ref === "string") files.push({ field: `references[${i}]`, path: ref });
    });
  if (typeof c.groundTruth === "string") files.push({ field: "groundTruth", path: c.groundTruth });
  return files;
};

export const validateCases = (cases: unknown, options: ValidationOptions): Problem[] => {
  const problems: Problem[] = [];
  if (!Array.isArray(cases)) {
    return [{ severity: "error", caseIndex: null, message: "The cases file must hold a list." }];
  }
  const seen = new Map<string, number>();
  cases.forEach((raw, caseIndex) => {
    if (!isObject(raw)) {
      problems.push({ severity: "error", caseIndex, message: "A case must be an object." });
      return;
    }
    const c = raw as Partial<EvalCase>;
    const caseId = typeof c.id === "string" ? c.id : undefined;
    const add = (severity: Problem["severity"], field: string | undefined, message: string) =>
      problems.push({ severity, caseIndex, caseId, field, message });

    if (!caseId) add("error", "id", "The case has no id.");
    else if (!CASE_ID_PATTERN.test(caseId))
      add(
        "error",
        "id",
        `The id "${caseId}" may hold only lowercase letters, digits and single hyphens.`,
      );
    else if (seen.has(caseId))
      add("error", "id", `The id "${caseId}" is also the id of case ${seen.get(caseId)! + 1}.`);
    if (caseId) seen.set(caseId, seen.get(caseId) ?? caseIndex);

    if (typeof c.tool !== "string" || !c.tool) add("error", "tool", "The case has no tool.");
    if (c.about !== undefined && typeof c.about !== "string")
      add("error", "about", "About must be text.");
    if (c.disabled !== undefined && typeof c.disabled !== "boolean")
      add("error", "disabled", "Disabled must be true or false.");

    if (c.params !== undefined) {
      if (!isObject(c.params)) add("error", "params", "Params must be an object.");
      else
        for (const [name, value] of Object.entries(c.params))
          if (typeof value !== "string")
            add("error", `params.${name}`, `The parameter "${name}" must be text.`);
    }
    if (
      c.references !== undefined &&
      (!Array.isArray(c.references) || c.references.some((r) => typeof r !== "string"))
    )
      add("error", "references", "References must be a list of file paths.");
    if (c.referenceNames !== undefined) {
      if (!Array.isArray(c.referenceNames) || c.referenceNames.some((n) => typeof n !== "string"))
        add("error", "referenceNames", "Reference names must be a list of names.");
      else if (c.referenceNames.length > (Array.isArray(c.references) ? c.references.length : 0))
        add("error", "referenceNames", "There are more reference names than references.");
    }

    for (const { field, path } of filesOfCase(c)) {
      if (!isSafeRelativePath(path))
        add("error", field, `"${path}" must be a path inside the cases folder, with "/".`);
      else if (!options.fileExists(path)) add("error", field, `The file "${path}" does not exist.`);
    }
    for (const field of ["image", "groundTruth"] as const)
      if (c[field] !== undefined && typeof c[field] !== "string")
        add("error", field, `${field} must be a file path.`);

    // Scorer fields.
    if (c.textEdits !== undefined) {
      const ok =
        Array.isArray(c.textEdits) &&
        c.textEdits.length > 0 &&
        c.textEdits.every(
          (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            pair.every((s) => typeof s === "string" && s.trim().length > 0),
        );
      if (!ok)
        add("error", "textEdits", "Each text edit needs both the old text and the new text.");
    }
    if (
      c.maxWordErrors !== undefined &&
      !(
        typeof c.maxWordErrors === "number" &&
        Number.isInteger(c.maxWordErrors) &&
        c.maxWordErrors >= 0
      )
    )
      add("error", "maxWordErrors", "Max word errors must be a whole number, 0 or more.");
    if (c.maxWordErrors !== undefined && c.textEdits === undefined)
      add("warning", "maxWordErrors", "Max word errors does nothing without text edits.");
    if (c.editRegion !== undefined) {
      const r = c.editRegion;
      const ok =
        Array.isArray(r) &&
        r.length === 4 &&
        r.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0) &&
        r[0] < r[2] &&
        r[1] < r[3];
      if (!ok)
        add(
          "error",
          "editRegion",
          "The edit region must be [left, top, right, bottom] in whole pixels, with left < right and top < bottom.",
        );
    }
    if (c.expectedLongEdge !== undefined && !isPositiveInteger(c.expectedLongEdge))
      add("error", "expectedLongEdge", "The expected long edge must be a whole number of pixels.");
    if (c.expectedPieces !== undefined && !isPositiveInteger(c.expectedPieces))
      add("error", "expectedPieces", "Expected pieces must be a whole number, 1 or more.");
    if (
      c.maxColoredPixelShare !== undefined &&
      !(
        typeof c.maxColoredPixelShare === "number" &&
        c.maxColoredPixelShare >= 0 &&
        c.maxColoredPixelShare <= 1
      )
    )
      add("error", "maxColoredPixelShare", "The colored pixel share must be a number from 0 to 1.");
    if (c.minFrames !== undefined && !isPositiveInteger(c.minFrames))
      add("error", "minFrames", "The fewest frames must be a whole number, 1 or more.");
    if (
      c.expectText !== undefined &&
      (!Array.isArray(c.expectText) ||
        c.expectText.length === 0 ||
        c.expectText.some((s) => typeof s !== "string" || !s.trim()))
    )
      add("error", "expectText", "Expected text must be a list of phrases, none of them empty.");
    if (c.judge !== undefined && (typeof c.judge !== "string" || !c.judge.trim()))
      add("error", "judge", "The judge rubric is empty; remove it or write one.");

    // The scorer reads the input image for these checks.
    if (!c.image)
      for (const field of ["textEdits", "editRegion", "groundTruth", "expectedLongEdge"] as const)
        if (c[field] !== undefined)
          add("error", field, `${field} compares with the image to edit, and this case has none.`);

    if (c.tool === IMPROVE_QUALITY_TOOL_ID && !c.image)
      add("error", "image", "An Improve Quality case needs an image to edit.");
    if (c.tool === IMPROVE_QUALITY_TOOL_ID && !c.groundTruth)
      add(
        "warning",
        "groundTruth",
        "Improve Quality cases are scored best against a ground truth.",
      );
    const hasHardCheck = [
      "textEdits",
      "expectText",
      "expectedLongEdge",
      "expectedPieces",
      "maxColoredPixelShare",
      "minFrames",
      "groundTruth",
      "editRegion",
    ].some((field) => c[field] !== undefined);
    if (!hasHardCheck && c.judge === undefined)
      add(
        "warning",
        undefined,
        "The case has no check and no judge rubric, so any picture passes.",
      );

    if (options.tools && typeof c.tool === "string" && c.tool) {
      const tool = options.tools.find((t) => t.id === c.tool);
      if (!tool) add("error", "tool", `The app has no tool "${c.tool}".`);
      else {
        const prefix = tool.title ? `${slugOf(tool.title)}-` : "";
        if (prefix && caseId && !(caseId.startsWith(prefix) && caseId.length > prefix.length))
          add(
            "warning",
            "id",
            `The id should start with "${prefix}", for its tool ${tool.title}, and go on with what the case tests.`,
          );
        const editsImage = tool.editImage !== false;
        if (editsImage && !c.image) add("error", "image", "This tool edits an image; choose one.");
        if (!editsImage && c.image)
          add("error", "image", "This tool makes a new picture and takes no image to edit.");
        const refs = Array.isArray(c.references) ? c.references.length : 0;
        if (tool.referenceImages === "0" && refs > 0)
          add("error", "references", "This tool takes no reference images.");
        if (tool.referenceImages === "1" && refs !== 1)
          add("error", "references", "This tool takes exactly one reference image.");
        if (tool.referenceImages === "1+" && refs < 1)
          add("error", "references", "This tool needs at least one reference image.");
        if (isObject(c.params))
          for (const name of Object.keys(c.params))
            if (!tool.parameters.some((p) => p.name === name))
              add("warning", `params.${name}`, `The tool has no parameter "${name}".`);
      }
    }
  });
  return problems;
};
