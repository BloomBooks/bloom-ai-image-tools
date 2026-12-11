import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseHeading,
  caseTitle,
  groupCasesByTool,
  slugOf,
  lineEndingOf,
  serializeCases,
  validateCases,
  withoutReference,
  withReferenceName,
  type EvalCase,
  type ToolShape,
} from "../shared/caseModel";
import {
  caseInputs,
  costAndTime,
  cropBackground,
  describeFailure,
  judgeLines,
  JUDGE_CHECK,
  objectiveChecks,
  textProblems,
  inputsNote,
  inputsVary,
  runInputs,
  scorerChecks,
  whatWasSent,
  type Output,
} from "../client/reviewInputs";
import {
  cheapestNearBest,
  JUDGE_MARGIN,
  optionsWithDistinctPrompts,
  estimateCost,
  mergeRating,
  parseRating,
  jobLabel,
  parseJobLabel,
  parseRunFolderName,
  runFolderName,
  runsOfCase,
  summarizeByTool,
  type ReportRun,
} from "../shared/runModel";
import {
  fixturePathFor,
  hashOf,
  planFixtureWrite,
  readCasesFile,
  saveCasesFile,
  saveRating,
} from "../server/files";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { setRecommendedModelIds } from "../server/toolDefaults";
import { parseLocations } from "../server/textLocate";
import type { CaseReviewSummary, RunJson, Score } from "../client/api";
import { caseListed, firstCaseToOpen } from "../client/CasesTab";
import { isModelEvalsDataPath } from "../server/plugin";
import {
  readCaseHistory,
  readJobs,
  readReportRuns,
  readReviewSummary,
  scorerOwnResult,
} from "../server/runs";
import { runModelName, typedTexts } from "../client/reviewParts";
import { optionsToRun } from "../client/lineDrawings";
import { loupeView } from "../client/Magnifier";
import { imageFromPaste, sniffImageType, type PastedItem } from "../shared/pastedImage";
import {
  differingSettings,
  EARLIER_PROMPT_HEADING,
  firstParagraph,
  groupIntoSections,
  improveQualityOptions,
  LINE_DRAWING_HEADING,
  NO_PROMPT_HEADING,
  NOT_SET,
  resultSectionsOf,
  runSettings,
  sectionOfPrompt,
  summarizeRuns,
  VARIES,
  type RunSetting,
} from "../client/resultSections";
import { closingCouldLoseEdits, createAutosaver, type AutosaveState } from "../client/autosave";

const repoCasesFile = path.resolve(__dirname, "..", "..", "cases.json");

const base = (overrides: Partial<EvalCase> = {}): EvalCase => ({
  id: "edit-one",
  tool: "custom",
  params: { prompt: "make it red" },
  image: "fixtures/a.png",
  judge: "Is it red?",
  ...overrides,
});

const errorsOf = (
  cases: unknown,
  exists: string[] = ["fixtures/a.png", "fixtures/b.png"],
  tools?: ToolShape[],
) =>
  validateCases(cases, { fileExists: (p) => exists.includes(p), tools })
    .filter((p) => p.severity === "error")
    .map((p) => `${p.caseId ?? p.caseIndex}:${p.field ?? ""}`);

describe("groupCasesByTool", () => {
  const tools = [
    { id: "make", title: "Create an Image", group: "more" },
    { id: "iq", title: "Improve Quality", group: "enhance" },
    { id: "apply", title: "Apply Localized Characters", group: "localize", stepNumber: 3 },
    { id: "extract", title: "Extract Cast of Characters", group: "localize", stepNumber: 1 },
    { id: "custom", title: "Custom Edit", group: "enhance" },
    { id: "plain", title: "Plain" },
  ];
  const cases = [
    { tool: "custom" },
    { tool: "make" },
    { tool: "iq" },
    { tool: "gone" },
    { tool: "custom" },
    { tool: "apply" },
  ];
  const grouped = groupCasesByTool(cases, tools);

  it("lists the app's sections in the app's order, the ungrouped tools first", () => {
    expect(grouped.sections.map((s) => s.title)).toEqual([
      "",
      "Enhance",
      "Localize",
      "Text",
      "Games",
      "More",
    ]);
  });
  it("lists each section's tools in the order given, numbered tools in step order", () => {
    expect(grouped.sections.map((s) => s.tools.map((t) => t.tool.id))).toEqual([
      ["plain"],
      ["iq", "custom"],
      ["extract", "apply"],
      [],
      [],
      ["make"],
    ]);
  });
  it("puts each case under its tool, in file order, and sets aside a case whose tool is unknown", () => {
    const casesOf = (id: string) =>
      grouped.sections.flatMap((s) => s.tools).find((t) => t.tool.id === id)?.cases;
    expect(casesOf("custom")).toEqual([0, 4]);
    expect(casesOf("make")).toEqual([1]);
    expect(casesOf("extract")).toEqual([]);
    expect(grouped.unknownTool).toEqual([3]);
  });
});

describe("slugOf", () => {
  it("lower-cases a tool title and joins its words with hyphens", () => {
    expect(slugOf("Create an Image")).toBe("create-an-image");
    expect(slugOf("PDF to Images")).toBe("pdf-to-images");
    expect(slugOf("  Make GIF! ")).toBe("make-gif");
  });
});

describe("what the person typed, at the top of a case's results", () => {
  it("lists every text field the case fills, in the tool's order, and no other setting", () => {
    expect(
      typedTexts(
        base({
          tool: "change_text",
          params: { replace: "over the age span of 25-83", match: "between age groups" },
        }),
      ),
    ).toEqual([
      { label: "Text to Match", text: "between age groups" },
      { label: "New Text", text: "over the age span of 25-83" },
    ]);
  });
});

describe("caseHeading", () => {
  it("puts the tool's title first and the case's title after it in lower case", () => {
    expect(caseHeading({ id: "create-an-image-with-references" }, "Create an Image")).toBe(
      "Create an Image: with references",
    );
  });
});

describe("caseTitle", () => {
  it("drops the slug of the tool's title and turns hyphens into spaces", () => {
    expect(caseTitle({ id: "custom-edit-text-replace" }, "Custom Edit")).toBe("Text replace");
    expect(caseTitle({ id: "improve-quality-wide-banner" }, "Improve Quality")).toBe("Wide banner");
    expect(caseTitle({ id: "create-an-image-plain-three-cats" }, "Create an Image")).toBe(
      "Plain three cats",
    );
  });
  it("keeps an id that does not start with its tool's slug", () => {
    expect(caseTitle({ id: "edit-text-replace" }, "Custom Edit")).toBe("Edit text replace");
    expect(caseTitle({ id: "custom-editor-x" }, "Custom Edit")).toBe("Custom editor x");
  });
  it("keeps an id that is only the tool's slug, and names an empty id", () => {
    expect(caseTitle({ id: "make-gif" }, "Make GIF")).toBe("Make gif");
    expect(caseTitle({ id: "" }, "Make GIF")).toBe("(no id)");
  });
});

