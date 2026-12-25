import { isModelImageQuality, isModelReasoningLevel } from "./modelsCatalog";
import type { ModelImageQuality, ModelReasoningLevel } from "../types";

/** Per-tool settings as read back from storage, with malformed entries dropped. */
const normalizeByTool = <T>(value: unknown, isValid: (entry: unknown) => entry is T) => {
  const normalized: Record<string, T> = {};
  if (!value || typeof value !== "object") return normalized;
  Object.entries(value as Record<string, unknown>).forEach(([toolId, entry]) => {
    const cleanToolId = toolId.trim();
    if (cleanToolId && isValid(entry)) normalized[cleanToolId] = entry;
  });
  return normalized;
};

export const normalizeReasoningByTool = (value: unknown): Record<string, ModelReasoningLevel> =>
  normalizeByTool(value, isModelReasoningLevel);

export const normalizeQualityByTool = (value: unknown): Record<string, ModelImageQuality> =>
  normalizeByTool(value, isModelImageQuality);
