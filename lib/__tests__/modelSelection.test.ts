import { describe, expect, it } from "vitest";
import { ALL_TOOLS, TOOLS } from "../../components/tools/tools-registry";
import {
  buildMeasuredStatKey,
  DEFAULT_MODEL,
  getMaxInputImagesForModel,
  getMeasuredStats,
  getModelInfoById,
  getOpenRouterEndpointForModel,
  getQualityLevelsForModel,
  getReasoningLevelsForModel,
  getRecommendedModelIds,
  getSizeOptionsForModel,
  getToolModelOptions,
  getTokenPricingForModel,
  MODEL_CATALOG,
  resolveToolModelId,
  resolveToolQuality,
  resolveToolReasoningLevel,
  snapPixelsForModel,
  normalizeModelByTool,
} from "../modelsCatalog";
import type { ModelInfo, ToolDefinition } from "../../types";
import { LOCAL_DUMMY_MODEL_ID } from "../localModels";

const NANO_BANANA_3 = "google/gemini-nano-banana-3";
const SUNBURST = "openai/gpt-image-2.5-sunburst";

const getTool = (id: string): ToolDefinition => {
  // ALL_TOOLS, not TOOLS: a test may name a tool that is switched off (see
  // `disabled` on ToolDefinition), and its definition is still worth covering.
  const tool = ALL_TOOLS.find((t) => t.id === id);
  if (!tool) throw new Error(`missing tool ${id}`);
  return tool;
};

describe("reading saved model choices back", () => {
  it("moves a saved choice of a replaced model to the model that replaced it", () => {
    expect(
      normalizeModelByTool({
        generate_image: "google/gemini-nano-banana-2.1",
        custom: "google/gemini-3-pro-image",
        improve_quality: SUNBURST,
      }),
    ).toEqual({ generate_image: NANO_BANANA_3, custom: NANO_BANANA_3, improve_quality: SUNBURST });
  });

  it("drops a choice of a model the catalog no longer has, and malformed entries", () => {
    expect(
      normalizeModelByTool({ generate_image: "vendor/gone", "": SUNBURST, custom: 3 }),
    ).toEqual({});
    expect(normalizeModelByTool(null)).toEqual({});
  });
});

describe("per-tool model resolution", () => {
  it("defaults a tool with no modelIds to the full catalog with the catalog default recommended", () => {
    const tool = getTool("generate_image");
    const optionIds = getToolModelOptions(tool, null).map((m) => m.id);

    expect(optionIds).toContain(NANO_BANANA_3);
    expect(optionIds).toContain(SUNBURST);
    expect(getRecommendedModelIds(tool, null)).toEqual([DEFAULT_MODEL?.id]);
    expect(resolveToolModelId(tool, {}, null)).toBe(DEFAULT_MODEL?.id);
    // Default (recommended) model is ordered first.
    expect(optionIds[0]).toBe(DEFAULT_MODEL?.id);
  });

  it("recommends GPT Image 2.5 Sunburst for the break-comic tool", () => {
    const tool = getTool("break_comic_into_images");
    const optionIds = getToolModelOptions(tool, null).map((m) => m.id);

    expect(getRecommendedModelIds(tool, null)).toEqual([SUNBURST]);
    expect(resolveToolModelId(tool, {}, null)).toBe(SUNBURST);
    // Default (recommended) model is listed first.
    expect(optionIds[0]).toBe(SUNBURST);
  });

  it("honors a valid persisted choice but falls back when it is no longer an option", () => {
    const tool = getTool("generate_image");
    expect(resolveToolModelId(tool, { generate_image: NANO_BANANA_3 }, null)).toBe(NANO_BANANA_3);
    // Unknown / removed model id -> first recommended.
    expect(resolveToolModelId(tool, { generate_image: "made/up-model" }, null)).toBe(
      DEFAULT_MODEL?.id,
    );
  });

  it("moves a choice saved on a replaced model to the model that replaced it", () => {
    const tool = getTool("generate_image");
    for (const removed of [
      "google/gemini-3.1-flash-image",
      "google/gemini-3-pro-image",
      "google/gemini-nano-banana-2.1",
    ]) {
      expect(getModelInfoById(removed)).toBeNull();
      expect(resolveToolModelId(tool, { generate_image: removed }, null)).toBe(NANO_BANANA_3);
    }
  });

  it("does not move a replaced model's choice onto a model the tool does not offer", () => {
    const tool: ToolDefinition = {
      ...getTool("generate_image"),
      modelIds: [SUNBURST, "openai/gpt-image-2.6-sunburst"],
    };
    expect(
      resolveToolModelId(tool, { generate_image: "google/gemini-3.1-flash-image" }, null),
    ).toBe(SUNBURST);
  });

  it("treats a single-option tool as not editable", () => {
    const tool: ToolDefinition = { ...getTool("generate_image"), modelIds: [NANO_BANANA_3] };
    expect(getToolModelOptions(tool, null).map((m) => m.id)).toEqual([NANO_BANANA_3]);
  });
});