describe("validateCases", () => {
  it("accepts the repo's cases.json", () => {
    const { cases } = readCasesFile(repoCasesFile);
    const dir = path.dirname(repoCasesFile);
    const problems = validateCases(cases, { fileExists: (p) => fs.existsSync(path.join(dir, p)) });
    expect(problems.filter((p) => p.severity === "error")).toEqual([]);
  });

  it("finds a repeated id", () => {
    expect(errorsOf([base(), base()])).toEqual(["edit-one:id"]);
  });

  it("refuses an id that would break the run folder names", () => {
    expect(errorsOf([base({ id: "a--b" })])).toEqual(["a--b:id"]);
    expect(errorsOf([base({ id: "Has Space" })])).toEqual(["Has Space:id"]);
  });

  it("finds a missing file and a path that leaves the folder", () => {
    expect(errorsOf([base({ references: ["fixtures/missing.png", "../secret.png"] })])).toEqual([
      "edit-one:references[0]",
      "edit-one:references[1]",
    ]);
  });

  it("requires an image for Improve Quality cases and for the checks that compare with it", () => {
    expect(
      errorsOf([base({ tool: "improve_quality", image: undefined, editRegion: [0, 0, 10, 10] })]),
    ).toEqual(["edit-one:editRegion", "edit-one:image"]);
    expect(errorsOf([base({ image: undefined, editRegion: [0, 0, 10, 10] })])).toEqual([
      "edit-one:editRegion",
    ]);
  });

  it("checks the scorer fields' shapes", () => {
    expect(
      errorsOf([
        base({
          editRegion: [10, 0, 5, 10],
          textEdits: [["only one"]] as unknown as [string, string][],
          maxWordErrors: -1,
          expectedPieces: 0,
          maxColoredPixelShare: 1.5,
          minFrames: 0,
          expectText: [""],
        }),
      ]),
    ).toEqual([
      "edit-one:textEdits",
      "edit-one:maxWordErrors",
      "edit-one:editRegion",
      "edit-one:expectedPieces",
      "edit-one:maxColoredPixelShare",
      "edit-one:minFrames",
      "edit-one:expectText",
    ]);
  });

  it("checks the case against its tool's images when the tools are known", () => {
    const tools: ToolShape[] = [
      { id: "custom", referenceImages: "0+", parameters: [{ name: "prompt" }] },
      { id: "make", editImage: false, referenceImages: "1+", parameters: [] },
    ];
    expect(errorsOf([base({ tool: "nope" })], undefined, tools)).toEqual(["edit-one:tool"]);
    expect(errorsOf([base({ id: "x", tool: "make", params: {} })], undefined, tools)).toEqual([
      "x:image",
      "x:references",
    ]);
  });

  it("warns when a case's id does not start with the slug of its tool's title", () => {
    const tools: ToolShape[] = [
      {
        id: "custom",
        title: "Custom Edit",
        referenceImages: "0+",
        parameters: [{ name: "prompt" }],
      },
    ];
    const idWarnings = (id: string) =>
      validateCases([base({ id })], { fileExists: () => true, tools }).filter(
        (p) => p.field === "id" && p.severity === "warning",
      ).length;
    expect(idWarnings("custom-edit-local")).toBe(0);
    expect(idWarnings("edit-local")).toBe(1);
    expect(idWarnings("custom-edit")).toBe(1);
  });

  it("finds every id in the repo's cases.json starting with its tool's slug", () => {
    const { cases } = readCasesFile(repoCasesFile);
    const problems = validateCases(cases, { fileExists: () => true, tools: TOOLS });
    expect(problems.filter((p) => p.field === "id")).toEqual([]);
  });

  it("checks the reference names against the references", () => {
    const refs = ["fixtures/a.png", "fixtures/b.png"];
    expect(errorsOf([base({ references: refs, referenceNames: ["Snow", ""] })])).toEqual([]);
    expect(errorsOf([base({ references: refs, referenceNames: ["A", "B", "C"] })])).toEqual([
      "edit-one:referenceNames",
    ]);
    expect(
      errorsOf([base({ references: refs, referenceNames: [7] as unknown as string[] })]),
    ).toEqual(["edit-one:referenceNames"]);
  });

  it("checks the disabled flag's type", () => {
    expect(errorsOf([base({ disabled: true })])).toEqual([]);
    expect(errorsOf([base({ disabled: "yes" as unknown as boolean })])).toEqual([
      "edit-one:disabled",
    ]);
  });
});

describe("naming a case's references", () => {
  const two = base({ references: ["fixtures/a.png", "fixtures/b.png"] });

  it("names one reference and keeps the names in step with the references", () => {
    expect(withReferenceName(two, 1, "Snow").referenceNames).toEqual(["", "Snow"]);
    const both = withReferenceName(withReferenceName(two, 1, "Snow"), 0, "Midnight");
    expect(both.referenceNames).toEqual(["Midnight", "Snow"]);
  });

  it("drops the field when no reference has a name", () => {
    const named = withReferenceName(two, 1, "Snow");
    expect("referenceNames" in withReferenceName(named, 1, "")).toBe(false);
  });

  it("removes a reference's name with the reference", () => {
    const both = { ...two, referenceNames: ["Midnight", "Snow"] };
    const left = withoutReference(both, 0);
    expect(left.references).toEqual(["fixtures/b.png"]);
    expect(left.referenceNames).toEqual(["Snow"]);
    const none = withoutReference(withoutReference(both, 0), 0);
    expect("references" in none || "referenceNames" in none).toBe(false);
  });
});

describe("the cases file", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-evals-manager-test-"));
    fs.mkdirSync(path.join(dir, "fixtures"));
    fs.writeFileSync(path.join(dir, "fixtures", "a.png"), "x");
    file = path.join(dir, "cases.json");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("writes the repo's cases.json back byte for byte", () => {
    const text = fs.readFileSync(repoCasesFile, "utf8");
    expect(serializeCases(JSON.parse(text), lineEndingOf(text))).toBe(text);
  });

  it("keeps the file's Windows line endings", () => {
    fs.writeFileSync(file, serializeCases([base()], "\r\n"));
    const loaded = readCasesFile(file);
    saveCasesFile(file, [base({ about: "x" })], loaded.version);
    const text = fs.readFileSync(file, "utf8");
    expect(text.split("\n").length - 1).toBe(text.split("\r\n").length - 1);
  });

  it("keeps fields it does not know, in their place", () => {
    fs.writeFileSync(
      file,
      serializeCases([{ ...base(), someoneAdded: { deep: [1, 2] }, zLast: "z" }]),
    );
    const loaded = readCasesFile(file);
    const edited = loaded.cases.map((c) => ({ ...c, about: "changed" }));
    saveCasesFile(file, edited, loaded.version);
    const text = fs.readFileSync(file, "utf8");
    expect(JSON.parse(text)[0]).toEqual({
      ...base(),
      someoneAdded: { deep: [1, 2] },
      zLast: "z",
      about: "changed",
    });
    expect(Object.keys(JSON.parse(text)[0]).indexOf("someoneAdded")).toBe(5);
    expect(text.endsWith("]\n")).toBe(true);
  });

  it("refuses to save over a file that changed since it was read", () => {
    fs.writeFileSync(file, serializeCases([base()]));
    const loaded = readCasesFile(file);
    fs.writeFileSync(file, serializeCases([base({ about: "someone else" })]));
    expect(() => saveCasesFile(file, loaded.cases, loaded.version)).toThrow(/changed on disk/);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))[0].about).toBe("someone else");
  });

  it("refuses to save invalid cases and leaves the file alone", () => {
    fs.writeFileSync(file, serializeCases([base()]));
    const loaded = readCasesFile(file);
    expect(() => saveCasesFile(file, [base(), base()], loaded.version)).toThrow(/problem/);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toHaveLength(1);
    expect(fs.readdirSync(dir).sort()).toEqual(["cases.json", "fixtures"]);
  });
});

describe("fixture naming", () => {
  it("makes a lowercase hyphenated name under fixtures, keeping subfolders", () => {
    expect(fixturePathFor("", "My Photo (1).JPEG")).toBe("fixtures/my-photo-1.jpg");
    expect(fixturePathFor("app/Village Page 4", "x.png")).toBe("fixtures/app/village-page-4.png");
    expect(fixturePathFor("fixtures/../evil", "x.png")).toBe("fixtures/image/evil.png");
  });

  it("refuses a file that is not an image", () => {
    expect(() => fixturePathFor("", "notes.txt")).toThrow(/not a PNG/);
  });

  const plan = (files: Record<string, string>, overwrite = false, upload = "new") =>
    planFixtureWrite({
      wanted: "fixtures/a.png",
      uploadHash: hashOf(upload),
      hashAt: (p) => (p in files ? hashOf(files[p]) : null),
      usedBy: (p) => (p === "fixtures/a.png" ? ["case-1"] : []),
      overwrite,
    });

  it("writes a new name, reuses an identical file, and asks before replacing a different one", () => {
    expect(plan({})).toEqual({ kind: "write", path: "fixtures/a.png", replaces: false });
    expect(plan({ "fixtures/a.png": "new" })).toEqual({ kind: "reuse", path: "fixtures/a.png" });
    expect(plan({ "fixtures/a.png": "old", "fixtures/a-2.png": "other" })).toEqual({
      kind: "conflict",
      path: "fixtures/a.png",
      usedBy: ["case-1"],
      suggestedPath: "fixtures/a-3.png",
    });
    expect(plan({ "fixtures/a.png": "old" }, true)).toEqual({
      kind: "write",
      path: "fixtures/a.png",
      replaces: true,
    });
  });
});

