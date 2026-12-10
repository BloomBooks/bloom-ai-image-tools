import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectL10nCalls } from "../collectL10nCalls";
import { STATIC_IMAGE_EDITOR_STRINGS } from "../staticStrings";
import { ALL_IMAGE_EDITOR_STRINGS } from "../allStrings";
import { TOOLS } from "../../components/tools/tools-registry";
import { toolOptionDescription, toolOptionDescriptionId } from "../../components/tools/toolStrings";
import { NOT_TRANSLATED } from "../untranslated";
import type { ToolParameter } from "../../types";

const repoRoot = join(__dirname, "..", "..");

const sourceFiles = (dir: string): string[] => {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "__tests__" ||
      entry === "collectL10nCalls.ts" ||
      entry.startsWith(".")
    ) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) found.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry)) found.push(full);
  }
  return found;
};

const callSiteStrings = (): Map<string, string> => {
  const strings = new Map<string, string>();
  for (const dir of ["components", "lib"]) {
    for (const file of sourceFiles(join(repoRoot, dir))) {
      for (const [id, english] of collectL10nCalls(readFileSync(file, "utf8"))) {
        strings.set(id, english);
      }
    }
  }
  return strings;
};

describe("the editor's string table", () => {
  it("holds every string the l10n() calls ask for", () => {
    const missing: string[] = [];
    const different: string[] = [];
    for (const [id, english] of callSiteStrings()) {
      if (!(id in STATIC_IMAGE_EDITOR_STRINGS)) {
        missing.push(id);
      } else if (STATIC_IMAGE_EDITOR_STRINGS[id] !== english) {
        different.push(id);
      }
    }
    // Run `node dev/generateStaticStrings.mjs` to bring lib/staticStrings.ts back in step.
    expect({ missing, different }).toEqual({ missing: [], different: [] });
  });

  it("has no entry no call site asks for", () => {
    const asked = callSiteStrings();
    expect(Object.keys(STATIC_IMAGE_EDITOR_STRINGS).filter((id) => !asked.has(id))).toEqual([]);
  });

  it("includes each tool's own text, except what Bloom decided not to translate", () => {
    for (const tool of TOOLS) {
      const titleId = `AiImageEditor.Tool.${tool.id}.Title`;
      if (!NOT_TRANSLATED.has(titleId)) {
        expect(ALL_IMAGE_EDITOR_STRINGS[titleId]).toBe(tool.title);
      }
      const descriptionId = `AiImageEditor.Tool.${tool.id}.Description`;
      if (tool.description?.trim() && !NOT_TRANSLATED.has(descriptionId)) {
        expect(ALL_IMAGE_EDITOR_STRINGS[descriptionId]).toBe(tool.description);
      }
    }
  });

  it("includes each select option's tooltip, and looks it up under the same ID", () => {
    const improveQuality = TOOLS.find((tool) => tool.id === "improve_quality")!;
    const changeAmount = improveQuality.parameters.find((param) => param.name === "changeAmount")!;
    const fakeL10n = (id: string, english: string) => `[${id}] ${english}`;

    const id = toolOptionDescriptionId(improveQuality, changeAmount, "Recreate");
    const english = changeAmount.optionDetails?.Recreate?.description;
    expect(english).toBeTruthy();
    expect(ALL_IMAGE_EDITOR_STRINGS[id]).toBe(english);
    expect(toolOptionDescription(fakeL10n, improveQuality, changeAmount, "Recreate")).toBe(
      `[${id}] ${english}`,
    );
    // An option with no description gets no tooltip and no table entry.
    const plainSelect: ToolParameter = {
      name: "plain",
      label: "Plain",
      type: "select",
      options: ["One"],
    };
    expect(toolOptionDescription(fakeL10n, improveQuality, plainSelect, "One")).toBeUndefined();
    expect(
      toolOptionDescriptionId(improveQuality, plainSelect, "One") in ALL_IMAGE_EDITOR_STRINGS,
    ).toBe(false);
  });

  it("leaves the strings Bloom decided not to translate out of the table", () => {
    const asked = [...NOT_TRANSLATED].filter((id) => id in ALL_IMAGE_EDITOR_STRINGS);
    expect(asked).toEqual([]);
  });

  it("gives one string one ID", () => {
    // Two IDs carrying the same English would be sent to a translator twice and could
    // then drift apart. Share an ID instead: see SHARED_IDS in components/tools/toolStrings.ts.
    const idsByEnglish = new Map<string, string[]>();
    for (const [id, english] of Object.entries(ALL_IMAGE_EDITOR_STRINGS)) {
      const key = english.trim().toLowerCase();
      idsByEnglish.set(key, [...(idsByEnglish.get(key) ?? []), id]);
    }
    const duplicated = [...idsByEnglish.entries()].filter(([, ids]) => ids.length > 1);
    expect(duplicated).toEqual([]);
  });

  it("asks for nothing empty, and nothing that is only digits or symbols", () => {
    const notWorthTranslating = Object.entries(ALL_IMAGE_EDITOR_STRINGS).filter(
      ([, english]) => !english.trim() || !/\p{Letter}/u.test(english),
    );
    expect(notWorthTranslating).toEqual([]);
  });

  it("keeps a tool's step number out of its translated title", () => {
    const numbered = TOOLS.filter((tool) => /^\s*\d/.test(tool.title)).map((tool) => tool.id);
    expect(numbered).toEqual([]);
  });

  it("reuses Bloom's existing IDs for the strings Bloom already has", () => {
    expect(STATIC_IMAGE_EDITOR_STRINGS["Common.Close"]).toBe("Close");
    expect(STATIC_IMAGE_EDITOR_STRINGS["Common.Cancel"]).toBe("Cancel");
    expect(STATIC_IMAGE_EDITOR_STRINGS["EditTab.PasteButton"]).toBe("Paste");
  });
});