describe("per-tool reasoning resolution", () => {
  // No catalog model declares an initialReasoningLevel, so the tests of that
  // step of the chain give Nano Banana 3 one. It keeps Nano Banana 3's id, so
  // the levels it accepts are still the catalog's ["default", "high"].
  const startsAtHigh = (): ModelInfo => ({
    ...getModelInfoById(NANO_BANANA_3)!,
    initialReasoningLevel: "high",
  });

  it("prefers the per-tool override above everything else", () => {
    const tool = getTool("break_comic_into_images");
    // Nano Banana 3 rather than the catalog default: an override can only be
    // shown to win on a model that takes reasoning at all.
    const nanoBanana = getModelInfoById(NANO_BANANA_3);
    expect(resolveToolReasoningLevel(tool, nanoBanana, { break_comic_into_images: "high" })).toBe(
      "high",
    );
  });

  it("applies the tool's imageReasoningLevel cap over the model's initial level", () => {
    const tool = getTool("break_comic_into_images");
    // The model starts at "high", but break-comic caps reasoning at "default".
    expect(resolveToolReasoningLevel(tool, startsAtHigh(), {})).toBe("default");
  });

  it("falls back to the model's initial reasoning level", () => {
    const tool = getTool("generate_image");
    expect(resolveToolReasoningLevel(tool, startsAtHigh(), {})).toBe("high");
  });

  it('uses "default" for a model that declares no initial reasoning level', () => {
    const tool = getTool("generate_image");
    // Nano Banana 3 takes reasoning but names no starting level.
    const nanoBanana = getModelInfoById(NANO_BANANA_3);
    expect(nanoBanana?.initialReasoningLevel).toBeUndefined();
    expect(resolveToolReasoningLevel(tool, nanoBanana, {})).toBe("default");
  });
});

describe("model pricing declarations", () => {
  it("prices the GPT Image 2.5 keys by token and every other paid model by image", () => {
    for (const model of MODEL_CATALOG) {
      if (model.id === LOCAL_DUMMY_MODEL_ID) continue;
      const byToken = model.tokenPricing != null;
      const byImage = typeof model.pricePerImageUsd === "number";
      // Exactly one of the two: the UI computes an estimate from one and
      // shows the other as a fixed line.
      expect(byToken !== byImage, model.id).toBe(true);
      // A paid model's price line is built from its number, through the one
      // localized sentence in ToolModelPicker's describePrice, so no paid model
      // carries an English price string of its own. "Free" on the local dummy
      // model is the only `pricing` string left, and it is skipped above.
      expect(model.pricing, model.id).toBeUndefined();
      if (byToken) {
        expect(getTokenPricingForModel(model.id)).toEqual({
          textInputUsdPerMillion: 5,
          imageInputUsdPerMillion: 8,
          outputUsdPerMillion: 30,
        });
      } else {
        expect(model.pricePerImageUsd, model.id).toBeGreaterThan(0);
        expect(getTokenPricingForModel(model.id)).toBeNull();
      }
    }
    expect(getModelInfoById(SUNBURST)?.tokenPricing).toBeDefined();
    expect(getModelInfoById(NANO_BANANA_3)?.pricePerImageUsd).toBe(0.04);
  });
});

describe("measured stats lookup", () => {
  it("reads back cost + time stored under the tool/model/reasoning/size key", () => {
    const key = buildMeasuredStatKey("generate_image", SUNBURST, "default", "2k");
    const map = { [key]: { cost: 0.24, durationMs: 12000 } };

    expect(getMeasuredStats("generate_image", SUNBURST, "default", "2k", map)).toEqual({
      cost: 0.24,
      durationMs: 12000,
    });
    // Different size is a separate bucket.
    expect(getMeasuredStats("generate_image", SUNBURST, "default", "4k", map)).toBeNull();
    // Missing size falls back to the "default" token, not "2k".
    expect(getMeasuredStats("generate_image", SUNBURST, "default", undefined, map)).toBeNull();
    expect(getMeasuredStats("generate_image", SUNBURST, "default", "2k", undefined)).toBeNull();
  });
});

describe("OpenRouter endpoint routing", () => {
  it("routes chat-style image models to chat/completions", () => {
    expect(getOpenRouterEndpointForModel(NANO_BANANA_3)).toBe("chat/completions");
  });

  it("routes dedicated image models to the images API", () => {
    // chat/completions refuses these outright: "... is an image generation
    // model and cannot be used with the chat/completions endpoint."
    expect(getOpenRouterEndpointForModel(SUNBURST)).toBe("images");
  });

  it("falls back to chat/completions for an id the catalog does not know", () => {
    expect(getOpenRouterEndpointForModel("vendor/not-in-the-catalog")).toBe("chat/completions");
  });
});