describe("ratings", () => {
  it("sets, replaces and removes one run's rating and keeps the rest", () => {
    const first = mergeRating(undefined, "a--m--1", { rating: 7, verdict: null, note: "" });
    const second = mergeRating(
      { ...first, other: { rating: 2, verdict: "fail", note: "x" } },
      "a--m--1",
      {
        rating: 9,
        verdict: "pass",
        note: "good",
      },
    );
    expect(second).toEqual({
      "a--m--1": { rating: 9, verdict: "pass", note: "good" },
      other: { rating: 2, verdict: "fail", note: "x" },
    });
    expect(mergeRating(second, "a--m--1", { rating: null, verdict: null, note: " " })).toEqual({
      other: { rating: 2, verdict: "fail", note: "x" },
    });
  });

  it("refuses a rating outside 0-10 or an unknown verdict", () => {
    expect(() => parseRating({ rating: 11 })).toThrow();
    expect(() => parseRating({ rating: 5, verdict: "maybe" })).toThrow();
    expect(parseRating({ rating: 0 })).toEqual({ rating: 0, verdict: null, note: "" });
  });

  it("saves ratings.json beside the runs, keeping earlier entries", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-evals-ratings-test-"));
    try {
      saveRating(dir, "a--m--1", { rating: 3, verdict: null, note: "" });
      saveRating(dir, "b--m--1", { rating: null, verdict: "fail", note: "face wrong" });
      expect(JSON.parse(fs.readFileSync(path.join(dir, "ratings.json"), "utf8"))).toEqual({
        "a--m--1": { rating: 3, verdict: null, note: "" },
        "b--m--1": { rating: null, verdict: "fail", note: "face wrong" },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("run folders and cost", () => {
  it("reads back the folder names the spec writes", () => {
    const name = runFolderName("improve-quality-line-art", "openai/gpt-image-2.5-sunburst", 2);
    expect(name).toBe("improve-quality-line-art--openai_gpt-image-2.5-sunburst--2");
    expect(parseRunFolderName(name)).toEqual({
      caseId: "improve-quality-line-art",
      model: "openai_gpt-image-2.5-sunburst",
      option: null,
      repeat: 2,
    });
    expect(parseRunFolderName("report.html")).toBeNull();
  });

  it("names a run of one How Much to Do option with the option's words, and reads it back", () => {
    const name = runFolderName(
      "improve-quality-photo-portrait",
      "openai/gpt-image-2.5-sunburst",
      1,
      "Sharpen and clean up",
    );
    expect(name).toBe(
      "improve-quality-photo-portrait--openai_gpt-image-2.5-sunburst--sharpen-and-clean-up--1",
    );
    expect(parseRunFolderName(name)).toEqual({
      caseId: "improve-quality-photo-portrait",
      model: "openai_gpt-image-2.5-sunburst",
      option: "sharpen-and-clean-up",
      repeat: 1,
    });
    // The case is still the folder name's first part, which the server falls back on.
    expect(name.split("--")[0]).toBe("improve-quality-photo-portrait");
    expect(parseRunFolderName("a--b--c--d--1")).toBeNull();
  });

  it("writes and reads back the spec's line for a run, with and without an option", () => {
    expect(jobLabel("c", "x/m", 2)).toBe("c | x/m | 2");
    expect(jobLabel("c", "x/m", 2, "Just sharpen")).toBe("c | x/m | Just sharpen | 2");
    expect(parseJobLabel("c | x/m | Just sharpen | 2")).toEqual({
      caseId: "c",
      model: "x/m",
      option: "Just sharpen",
      repeat: 2,
    });
    expect(parseJobLabel("c | x/m | 1\r")).toEqual({
      caseId: "c",
      model: "x/m",
      option: null,
      repeat: 1,
    });
    expect(parseJobLabel("nonsense")).toBeNull();
  });

  it("multiplies a case's estimate by the runs it makes on each model", () => {
    const estimate = estimateCost(
      ["iq", "other"],
      ["m"],
      2,
      { byCaseAndModel: {}, byModel: { m: { meanUsd: 0.1, runs: 1 } } },
      [],
      (id) => (id === "iq" ? 3 : 1),
    );
    // iq: 3 options x 2 repeats; other: 2 repeats.
    expect(estimate.runCount).toBe(8);
    expect(estimate.runsUsd).toBeCloseTo(0.8);
  });

  it("estimates from past runs of the same case and model, then the model, then a guess", () => {
    const estimate = estimateCost(
      ["a", "b"],
      ["m", "n", "free"],
      2,
      {
        byCaseAndModel: { "a|m": { meanUsd: 0.1, runs: 1 } },
        byModel: { m: { meanUsd: 0.2, runs: 3 } },
      },
      ["free"],
    );
    // a|m 0.1, b|m 0.2, a|n 0.15, b|n 0.15, free 0; each twice.
    expect(estimate.runsUsd).toBeCloseTo(1.2);
    expect(estimate.runCount).toBe(12);
    expect(estimate.scoringUsd).toBeCloseTo(0.24);
    expect(estimate.guessed).toBe(3);
  });
});

describe("what a run's models were given", () => {
  const output = (model: string, promptUsed: string | undefined, requests?: unknown[]): Output =>
    ({
      folder: `c--${model}--1`,
      caseId: "c",
      score: undefined,
      images: [],
      run: { case: "c", tool: "custom", model, repeat: 1, promptUsed, requests },
    }) as Output;

  it("shows a prompt once with every model that got it, and each model's other settings", () => {
    const { prompts, settings } = whatWasSent([
      output("a/x", "Edit it.", [
        { url: "u", model: "a/x", status: 500, request: { model: "a/x", size: "1K" } },
        {
          url: "u",
          model: "a/x",
          status: 200,
          request: { model: "a/x", prompt: "Edit it.", size: "2K" },
        },
      ]),
      output("b/y", "Edit it."),
      output("c/z", "Edit it, wide."),
    ]);
    expect(prompts).toEqual([
      { text: "Edit it.", models: ["a/x", "b/y"] },
      { text: "Edit it, wide.", models: ["c/z"] },
    ]);
    // The request that produced the result, without the prompt and model it repeats.
    expect(settings[0].settings).toEqual([["size", "2K"]]);
    // A run from before the requests were recorded.
    expect(settings[1].settings).toBeNull();
  });
});

describe("what the scorer badge says it checked", () => {
  it("lists nothing for a case the scorer has nothing to measure on", () => {
    expect(scorerChecks(base({ judge: "Is it red?" }))).toEqual([]);
  });

  it("lists the text checks of a text case", () => {
    expect(
      scorerChecks(base({ textEdits: [["between age groups", "over 25-83"]], maxWordErrors: 1 })),
    ).toEqual([
      'The text has "over 25-83" and no longer "between age groups"',
      "At most 1 other word(s) changed",
    ]);
  });

  it("lists the size, similarity and judge checks of an Improve Quality case", () => {
    const checks = scorerChecks(
      base({
        tool: "improve_quality",
        groundTruth: "fixtures/b.png",
        expectedLongEdge: 1920,
      }),
    );
    expect(checks).toHaveLength(3);
    expect(checks[2]).toBe("The judge scores it 8 or more");
  });
});

describe("the Models by tool report", () => {
  const run = (over: Partial<ReportRun>): ReportRun => ({
    runId: "model-evals/r",
    folder: "f",
    case: "c1",
    tool: "custom",
    model: "a/cheap",
    costUsd: 0.02,
    seconds: 20,
    error: null,
    scorerPassed: true,
    judge: 7,
    awaitingScore: false,
    rating: null,
    verdict: null,
    ...over,
  });

  it("adds up each model's runs of a tool, your rating and verdict before the judge's and the scorer's", () => {
    const [cheap] = summarizeByTool([
      run({ judge: 6 }),
      run({ case: "c2", judge: 9, rating: 3, scorerPassed: true, verdict: "fail" }),
      run({ case: "c2", judge: null, scorerPassed: null }),
      run({ error: "HTTP 402", costUsd: 0, judge: null, scorerPassed: false }),
    ]).get("custom")!;
    expect(cheap).toMatchObject({ runs: 4, cases: 2, errors: 1, checked: 3, passed: 1 });
    // Scores 6 and 3 (yours over the judge's 9); the run never judged has none.
    expect(cheap.meanScore).toBe(4.5);
    expect(cheap.meanRating).toBe(3);
    expect(cheap.meanJudge).toBe(7.5);
    // The run with an error is left out of the cost.
    expect(cheap.meanCostUsd).toBeCloseTo(0.02);
  });

  it("picks within the same margin as the scorer's report", () => {
    const scorer = fs.readFileSync(
      path.join(__dirname, "..", "..", "score_model_evals.py"),
      "utf8",
    );
    expect(Number(/^JUDGE_MARGIN = (.+)$/m.exec(scorer)?.[1])).toBe(JUDGE_MARGIN);
  });

  it("favors the cheapest model within a point of the best that passed everything", () => {
    const models = summarizeByTool([
      run({ model: "a/cheap", judge: 7, costUsd: 0.02 }),
      run({ model: "b/dear", judge: 8, costUsd: 0.04 }),
      run({ model: "c/best-but-failed", judge: 10, costUsd: 0.01, scorerPassed: false }),
    ]).get("custom")!;
    expect(cheapestNearBest(models)).toBe("a/cheap");
    const further = summarizeByTool([
      run({ model: "a/cheap", judge: 6, costUsd: 0.02 }),
      run({ model: "b/dear", judge: 8, costUsd: 0.04 }),
    ]).get("custom")!;
    expect(cheapestNearBest(further)).toBe("b/dear");
  });

  it("recommends no model while some of its runs still wait for a judge", () => {
    const models = summarizeByTool([
      run({ model: "a/one-judged", judge: 10, costUsd: 0.01 }),
      run({ model: "a/one-judged", case: "c2", judge: null, awaitingScore: true, costUsd: 0.01 }),
      run({ model: "b/all-judged", judge: 7, costUsd: 0.04 }),
      run({ model: "b/all-judged", case: "c2", judge: 7, costUsd: 0.04 }),
    ]).get("custom")!;
    expect(cheapestNearBest(models)).toBe("b/all-judged");
  });

  it("still recommends when some cases ask for no judge", () => {
    const models = summarizeByTool([
      run({ model: "a/cheap", judge: 8, costUsd: 0.01 }),
      // A text-only case: checked, never judged, and not waiting for a judge.
      run({ model: "a/cheap", case: "c2", judge: null, costUsd: 0.01 }),
    ]).get("custom")!;
    expect(cheapestNearBest(models)).toBe("a/cheap");
  });

  it("does not compare a model that ran fewer of the tool's cases", () => {
    const models = summarizeByTool([
      run({ model: "a/cheap", case: "c1", judge: 7, costUsd: 0.02 }),
      run({ model: "a/cheap", case: "c2", judge: 7, costUsd: 0.02 }),
      run({ model: "b/one-lucky-run", case: "c1", judge: 10, costUsd: 0.01 }),
    ]).get("custom")!;
    expect(cheapestNearBest(models)).toBe("a/cheap");
  });
});

describe("the review's magnifier", () => {
  // A 2000x1000 picture drawn with object-fit: contain in a 400x400 box at
  // (100, 50): it is drawn 400x200, from y = 150 to 350.
  const box = { left: 100, top: 50, width: 400, height: 400 };
  const natural = { width: 2000, height: 1000 };

  it("centres the spot under the mouse, at the picture's own pixels", () => {
    // The mouse is at the drawn picture's centre, which is pixel (1000, 500).
    const view = loupeView(box, natural, 300, 250, 300)!;
    expect(view.magnification).toBe(5);
    expect(view.backgroundWidth).toBe(2000);
    expect(view.backgroundHeight).toBe(1000);
    expect(view.backgroundX).toBe(150 - 1000);
    expect(view.backgroundY).toBe(150 - 500);
  });

  it("magnifies a picture drawn larger than its own size at least four times", () => {
    const view = loupeView(box, { width: 100, height: 100 }, 300, 250, 300)!;
    expect(view.magnification).toBe(4);
    expect(view.backgroundWidth).toBe(1600);
  });

  it("shows nothing over the empty margin beside the picture", () => {
    expect(loupeView(box, natural, 300, 100)).toBeNull();
    // Before the picture has loaded, its size is not known.
    expect(loupeView(box, { width: 0, height: 0 }, 300, 250)).toBeNull();
  });
});

describe("a case's runs from every run folder", () => {
  let temp: string;
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "model-evals-history-"));
    // os.tmpdir() reads these, so the run folders are looked for under `temp`.
    process.env.TEMP = process.env.TMP = process.env.TMPDIR = temp;
  });
  afterEach(() => {
    Object.assign(process.env, saved);
    fs.rmSync(temp, { recursive: true, force: true });
  });

  const writeRun = (runFolder: string, caseId: string, model: string) => {
    const dir = path.join(temp, "model-evals", runFolder, runFolderName(caseId, model, 1));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "run.json"),
      JSON.stringify({ case: caseId, model, repeat: 1, results: [] }),
    );
  };

  it("lists only the folders that ran the case, newest first, with their own ratings", () => {
    writeRun("older", "infographic", "x/m");
    writeRun("other", "banner", "x/m");
    writeRun("newer", "infographic", "y/n");
    writeRun("newer", "banner", "y/n");
    fs.writeFileSync(
      path.join(temp, "model-evals", "newer", "ratings.json"),
      JSON.stringify({
        [runFolderName("infographic", "y/n", 1)]: { rating: 7, verdict: null, note: "" },
        [runFolderName("banner", "y/n", 1)]: { rating: 2, verdict: null, note: "" },
      }),
    );
    // The folder times change as files land in them, so set them last.
    for (const [name, iso] of [
      ["older", "2026-12-09T10:00:00Z"],
      ["other", "2026-12-09T11:00:00Z"],
      ["newer", "2026-12-09T12:00:00Z"],
    ])
      fs.utimesSync(path.join(temp, "model-evals", name), new Date(iso), new Date(iso));

    const history = readCaseHistory("infographic");

    expect(history.map((f) => f.id)).toEqual(["model-evals/newer", "model-evals/older"]);
    expect(history[0].runs.map((r) => r.folder)).toEqual([runFolderName("infographic", "y/n", 1)]);
    expect(Object.keys(history[0].ratings)).toEqual([runFolderName("infographic", "y/n", 1)]);
  });

  it("reports only the runs of cases that the scorer still scores", () => {
    for (const caseId of ["kept", "deleted"]) {
      const dir = path.join(temp, "model-evals", "run", runFolderName(caseId, "x/m", 1));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, "run.json"),
        JSON.stringify({ case: caseId, tool: "improve_quality", model: "x/m", results: [{}] }),
      );
    }

    const runs = readReportRuns(new Set(["kept"]));

    expect(runs.map((r) => [r.case, r.awaitingScore])).toEqual([["kept", true]]);
  });

  it("counts each case's results and reviews across folders, a lone pass or fail included", () => {
    writeRun("older", "infographic", "x/m");
    writeRun("newer", "infographic", "y/n");
    writeRun("newer", "banner", "y/n");
    fs.writeFileSync(
      path.join(temp, "model-evals", "older", "ratings.json"),
      JSON.stringify({
        [runFolderName("infographic", "x/m", 1)]: { rating: null, verdict: "fail", note: "" },
      }),
    );
    fs.writeFileSync(
      path.join(temp, "model-evals", "newer", "ratings.json"),
      JSON.stringify({
        // A note alone is not a review.
        [runFolderName("infographic", "y/n", 1)]: { rating: null, verdict: null, note: "hmm" },
      }),
    );

    const byCase = Object.fromEntries(readReviewSummary().map((s) => [s.caseId, s]));

    expect(byCase.infographic).toMatchObject({ outputs: 2, reviewed: 1 });
    expect([...byCase.infographic.runIds].sort()).toEqual([
      "model-evals/newer",
      "model-evals/older",
    ]);
    expect(byCase.banner).toMatchObject({ outputs: 1, reviewed: 0 });
  });
});

