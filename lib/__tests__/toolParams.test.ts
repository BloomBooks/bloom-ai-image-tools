import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "../../types";
import { fillArtStyleParams } from "../../components/tools/toolParams";

const tool = {
  id: "t",
  parameters: [
    { name: "prompt", label: "", type: "textarea" },
    { name: "styleWithDefault", label: "", type: "art-style", defaultValue: "watercolor" },
    { name: "styleWithout", label: "", type: "art-style" },
  ],
} as unknown as ToolDefinition;

describe("fillArtStyleParams", () => {
  it("fills an unset art style from its default, then from the style picked in the app", () => {
    expect(fillArtStyleParams(tool, { prompt: "p" }, "picked")).toEqual({
      prompt: "p",
      styleWithDefault: "watercolor",
      styleWithout: "picked",
    });
  });

  it("keeps a value that is set, even an empty one, and leaves other parameters alone", () => {
    expect(
      fillArtStyleParams(tool, { prompt: "", styleWithDefault: "", styleWithout: "ink" }, "picked"),
    ).toEqual({ prompt: "", styleWithDefault: "", styleWithout: "ink" });
  });

  it("falls back to an empty style when nothing names one", () => {
    expect(fillArtStyleParams(tool, {}, null).styleWithout).toBe("");
  });
});
