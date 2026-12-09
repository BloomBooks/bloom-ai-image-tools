import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  caseTitle,
  caseToolLine,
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
  inputsNote,
  runInputs,
  scorerChecks,
  whatWasSent,
  type Output,
} from "../client/reviewInputs";
import {
  estimateCost,
  mergeRating,
  parseRating,
  parseRunFolderName,
  runFolderName,
} from "../shared/runModel";
import {
  fixturePathFor,
  hashOf,
  planFixtureWrite,
  readCasesFile,
  saveCasesFile,
  saveRating,
} from "../server/files";
import { isModelEvalsDataPath } from "../server/plugin";
import { readCaseHistory, readJobs, readReviewSummary } from "../server/runs";
import { loupeView } from "../client/Magnifier";
import { imageFromPaste, sniffImageType, type PastedItem } from "../shared/pastedImage";

const repoCasesFile = path.resolve(__dirname, "..", "..", "cases.json");

const base = (overrides: Partial<EvalCase> = {}): EvalCase => ({
  id: "edit-one",
  category: "edit",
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

describe("caseToolLine", () => {
  it("leaves out a tool title that repeats the category heading", () => {
    expect(caseToolLine({ category: "improve-quality" }, "Improve Quality")).toBeUndefined();
  });
  it("keeps a tool title that differs from the category heading", () => {
    expect(caseToolLine({ category: "edit" }, "Custom Edit")).toBe("Custom Edit");
    expect(caseToolLine({ category: "unknown" }, "Custom Edit")).toBe("Custom Edit");
  });
});

describe("caseTitle", () => {
  it("drops the category prefix and turns hyphens into spaces", () => {
    expect(caseTitle({ id: "edit-text-replace", category: "edit" })).toBe("Text replace");
    expect(caseTitle({ id: "improve-quality-wide-banner", category: "improve-quality" })).toBe(
      "Wide banner",
    );
  });
  it("keeps an id that does not start with its category", () => {
    expect(caseTitle({ id: "change-text-tool", category: "edit" })).toBe("Change text tool");
  });
  it("keeps an id that is only the category, and names an empty id", () => {
    expect(caseTitle({ id: "edit", category: "edit" })).toBe("Edit");
    expect(caseTitle({ id: "", category: "edit" })).toBe("(no id)");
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

  it("requires an image for edit and Improve Quality cases and for the checks that compare with it", () => {
    expect(errorsOf([base({ image: undefined, editRegion: [0, 0, 10, 10] })])).toEqual([
      "edit-one:editRegion",
      "edit-one:image",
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
          expectText: [""],
        }),
      ]),
    ).toEqual([
      "edit-one:textEdits",
      "edit-one:maxWordErrors",
      "edit-one:editRegion",
      "edit-one:expectedPieces",
      "edit-one:expectText",
    ]);
  });

  it("checks the case against its tool's images when the tools are known", () => {
    const tools: ToolShape[] = [
      { id: "custom", referenceImages: "0+", parameters: [{ name: "prompt" }] },
      { id: "make", editImage: false, referenceImages: "1+", parameters: [] },
    ];
    expect(errorsOf([base({ tool: "nope" })], undefined, tools)).toEqual(["edit-one:tool"]);
    expect(
      errorsOf(
        [base({ id: "x", category: "localize", tool: "make", params: {} })],
        undefined,
        tools,
      ),
    ).toEqual(["x:image", "x:references"]);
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
    expect(Object.keys(JSON.parse(text)[0]).indexOf("someoneAdded")).toBe(6);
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
      repeat: 2,
    });
    expect(parseRunFolderName("report.html")).toBeNull();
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
        category: "improve-quality",
        tool: "improve_quality",
        groundTruth: "fixtures/b.png",
        expectedLongEdge: 1920,
      }),
    );
    expect(checks).toHaveLength(3);
    expect(checks[2]).toBe("The judge scores it 8 or more");
  });
});

describe("the Review tab's magnifier", () => {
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
});

describe("the dev server's watcher", () => {
  it("skips the cases, fixtures and spec, and watches the manager's own source", () => {
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/cases.json")).toBe(true);
    expect(isModelEvalsDataPath("D:\\repo\\tests\\model-evals\\fixtures\\app\\a.jpg")).toBe(true);
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/manager")).toBe(false);
    expect(isModelEvalsDataPath("D:/repo/tests/model-evals/manager/client/ReviewTab.tsx")).toBe(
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

describe("the Review tab's pictures for a run", () => {
  const theCase = {
    id: "apply",
    category: "localize",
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