describe("the Run tab's list of what a run is doing", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-evals-jobs-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const writeRun = (caseId: string, model: string, run: object) => {
    const folder = path.join(dir, runFolderName(caseId, model, 1));
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "run.json"), JSON.stringify(run));
  };

  it("marks each job waiting, running, done or failed from the log and its run.json", () => {
    writeRun("a", "x/m", { seconds: 12.4, costUsd: 0.03, error: null, results: ["result-1.png"] });
    writeRun("a", "y/n", { seconds: 3, costUsd: 0, error: "HTTP 402", results: [] });
    writeRun("b", "y/n", { seconds: 5, costUsd: 0.01, error: null, results: [] });
    const log = [
      "Running 1 test using 1 worker",
      "started  a | x/m | 1",
      "ok  a | x/m | 1",
      "started  a | y/n | 1",
      "started  b | x/m | 1\r",
    ].join("\n");

    const jobs = readJobs(dir, { cases: ["a", "b"], models: ["x/m", "y/n"], repeats: 1 }, log);

    expect(jobs.map((j) => `${j.case} ${j.model} ${j.state} ${j.error ?? ""}`.trim())).toEqual([
      "a x/m ok",
      "a y/n failed HTTP 402",
      "b x/m running",
      "b y/n failed no image came back",
    ]);
    expect(jobs[0]).toMatchObject({ seconds: 12.4, costUsd: 0.03 });
  });

  it("lists every job as waiting before the spec starts any", () => {
    const jobs = readJobs(dir, { cases: ["a"], models: ["x/m"], repeats: 2 }, "");
    expect(jobs.map((j) => `${j.repeat} ${j.state}`)).toEqual(["1 waiting", "2 waiting"]);
  });

  it("lists the runs the spec queued, one per How Much to Do option, from their own folders", () => {
    const folder = path.join(dir, runFolderName("iq", "x/m", 1, "Just sharpen"));
    fs.mkdirSync(folder);
    fs.writeFileSync(
      path.join(folder, "run.json"),
      JSON.stringify({ seconds: 9, costUsd: 0.05, error: null, results: ["result-1.png"] }),
    );
    const log = [
      "queued  iq | x/m | Just sharpen | 1",
      "queued  iq | x/m | Recreate | 1",
      "queued  other | x/m | 1",
      "started  iq | x/m | Just sharpen | 1",
      "started  iq | x/m | Recreate | 1",
    ].join("\n");
    const jobs = readJobs(dir, { cases: ["iq", "other"], models: ["x/m"], repeats: 1 }, log);
    expect(jobs.map((j) => `${j.case} ${j.option ?? "-"} ${j.state}`)).toEqual([
      "iq Just sharpen ok",
      "iq Recreate running",
      "other - waiting",
    ]);
  });
});