describe("reasoning levels per model", () => {
  it("offers the levels the model declares", () => {
    // Measured 2026-12-09: on Nano Banana 3, no parameter, "none" and
    // "minimal" bought the same ~200 reasoning tokens and "high" bought ~2280.
    // So the picker offers the two positions that differ.
    expect(getReasoningLevelsForModel(NANO_BANANA_3)).toEqual(["default", "high"]);
  });

  it("offers quality only for the models that take it, starting at auto", () => {
    const tool = getTool("generate_image");
    expect(getQualityLevelsForModel(SUNBURST)).toEqual([
      "auto",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(getQualityLevelsForModel(NANO_BANANA_3)).toEqual([]);
    expect(resolveToolQuality(tool, getModelInfoById(SUNBURST)!, {})).toBe("auto");
    expect(resolveToolQuality(tool, getModelInfoById(SUNBURST)!, { generate_image: "low" })).toBe(
      "low",
    );
    // A quality remembered under GPT Image 2.5 is not sent to a Gemini key.
    expect(
      resolveToolQuality(tool, getModelInfoById(NANO_BANANA_3)!, { generate_image: "low" }),
    ).toBeNull();
  });

  it("carries the pixels a pixel-size model will be sent beside each size token", () => {
    // GPT Image 2.5 caps the pixel budget, so "4k" square is 2880x2880.
    expect(getSizeOptionsForModel(["1k", "2k", "4k"], SUNBURST, "1:1")).toEqual([
      { token: "1k", label: "1k", pixels: "1024x1024" },
      { token: "2k", label: "2k", pixels: "2048x2048" },
      { token: "4k", label: "4k", pixels: "2880x2880" },
    ]);
    // A tier-token model shows the tokens as they are, up to its ceiling,
    // which for Nano Banana 3 is 4K. imageSizeLimits.test.ts covers a ceiling
    // that drops a token.
    expect(getSizeOptionsForModel(["1k", "2k", "4k"], NANO_BANANA_3, "1:1")).toEqual([
      { token: "1k", label: "1k" },
      { token: "2k", label: "2k" },
      { token: "4k", label: "4k" },
    ]);
  });

  it("snaps pixels for a pixel-size model and leaves them alone otherwise", () => {
    // A 3:2 "4K" request hits GPT Image 2.5's pixel budget (8,294,400) before
    // its 3840 edge cap, so it lands well under both.
    expect(snapPixelsForModel(SUNBURST, { width: 4096, height: 2731 })).toEqual({
      width: 3520,
      height: 2352,
    });
    // A 16:9 one fits the budget exactly at the edge cap.
    expect(snapPixelsForModel(SUNBURST, { width: 4096, height: 2304 })).toEqual({
      width: 3840,
      height: 2160,
    });
    expect(snapPixelsForModel(NANO_BANANA_3, { width: 4096, height: 2731 })).toEqual({
      width: 4096,
      height: 2731,
    });
    expect(snapPixelsForModel(SUNBURST, null)).toBeNull();
  });

  it("caps input images at what the model's endpoint takes", () => {
    // From OpenRouter's GET /api/v1/images/models input_references ranges.
    expect(getMaxInputImagesForModel(NANO_BANANA_3)).toBe(14);
    expect(getMaxInputImagesForModel(SUNBURST)).toBe(16);
    // An id the catalog does not know gets no cap, and so no check.
    expect(getMaxInputImagesForModel("vendor/unknown-model")).toBeNull();
  });

  it("leaves out a level the model does not list", () => {
    // Nano Banana 3 accepts effort "none" but thinks anyway, so it does not
    // list "none".
    expect(getReasoningLevelsForModel(NANO_BANANA_3)).not.toContain("none");
    expect(getReasoningLevelsForModel(NANO_BANANA_3)).toContain("high");
  });

  it("offers nothing for a model that takes no reasoning parameter", () => {
    expect(getReasoningLevelsForModel("openai/gpt-image-2.5-sunburst")).toEqual([]);
    expect(getReasoningLevelsForModel(SUNBURST)).toEqual([]);
  });

  it("does not confuse the levels a model takes with the level it starts at", () => {
    expect(getModelInfoById(NANO_BANANA_3)?.initialReasoningLevel).toBeUndefined();
    expect(getReasoningLevelsForModel(NANO_BANANA_3).length).toBeGreaterThan(0);
  });

  it("falls back from a level the model does not list", () => {
    const tool = getTool("generate_image");
    const nanoBanana = getModelInfoById(NANO_BANANA_3);
    // A "none" remembered from another model is not sent to Nano Banana 3.
    expect(resolveToolReasoningLevel(tool, nanoBanana, { generate_image: "none" })).toBe("default");
    expect(resolveToolReasoningLevel(tool, nanoBanana, { generate_image: "high" })).toBe("high");
  });

  it("ignores a stored level entirely for a model with no reasoning", () => {
    const tool = getTool("generate_image");
    const sunburst = getModelInfoById(SUNBURST);
    expect(resolveToolReasoningLevel(tool, sunburst, { generate_image: "high" })).toBe("default");
  });
});
