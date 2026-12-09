import { ToolDefinition, ToolParamsById } from "../../types";
import { TOOLS } from "./tools-registry";

const buildDefaults = (): ToolParamsById => {
  const defaults: ToolParamsById = {};
  TOOLS.forEach((tool) => {
    const toolDefaults: Record<string, string> = {};
    tool.parameters.forEach((param) => {
      if (typeof param.defaultValue === "string") {
        toolDefaults[param.name] = param.defaultValue;
      } else if (param.type === "select" && param.options?.length) {
        toolDefaults[param.name] = param.options[0];
      } else {
        toolDefaults[param.name] = "";
      }
    });
    defaults[tool.id] = toolDefaults;
  });
  return defaults;
};

export const createToolParamDefaults = (): ToolParamsById => buildDefaults();

export const mergeParamsWithDefaults = (existing?: ToolParamsById): ToolParamsById => {
  const defaults = buildDefaults();
  if (!existing) return defaults;

  const merged: ToolParamsById = {};
  Object.keys(defaults).forEach((toolId) => {
    merged[toolId] = {
      ...defaults[toolId],
      ...existing[toolId],
    };
  });

  // A persisted select value can be an option label from an older build (e.g.
  // a renamed method). Reset such values to the default so the select widget
  // doesn't render blank.
  TOOLS.forEach((tool) => {
    tool.parameters.forEach((param) => {
      if (param.type !== "select" || !param.options?.length) return;
      const value = merged[tool.id]?.[param.name];
      if (value && !param.options.includes(value)) {
        merged[tool.id][param.name] = defaults[tool.id][param.name];
      }
    });
  });

  return merged;
};

/**
 * A tool's parameters as a run sends them: an art-style parameter with no
 * value takes the parameter's default, then the style picked in the app.
 * Shared by the Go button (ImageTool's handleSubmit) and the model-eval hook
 * `__bloomModelEvalRun`.
 */
export const fillArtStyleParams = (
  tool: ToolDefinition,
  params: Record<string, string>,
  selectedArtStyleId: string | null | undefined,
): Record<string, string> => {
  const filled = { ...params };
  tool.parameters.forEach((param) => {
    if (param.type === "art-style") {
      filled[param.name] = filled[param.name] ?? param.defaultValue ?? selectedArtStyleId ?? "";
    }
  });
  return filled;
};