describe("the dev server's watcher", () => {
  it("skips the cases, fixtures and spec, and watches the manager's own source", () => {
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/cases.json")).toBe(true);
    expect(isModelEvalsDataPath("D:\\repo\\tests\\model-evals\\fixtures\\app\\a.jpg")).toBe(true);
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/manager")).toBe(false);
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/manager/client/CasesTab.tsx")).toBe(
      false,
    );
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals")).toBe(false);
    expect(isModelEvalsDataPath("D:/repo/components/Workspace.tsx")).toBe(false);
  });
});

describe("pasting an image", () => {
  const now = new Date(2026, 11, 9, 10, 32, 5);
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
  const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1];
  const WEBP = [...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBP")];
  const GIF = [...Buffer.from("GIF89a"), 1, 0, 1, 0, 0, 0];
  const item = (type: string, bytes: number[], kind = "file"): PastedItem => ({
    kind,
    type,
    getAsFile: () => new File([new Uint8Array(bytes)], "image.png", { type }),
  });
  const pastedFile = async (items: PastedItem[]) => {
    const found = await imageFromPaste(items, now);
    if (!found || !("file" in found)) throw new Error(`no file: ${JSON.stringify(found)}`);
    return found.file;
  };

  it("reads each image type from the file's first bytes", () => {
    expect(sniffImageType(new Uint8Array(PNG))).toBe("png");
    expect(sniffImageType(new Uint8Array(JPEG))).toBe("jpeg");
    expect(sniffImageType(new Uint8Array(WEBP))).toBe("webp");
    expect(sniffImageType(new Uint8Array(GIF))).toBe("gif");
    expect(sniffImageType(new Uint8Array([1, 2, 3]))).toBe("unknown");
  });

  it("names and types a pasted image by its bytes, not by the type the clipboard claims", async () => {
    const file = await pastedFile([item("image/png", JPEG)]);
    expect(file.name).toBe("pasted-20261209-103205.jpg");
    expect(file.type).toBe("image/jpeg");
    expect(file.size).toBe(JPEG.length);
  });

  it("takes the image from a paste that also holds text", async () => {
    const file = await pastedFile([item("text/html", [], "string"), item("image/png", PNG)]);
    expect(file.name).toBe("pasted-20261209-103205.png");
  });

  it("leaves a paste with no image alone", async () => {
    expect(await imageFromPaste([item("text/plain", [], "string")], now)).toBeNull();
  });

  it("refuses a pasted image whose bytes are not PNG, JPEG or WebP", async () => {
    const gif = await imageFromPaste([item("image/png", GIF)], now);
    expect(gif && "error" in gif && gif.error).toMatch(/GIF/);
    const junk = await imageFromPaste([item("image/png", [1, 2, 3])], now);
    expect(junk && "error" in junk && junk.error).toMatch(/not an image/);
  });
});

describe("the review's pictures for a run", () => {
  const theCase = {
    id: "apply",
    tool: "apply_localized_characters",
    image: "fixtures/page.jpg",
    references: ["fixtures/cast-now.jpg"],
  } as EvalCase;
  const output = (folder: string, references: string[] | null): Output => ({
    folder,
    caseId: "apply",
    score: undefined,
    images: [],
    run: {
      case: "apply",
      tool: "apply_localized_characters",
      model: "m",
      repeat: 1,
      ...(references && {
        inputs: [
          { file: "input-1.jpg", label: "Image to edit", fixture: "fixtures/page.jpg" },
          ...references.map((fixture, i) => ({
            file: `input-${i + 2}.jpg`,
            label: `Reference ${i + 1}`,
            fixture,
          })),
        ],
      }),
    },
  });

  it("shows the copies a run saved, not the case's pictures as they are now", () => {
    const { inputs, recorded } = runInputs(
      "model-evals/1",
      output("apply--m--1", ["fixtures/cast-then.jpg"]),
      theCase,
    );
    expect(recorded).toBe(true);
    expect(inputs.map((i) => [i.label, i.path])).toEqual([
      ["Image to edit", "fixtures/page.jpg"],
      ["Reference 1", "fixtures/cast-then.jpg"],
    ]);
    expect(inputs[1].url).toContain(encodeURIComponent("apply--m--1/input-2.jpg"));
  });

  it("falls back to the case's pictures, with a note, for a run that saved none", () => {
    const old = output("apply--m--1", null);
    const { inputs, recorded } = runInputs("model-evals/1", old, theCase);
    expect(recorded).toBe(false);
    expect(inputs.map((i) => i.path)).toEqual(["fixtures/page.jpg", "fixtures/cast-now.jpg"]);
    expect(inputsNote("model-evals/1", [old], theCase)).toMatch(/saved no copy/);
  });

  it("labels a case's named reference with its name", () => {
    const named = { ...theCase, referenceNames: ["Snow"] };
    expect(caseInputs(named).map((i) => i.label)).toEqual(["Image to edit", "Reference 1: Snow"]);
  });

  it("says when the runs in a group were given different pictures", () => {
    const a = output("apply--m--1", ["fixtures/cast-a.jpg"]);
    const b = output("apply--n--1", ["fixtures/cast-b.jpg"]);
    expect(inputsNote("model-evals/1", [a, a], theCase)).toBeUndefined();
    expect(inputsNote("model-evals/1", [a, b], theCase)).toMatch(/different pictures/);
  });
});

describe("setRecommendedModelIds", () => {
  const registry = fs.readFileSync(
    path.join(__dirname, "../../../../components/tools/tools-registry.ts"),
    "utf8",
  );
  const toolBlock = (source: string, id: string) => {
    const lines = source.split(/\r?\n/);
    const at = lines.findIndex((l) => l === `      id: ${id},`);
    let end = at;
    while (lines[end] !== "    },") end++;
    let start = at;
    while (lines[start] !== "    {") start--;
    return lines.slice(start, end + 1).join("\n");
  };

  it("replaces the list of a tool that has one", () => {
    const out = setRecommendedModelIds(registry, "make_gif", ["b/two", "a/one"]);
    const block = toolBlock(out, '"make_gif"');
    expect(block).toContain('      recommendedModelIds: ["b/two", "a/one"],');
    expect(block.match(/recommendedModelIds/g)).toHaveLength(1);
    expect(out.split(/\r?\n/).length).toBe(registry.split(/\r?\n/).length);
  });

  it("adds a list to a tool whose id is a constant and that has none", () => {
    const out = setRecommendedModelIds(registry, "generate_image", ["x/y"]);
    expect(toolBlock(out, "CREATE_IMAGE_TOOL_ID")).toContain('      recommendedModelIds: ["x/y"],');
    expect(out.split(/\r?\n/).length).toBe(registry.split(/\r?\n/).length + 1);
    // No other tool changed.
    expect(toolBlock(out, '"change_style"')).toBe(toolBlock(registry, '"change_style"'));
  });

  it("puts the list after modelIds when the tool lists them", () => {
    const source = [
      "    {",
      '      id: "t",',
      '      modelIds: ["a", "b"],',
      "      editImage: false,",
      "    },",
    ].join("\r\n");
    expect(setRecommendedModelIds(source, "t", ["b", "a"])).toBe(
      [
        "    {",
        '      id: "t",',
        '      modelIds: ["a", "b"],',
        '      recommendedModelIds: ["b", "a"],',
        "      editImage: false,",
        "    },",
      ].join("\r\n"),
    );
  });

  it("refuses a tool the file does not have", () => {
    expect(() => setRecommendedModelIds(registry, "no_such_tool", ["a"])).toThrow(/no tool/);
  });
});

describe("comparing failed text", () => {
  const score = (failures: string[], wordChanges?: string[]) =>
    ({ folder: "f", passed: false, failures, wordChanges }) as Score;

  it("lists a missing text once, with a changed word inside it as what was read", () => {
    expect(
      textProblems(
        score(
          ["'पोसिका रेमुदी तालो गिबे।' missing", "1 words wrong elsewhere: 'गिबे।' -> 'गिबै।'"],
          ["'गिबे।' -> 'गिबै।'"],
        ),
      ),
    ).toEqual([
      { find: "पोसिका रेमुदी तालो गिबे।", expected: "पोसिका रेमुदी तालो गिबे।", readAs: "गिबै।" },
    ]);
  });

  it("lists unreadable lettering, old text still there, and words changed elsewhere", () => {
    expect(
      textProblems(
        score(
          ["lettering 'Wash' not readable", "'Old line' still there"],
          ["'soap' -> 'soup'", "'' -> 'extra'"],
        ),
      ),
    ).toEqual([
      { find: "Wash", expected: "Wash" },
      { find: "Old line", expected: null },
      { find: "soap", expected: "soap", readAs: "soup" },
      { find: "extra", expected: null, readAs: "extra" },
    ]);
  });

  it("reads a missing text whose failure names the changes inside it", () => {
    expect(
      textProblems(score(["'Wash well' missing: 'well' -> 'wel'"], ["'well' -> 'wel'"])),
    ).toEqual([{ find: "Wash well", expected: "Wash well", readAs: "wel" }]);
  });

  it("lists nothing for a result whose failures are not about text", () => {
    expect(textProblems(score(["no image"]))).toEqual([]);
    expect(textProblems(undefined)).toEqual([]);
  });

  it("reads the model's boxes as fractions, and leaves a text it did not place empty", () => {
    const reply =
      '```json\n[{"index": 1, "box_2d": [100, 200, 150, 800], "drawn": "गिबै"}, {"index": 2, "box_2d": null, "drawn": null}]\n```';
    expect(parseLocations(reply, ["a", "b", "c"])).toEqual([
      { find: "a", drawn: "गिबै", box: [0.2, 0.1, 0.8, 0.15] },
      { find: "b", drawn: null, box: null },
      { find: "c", drawn: null, box: null },
    ]);
    expect(parseLocations("I cannot help", ["a"])).toEqual([{ find: "a", drawn: null, box: null }]);
  });

  it("moves and scales the picture so the box, with its margin, fills the element", () => {
    const crop = cropBackground([0.25, 0.5, 0.75, 0.6], 1000, 1000, 0);
    // The element shows the box only once 0.005 and 0.01 of margin are added on each side.
    const [l, t, r, b] = [0.245, 0.49, 0.755, 0.61];
    const bw = r - l;
    const bh = b - t;
    expect(crop.aspectRatio).toBeCloseTo(bw / bh);
    expect(parseFloat(crop.backgroundSize)).toBeCloseTo(100 / bw);
    // With the background (1/bw) times the element's width, a position of p%
    // puts the picture's left edge at -p% x (1/bw - 1) of the element's width,
    // which must be the box's left edge, l / bw element widths to the left.
    const [px, py] = crop.backgroundPosition.split(" ").map(parseFloat);
    expect((px / 100) * (1 / bw - 1)).toBeCloseTo(l / bw);
    expect((py / 100) * (1 / bh - 1)).toBeCloseTo(t / bh);
  });
});

describe("a result's notes", () => {
  const textCase = {
    id: "t",
    tool: "change_text",
    params: {},
    textEdits: [["old line", "new line"]],
    maxWordErrors: 0,
    judge: "rubric",
  } as unknown as EvalCase;

  it("marks each check passed or failed by the scorer's messages", () => {
    const s = {
      folder: "f",
      failures: ["'new line' missing: 'line' -> 'lime'"],
    } as Score;
    expect(objectiveChecks(textCase, s)).toEqual([
      { label: "A picture came back", passed: true },
      { label: 'The new text "new line" came out wrong', passed: false, detail: "line → lime" },
      { label: "At most 0 other word(s) changed", passed: true },
    ]);
  });

  it("matches a failure that names its check by the name and text, not the message", () => {
    const s = {
      folder: "f",
      failures: [
        { check: "newText", message: "worded differently", text: "new line" },
        { check: "textRead", message: "the reader gave up" },
      ],
    } as Score;
    expect(objectiveChecks(textCase, s)).toEqual([
      { label: "A picture came back", passed: true },
      { label: "worded differently", passed: false },
      { label: "At most 0 other word(s) changed", passed: null },
      { label: "the reader gave up", passed: false },
    ]);
    expect(
      textProblems({
        folder: "f",
        failures: [
          { check: "newText", message: "x", text: "new line" },
          { check: "oldText", message: "y", text: "old line" },
        ],
      } as Score),
    ).toEqual([
      { find: "new line", expected: "new line" },
      { find: "old line", expected: null },
    ]);
  });

  it("checks nothing else when no picture came back", () => {
    const s = { folder: "f", failures: ["no result: timed out"] } as Score;
    expect(objectiveChecks(textCase, s)).toEqual([
      { label: "No picture came back", passed: false, detail: "timed out" },
    ]);
  });

  it("leaves the judge's threshold unchecked until there is a judge's score", () => {
    const iq = {
      ...textCase,
      tool: "improve_quality",
      textEdits: undefined,
    } as unknown as EvalCase;
    const lines = objectiveChecks(iq, { folder: "f", failures: [] } as Score);
    expect(lines.find((l) => l.label === JUDGE_CHECK)?.passed).toBeNull();
    const failed = objectiveChecks(iq, {
      folder: "f",
      failures: ["judge 6 < 8"],
      judge: 6,
    } as Score);
    expect(failed.find((l) => l.label === JUDGE_CHECK)).toBeUndefined();
    expect(failed).toContainEqual({ label: "The judge scored it 6, under 8", passed: false });
  });

  it("says what each failure means in words", () => {
    expect(describeFailure("lettering 'Ɓàlɔ ŋgɛ sùmbɔ' not readable")).toEqual({
      label: `The lettering "Ɓàlɔ ŋgɛ sùmbɔ" can't be read`,
    });
    expect(describeFailure("'new' missing")).toEqual({ label: 'The new text "new" is not there' });
    expect(describeFailure("'old' still there")).toEqual({
      label: 'The old text "old" is still there',
    });
    expect(describeFailure("2 words wrong elsewhere: 'soap' -> 'soup'; '' -> 'extra'")).toEqual({
      label: "2 words changed outside the edit",
      detail: "soap → soup, (nothing) → extra",
    });
    expect(describeFailure("long edge 900 < 1024")).toEqual({
      label: "Its long edge is 900px, short of 1024px",
    });
    expect(describeFailure("something new")).toEqual({ label: "something new" });
  });

  it("gives the judge's lists, or a paragraph a sentence at a time, but not the developer's note", () => {
    expect(
      judgeLines({ folder: "f", judgeCons: ["Too dark."], judgePros: ["Right font."] } as Score),
    ).toEqual({ cons: ["Too dark."], pros: ["Right font."], notes: [] });
    expect(
      judgeLines({ folder: "f", judgeProblems: "The font matches. The 'e' is wrong." } as Score),
    ).toEqual({ cons: [], pros: [], notes: ["The font matches.", "The 'e' is wrong."] });
    expect(
      judgeLines({ folder: "f", judgeProblems: "my note", judgeBy: "human" } as Score).notes,
    ).toEqual([]);
  });
});

describe("the Cases tab's list", () => {
  const results = (caseId: string, reviewed: number, outputs: number, runIds = ["r1"]) =>
    ({ caseId, reviewed, outputs, runIds, newest: "", snapshot: null }) as CaseReviewSummary;
  const all = { runFilter: null, onlyUnreviewed: false };

  it("lists every case, with or without results, when nothing narrows it", () => {
    expect(caseListed(undefined, all)).toBe(true);
    expect(caseListed(results("a", 2, 2), all)).toBe(true);
  });

  it("lists only cases with results in the chosen run", () => {
    expect(caseListed(undefined, { ...all, runFilter: "r1" })).toBe(false);
    expect(caseListed(results("a", 0, 2), { ...all, runFilter: "r1" })).toBe(true);
  });

  it("lists only cases with results still to review when asked", () => {
    const only = { ...all, onlyUnreviewed: true };
    expect(caseListed(undefined, only)).toBe(false);
    expect(caseListed(results("a", 2, 2), only)).toBe(false);
    expect(caseListed(results("a", 1, 2), only)).toBe(true);
  });

  it("opens on the first case with results to review, else the first case", () => {
    const cases = [{ id: "a" }, { id: "b" }, { id: "c" }] as EvalCase[];
    const map = (...list: CaseReviewSummary[]) => new Map(list.map((r) => [r.caseId, r]));
    expect(firstCaseToOpen(cases, map(results("a", 2, 2), results("c", 0, 2)))).toBe(2);
    expect(firstCaseToOpen(cases, map(results("a", 2, 2)))).toBe(0);
  });
});

describe("a result card's cost and time", () => {
  it("shows what the run recorded, and a question mark for what it did not", () => {
    expect(costAndTime({ costUsd: 0.0562, seconds: 30.4 } as RunJson)).toBe("$0.056 · 30 s");
    expect(costAndTime({ costUsd: null, seconds: null } as unknown as RunJson)).toBe("$? · ? s");
    expect(costAndTime({} as RunJson)).toBe("$? · ? s");
    expect(costAndTime(null)).toBe("$? · ? s");
  });
});

describe("runModelName", () => {
  it("names the model of an ordinary run", () => {
    expect(runModelName({ model: "openai/gpt-image-2.5-sunburst" })).toBe("GPT Image 2.5 Sunburst");
  });

  it("names the recorded model before an experiment's label", () => {
    expect(
      runModelName({
        model: "step-1-sharpen-only",
        modelRecorded: ["openai/gpt-image-2.5-sunburst", "openai/gpt-image-2.5-sunburst"],
      }),
    ).toBe("GPT Image 2.5 Sunburst · step-1-sharpen-only");
  });

  it("shows the label alone when no model was recorded", () => {
    expect(runModelName({ model: "step-1-sharpen-only", modelRecorded: [] })).toBe(
      "step-1-sharpen-only",
    );
  });
});

describe("running each How Much to Do option", () => {
  const options = improveQualityOptions();

  it("takes Improve Quality's options from the tool, in the menu's order", () => {
    const param = TOOLS.find((t) => t.id === "improve_quality")!.parameters.find(
      (p) => p.name === "changeAmount",
    )!;
    expect(options).toEqual(param.options);
    expect(options.length).toBeGreaterThan(1);
  });

  it("runs an Improve Quality case once per option when its params do not set one", () => {
    const runs = runsOfCase(
      { tool: "improve_quality", params: { targetResolution: "4K" } },
      options,
    );
    expect(runs.map((r) => r.option)).toEqual(options);
    expect(runs.map((r) => r.params)).toEqual(
      options.map((o) => ({ targetResolution: "4K", changeAmount: o })),
    );
  });

  it("runs a case once when its params set the option, or when it is another tool's", () => {
    expect(
      runsOfCase({ tool: "improve_quality", params: { changeAmount: "Recreate" } }, options),
    ).toEqual([{ params: { changeAmount: "Recreate" }, option: null }]);
    expect(runsOfCase({ tool: "custom", params: { prompt: "x" } }, options)).toEqual([
      { params: { prompt: "x" }, option: null },
    ]);
  });

  it("runs a line drawing once per option whose prompt for a line drawing differs", () => {
    const iq = { tool: "improve_quality", params: {} };
    expect(
      runsOfCase(iq, optionsToRun("drawing", new Set(["drawing"]))).map((r) => r.option),
    ).toEqual(["Just sharpen", "Sharpen and clean up"]);
    expect(runsOfCase(iq, optionsToRun("photo", new Set(["drawing"]))).length).toBe(options.length);
    expect(
      optionsWithDistinctPrompts(["a", "b", "c", "d"], (o) => (o === "a" ? "x" : "y")),
    ).toEqual(["a", "b"]);
  });
});

describe("the groups of an Improve Quality case's results", () => {
  const sections = resultSectionsOf("improve_quality")!;
  const headingOf = (prompt: string | null | undefined) =>
    sectionOfPrompt(sections, prompt).heading;

  // promptUsed values from real run.json files: one the app sent, one a script
  // sent without the closing sentences, and a line-drawing prompt from an
  // experiment that the tool no longer sends.
  const appSharpenPrompt =
    "Reproduce this exact image at a higher resolution. Do not change the composition, subjects, colors, style, framing, or any content. Add only the fine detail, sharpness, and clean edges that a genuinely higher-resolution version of this same image would have.\n\nThe output should be approximately 2116 x 3092 pixels (same shape as the input).\n\nChange only what is asked for above. Everything else must stay exactly as it is in the original, including the composition, the subjects, the colors, the style, and the framing. Do not add any text, lettering, captions, labels, signs, speech bubbles, or watermarks unless this request explicitly asks for text.\n\nUse a portrait composition with a 2:3 aspect ratio.";
  const scriptCleanUpPrompt =
    "This picture may be a damaged copy: a scan or photo of a printed page, or a small, blurry or compressed file. Remove what the copying added and the original picture did not have: paper yellowing or tint, grain, stains, specks, halftone dots, blur, compression blocks, and ragged or broken edges on lines. Keep everything the original had: every line, shape, color, texture and shading in the same place, the same subjects, poses and faces, and the same composition and framing. Do not redraw, reinterpret or add anything.";
  const oldDrawingPrompt =
    "This is a damaged scan of a line drawing: its lines are jagged, broken and blotchy, and the paper is stained.\n\nThe output should be approximately 1872 x 1080 pixels (same shape as the input).";

  it("lists a group per option in the menu's order, then the line drawing, earlier and unrecorded prompts", () => {
    expect(sections.map((s) => s.heading)).toEqual([
      ...improveQualityOptions(),
      LINE_DRAWING_HEADING,
      EARLIER_PROMPT_HEADING,
      NO_PROMPT_HEADING,
    ]);
  });

  it("places a run by its prompt's first paragraph, with or without the sentences after it", () => {
    expect(headingOf(appSharpenPrompt)).toBe("Just sharpen");
    expect(headingOf(scriptCleanUpPrompt)).toBe("Sharpen and clean up");
    expect(headingOf(oldDrawingPrompt)).toBe(EARLIER_PROMPT_HEADING);
    expect(headingOf(null)).toBe(NO_PROMPT_HEADING);
    expect(headingOf("  ")).toBe(NO_PROMPT_HEADING);
  });

  it("places every option's prompt and the line-drawing prompt as the tool builds them today", () => {
    const tool = TOOLS.find((t) => t.id === "improve_quality")!;
    for (const option of improveQualityOptions())
      expect(
        headingOf(
          tool.promptTemplate({
            changeAmount: option,
            resolvedImageKind: "other",
            resolvedTargetPixels: "2000 x 3000",
          }),
        ),
      ).toBe(option);
    // A line drawing sends its own paragraph whatever the option.
    expect(
      headingOf(tool.promptTemplate({ changeAmount: "Recreate", resolvedImageKind: "line-art" })),
    ).toBe(LINE_DRAWING_HEADING);
  });

  it("splits a prompt at its first blank line and evens out its spaces", () => {
    expect(firstParagraph("  One  two\nthree.\r\n  \r\nFour.")).toBe("One two three.");
  });

  it("groups runs in the groups' order, leaves out empty groups, and keeps one group for other tools", () => {
    const runs = [
      { id: 1, prompt: scriptCleanUpPrompt },
      { id: 2, prompt: appSharpenPrompt },
      { id: 3, prompt: undefined },
      { id: 4, prompt: appSharpenPrompt },
    ];
    const groups = groupIntoSections("improve_quality", runs, (r) => r.prompt);
    expect(groups.map((g) => [g.section!.heading, g.items.map((r) => r.id)])).toEqual([
      ["Just sharpen", [2, 4]],
      ["Sharpen and clean up", [1]],
      [NO_PROMPT_HEADING, [3]],
    ]);
    expect(groupIntoSections("custom", runs, (r) => r.prompt)).toEqual([
      { section: null, items: runs },
    ]);
  });
});

describe("the summary of what a case's runs were given", () => {
  const setting = (key: string, value: string): RunSetting => ({ key, label: key, value });

  it("gives a setting's value when every run had it, and says it varies otherwise", () => {
    const summary = summarizeRuns([
      { settings: [setting("size", "4K"), setting("amount", "Just sharpen")], prompt: "P" },
      { settings: [setting("size", "4K"), setting("amount", "Recreate")], prompt: "P" },
    ]);
    expect(summary.settings.map((s) => [s.key, s.value])).toEqual([
      ["size", "4K"],
      ["amount", VARIES],
    ]);
    expect(summary.prompt).toBe("P");
  });

  it("counts a run without a setting as a different value, and says when the prompt varies", () => {
    const summary = summarizeRuns([
      { settings: [setting("reasoning", "high")], prompt: "P" },
      { settings: [], prompt: "Q" },
      { settings: [], prompt: null },
    ]);
    expect(summary.settings.map((s) => s.value)).toEqual([VARIES]);
    expect(summary.prompt).toBe(VARIES);
    expect(summarizeRuns([{ settings: [], prompt: undefined }]).prompt).toBeNull();
  });

  it("names on a card only the settings that differ in its group, less the ones left out", () => {
    const a = [setting("amount", "Just sharpen"), setting("reasoning", "high")];
    const b = [setting("amount", "Recreate")];
    expect(differingSettings(a, [a, b], ["amount"])).toEqual([setting("reasoning", "high")]);
    expect(differingSettings(b, [a, b], ["amount"])).toEqual([setting("reasoning", NOT_SET)]);
    expect(differingSettings(a, [a, a])).toEqual([]);
  });

  it("takes a run's settings from run.json, else the case, with its group's option when unrecorded", () => {
    const c = {
      id: "improve-quality-x",
      tool: "improve_quality",
      params: { targetResolution: "4K" },
    };
    const section = resultSectionsOf("improve_quality")![0];
    const fromCase = runSettings(
      { case: c.id, tool: c.tool, model: "m", repeat: 1, quality: "high" },
      c,
      section,
    );
    expect(fromCase.map((s) => `${s.label}: ${s.value}`)).toEqual([
      "Size: 4K",
      `How Much to Do: ${section.option}`,
      "Quality: high",
    ]);
    const recorded = runSettings(
      { case: c.id, tool: c.tool, model: "m", repeat: 1, params: { changeAmount: "Recreate" } },
      c,
      section,
    );
    expect(recorded.map((s) => `${s.label}: ${s.value}`)).toEqual(["How Much to Do: Recreate"]);
  });
});

describe("saving the cases as they are edited", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  interface PendingSave {
    value: string;
    base: string;
    resolve: (version: string) => void;
    reject: (error: unknown) => void;
  }

  const setup = (canSave: (v: string) => boolean = () => true) => {
    const saves: PendingSave[] = [];
    const states: AutosaveState["kind"][] = [];
    const saver = createAutosaver<string>({
      saved: "a",
      version: "v0",
      save: (value, base) =>
        new Promise<string>((resolve, reject) => saves.push({ value, base, resolve, reject })),
      canSave,
      onState: (s) => states.push(s.kind),
      delayMs: 500,
    });
    return { saves, states, saver };
  };

  it("saves once the typing pauses, with only the last edit", async () => {
    const { saves, saver } = setup();
    saver.edit("ab");
    await vi.advanceTimersByTimeAsync(300);
    saver.edit("abc");
    await vi.advanceTimersByTimeAsync(499);
    expect(saves).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(saves.map((s) => [s.value, s.base])).toEqual([["abc", "v0"]]);
  });

  it("saves one edit at a time, each against the version the last save returned", async () => {
    const { saves, saver, states } = setup();
    saver.edit("ab");
    await vi.advanceTimersByTimeAsync(500);
    saver.edit("abc");
    await vi.advanceTimersByTimeAsync(500);
    // The second waits for the first.
    expect(saves.length).toBe(1);
    saves[0].resolve("v1");
    await vi.advanceTimersByTimeAsync(0);
    expect(saves.map((s) => [s.value, s.base])).toEqual([
      ["ab", "v0"],
      ["abc", "v1"],
    ]);
    saves[1].resolve("v2");
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("saved");
  });

  it("does not write edits with errors, and saves once they are fixed", async () => {
    const { saves, saver, states } = setup((v) => !v.includes("!"));
    saver.edit("a!");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toEqual([]);
    expect(states.at(-1)).toBe("blocked");
    expect(await saver.flush()).toBe(false);
    saver.edit("ab");
    await vi.advanceTimersByTimeAsync(500);
    expect(saves.map((s) => s.value)).toEqual(["ab"]);
  });

  it("reports a refused save, and tries again with the next edit", async () => {
    const { saves, saver, states } = setup();
    saver.edit("ab");
    await vi.advanceTimersByTimeAsync(500);
    saves[0].reject(new Error("The file does not exist."));
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("failed");
    saver.edit("abc");
    await vi.advanceTimersByTimeAsync(500);
    expect(saves.map((s) => [s.value, s.base])).toEqual([
      ["ab", "v0"],
      ["abc", "v0"],
    ]);
  });

  it("saves a waiting edit at once when flushed, as before a run", async () => {
    const { saves, saver } = setup();
    saver.edit("ab");
    const flushed = saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves.map((s) => s.value)).toEqual(["ab"]);
    saves[0].resolve("v1");
    expect(await flushed).toBe(true);
  });

  it("saves nothing for an edit that puts back what the file holds", async () => {
    const { saves, saver, states } = setup();
    saver.edit("ab");
    saver.edit("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toEqual([]);
    expect(states.at(-1)).toBe("saved");
  });
});

describe("closing the manager with edits not yet on disk", () => {
  it("asks first while an edit waits, saves, or could not be saved", () => {
    const kinds: AutosaveState[] = [
      { kind: "saved" },
      { kind: "waiting" },
      { kind: "saving" },
      { kind: "blocked" },
      { kind: "failed", error: new Error("refused") },
    ];
    expect(kinds.map(closingCouldLoseEdits)).toEqual([false, true, true, true, true]);
  });
});

describe("the scorer's own result for the Models by tool report", () => {
  const recorded = { checksPassed: true, judgeThreshold: 8, judgeAsked: true, scorerJudge: 9 };

  it("keeps the judge's score, and judges the threshold by the rating there is now", () => {
    expect(scorerOwnResult({ ...recorded, judge: 3, judgeBy: "human" })).toEqual({
      scorerPassed: true,
      judge: 9,
      awaitingScore: false,
    });
    // A rating below the threshold fails the run, with no verdict set.
    expect(scorerOwnResult(recorded, 5).scorerPassed).toBe(false);
    // A rating above it passes a run the judge had failed.
    expect(scorerOwnResult({ ...recorded, scorerJudge: 5 }, 9).scorerPassed).toBe(true);
    expect(scorerOwnResult({ ...recorded, checksPassed: false }, 10).scorerPassed).toBe(false);
  });

  it("reads the judge's score from a score that holds only the scorer's findings", () => {
    const own = { checksPassed: true, judgeThreshold: 8, judgeAsked: true, judge: 6 };
    expect(scorerOwnResult(own)).toEqual({ scorerPassed: false, judge: 6, awaitingScore: false });
    expect(scorerOwnResult(own, 9)).toEqual({ scorerPassed: true, judge: 6, awaitingScore: false });
    expect(scorerOwnResult({ ...own, judge: undefined }).awaitingScore).toBe(true);
  });

  it("waits for a judge only when the case asks for one and nobody has scored the run", () => {
    expect(scorerOwnResult({ ...recorded, scorerJudge: null }).awaitingScore).toBe(true);
    expect(scorerOwnResult({ ...recorded, scorerJudge: null }, 7).awaitingScore).toBe(false);
    expect(
      scorerOwnResult({
        checksPassed: true,
        judgeThreshold: null,
        judgeAsked: false,
        scorerJudge: null,
      }).awaitingScore,
    ).toBe(false);
  });

  it("in scores from before that, leaves out a rating and a verdict that were the developer's", () => {
    expect(
      scorerOwnResult({ passed: false, judge: 3, judgeBy: "human", verdictBy: "human" }),
    ).toEqual({ scorerPassed: null, judge: null, awaitingScore: false });
    expect(scorerOwnResult({ passed: true, judge: 8, judgeBy: "agent" })).toEqual({
      scorerPassed: true,
      judge: 8,
      awaitingScore: false,
    });
  });

  it("says a run awaits a score when the scorer has not scored it, or its judge has not answered", () => {
    expect(scorerOwnResult(undefined)).toEqual({
      scorerPassed: null,
      judge: null,
      awaitingScore: true,
    });
    const asked = { passed: true, judgeRequest: { prompt: "p", images: [] } };
    expect(scorerOwnResult(asked).awaitingScore).toBe(true);
    expect(scorerOwnResult(asked, 8).awaitingScore).toBe(false);
    expect(scorerOwnResult({ ...asked, judge: 9, judgeBy: "agent" }).awaitingScore).toBe(false);
  });
});

describe("text checks when the scorer read no text", () => {
  it("shows the lettering and text checks as not checked", () => {
    const c = {
      id: "t",
      tool: "change_text",
      params: {},
      expectText: ["Quaker"],
      textEdits: [["old line", "new line"]],
    } as unknown as EvalCase;
    const s = { folder: "f", failures: ["could not read the result's text"] } as Score;
    expect(objectiveChecks(c, s)).toEqual([
      { label: "A picture came back", passed: true },
      { label: 'The lettering "Quaker" is readable', passed: null },
      { label: 'The text has "new line" and no longer "old line"', passed: null },
      { label: "At most 0 other word(s) changed", passed: null },
      { label: "The text reader could not read the picture", passed: false },
    ]);
  });
});

describe("whether a case's runs were given the same pictures", () => {
  const given = (...fixtures: string[]) =>
    ({
      run: { inputs: fixtures.map((fixture) => ({ file: fixture, label: fixture, fixture })) },
    }) as Pick<Output, "run">;
  it("says they vary when two runs recorded different pictures, or one recorded none", () => {
    expect(inputsVary([given("a.png"), given("a.png")])).toBe(false);
    expect(inputsVary([given("a.png"), { run: {} } as never])).toBe(true);
    expect(inputsVary([given("a.png"), given("b.png")])).toBe(true);
    expect(inputsVary([given("a.png", "ref.png"), given("a.png")])).toBe(true);
    expect(inputsVary([])).toBe(false);
  });
});
