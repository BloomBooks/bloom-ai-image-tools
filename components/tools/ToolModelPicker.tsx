import React, { useState } from "react";
import {
  Box,
  Chip,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  ListItemText,
  Menu,
  MenuItem,
  Select,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import TuneOutlinedIcon from "@mui/icons-material/TuneOutlined";
import type {
  MeasuredStats,
  ModelImageQuality,
  ModelReasoningLevel,
  ToolDefinition,
} from "../../types";
import {
  getMeasuredStats,
  getModelInfoById,
  getPricePerImageUsd,
  getQualityLevelsForModel,
  getReasoningLevelsForModel,
  getRecommendedModelIds,
  getToolModelOptions,
  resolveToolModelId,
  resolveToolQuality,
  resolveToolReasoningLevel,
} from "../../lib/modelsCatalog";
import { formatCost } from "../../lib/formatters";
import { theme } from "../../themes";
import { L10nFunc, useL10n } from "../../lib/localization";
import { modelBadge, modelDescription } from "../../lib/modelStrings";
import type { SubscriptionProviderId } from "../../lib/subscriptionHost";
import { getSubscriptionModel } from "../../lib/subscriptionModels";
import { PLAN_NAMES } from "../describeSubscriptionError";

interface ToolModelPickerProps {
  tool: ToolDefinition;
  /** The plan that makes the images, or null for OpenRouter. */
  planInUse: SubscriptionProviderId | null;
  modelByTool: Record<string, string>;
  reasoningByTool: Record<string, ModelReasoningLevel>;
  qualityByTool: Record<string, ModelImageQuality>;
  measuredStatsByKey: Record<string, MeasuredStats>;
  /** The output size token this tool would request now (drives the cost lookup). */
  sizeToken: string;
  /**
   * The pixels the host says the image container wants for this image
   * (IBloomHostBookImage.suggestedTarget), or null outside Bloom. Shown at the
   * foot of the menu so a user can see what every tool here is aiming at.
   */
  hostTarget?: { width: number; height: number; memo?: string | null } | null;
  /**
   * What running this tool on a given model would cost right now, in dollars,
   * for a model priced by tokens; null for every other model. Computed per
   * row, since the estimate depends on the model's own pricing and the size it
   * would be sent (lib/toolRunCostEstimate.ts).
   */
  estimateRunCostUsd?: (modelId: string) => number | null;
  onModelChange: (modelId: string) => void;
  onReasoningChange: (level: ModelReasoningLevel) => void;
  onQualityChange: (quality: ModelImageQuality) => void;
  disabled?: boolean;
}

// Reasoning and quality offer the same words for their levels, so they share one string
// each rather than sending "Low" for translation twice.
const reasoningLabels = (l10n: L10nFunc): Record<ModelReasoningLevel, string> => ({
  default: l10n("Common.Default", "Default"),
  none: l10n("AiImageEditor.Level.None", "None"),
  low: l10n("AiImageEditor.Level.Low", "Low"),
  medium: l10n("AiImageEditor.Level.Medium", "Medium"),
  high: l10n("AiImageEditor.Level.High", "High"),
});

const qualityLabels = (l10n: L10nFunc): Record<ModelImageQuality, string> => ({
  auto: l10n("EditTab.Image.Transparency.Auto", "Auto"),
  low: l10n("AiImageEditor.Level.Low", "Low"),
  medium: l10n("AiImageEditor.Level.Medium", "Medium"),
  high: l10n("AiImageEditor.Level.High", "High"),
  xhigh: l10n("AiImageEditor.Level.ExtraHigh", "Extra high"),
  max: l10n("AiImageEditor.Level.Max", "Max"),
});

const formatDuration = (durationMs: number): string => {
  const seconds = durationMs / 1000;
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
};

// "$0.24, ~12s" — whichever of the two we actually have.
const formatStats = (stats: MeasuredStats): string => {
  const parts: string[] = [];
  if (stats.cost > 0) parts.push(formatCost(stats.cost));
  if (stats.durationMs > 0) parts.push(`~${formatDuration(stats.durationMs)}`);
  return parts.join(", ");
};

/**
 * The price line for one model row. A model priced by tokens gets the
 * estimate for this very run ("Estimate $0.012"), which knows about the images
 * attached and the size requested; the measured stat does not (its key is
 * tool, model, reasoning and size tier), so of it only the duration is kept.
 * Every other model shows what it did before: the last measured figures, or
 * its fixed price line.
 */
const describePrice = (
  l10n: L10nFunc,
  estimateUsd: number | null,
  stats: MeasuredStats | null,
  pricing: string | undefined,
  pricePerImageUsd: number | undefined,
): string => {
  if (estimateUsd != null) {
    const duration = stats && stats.durationMs > 0 ? `, ~${formatDuration(stats.durationMs)}` : "";
    return l10n(
      "AiImageEditor.Model.Estimate",
      "Estimate {0}{1}",
      formatCost(estimateUsd),
      duration,
    );
  }
  if (stats != null)
    return l10n("AiImageEditor.Model.LastMeasured", "Last measured: {0}", formatStats(stats));
  if (pricePerImageUsd != null) {
    // The amount is a parameter so that no translator carries a price that will change.
    return l10n(
      "AiImageEditor.Model.AboutPerImage",
      "About {0} per image",
      formatCost(pricePerImageUsd),
    );
  }
  return pricing ?? "";
};

/** The price line for a model that the person's own plan pays for; null for any other model. */
const describePlan = (
  l10n: L10nFunc,
  modelId: string,
  stats: MeasuredStats | null,
): string | null => {
  const provider = getSubscriptionModel(modelId)?.subscriptionProvider;
  if (!provider) return null;
  const duration = stats && stats.durationMs > 0 ? `, ~${formatDuration(stats.durationMs)}` : "";
  return l10n("AiImageEditor.Plan.Uses", "Uses your {0} plan{1}", PLAN_NAMES[provider], duration);
};

export const ToolModelPicker: React.FC<ToolModelPickerProps> = ({
  tool,
  planInUse,
  modelByTool,
  reasoningByTool,
  qualityByTool,
  measuredStatsByKey,
  sizeToken,
  hostTarget = null,
  estimateRunCostUsd,
  onModelChange,
  onReasoningChange,
  onQualityChange,
  disabled = false,
}) => {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);

  const l10n = useL10n();
  const REASONING_LABELS = reasoningLabels(l10n);
  const QUALITY_LABELS = qualityLabels(l10n);
  const options = getToolModelOptions(tool, planInUse);
  const recommendedIds = getRecommendedModelIds(tool, planInUse);
  const recommendedSet = new Set(recommendedIds);
  const hasRecommendation = recommendedIds.length > 0;

  const selectedId = resolveToolModelId(tool, modelByTool, planInUse);
  const selectedModel = getModelInfoById(selectedId);
  const selectedName = selectedModel?.name || selectedId || "No model";
  const showNotRecommended = hasRecommendation && !recommendedSet.has(selectedId);

  const reasoningLevel = resolveToolReasoningLevel(tool, selectedModel, reasoningByTool);
  const reasoningLevels = getReasoningLevelsForModel(selectedId);
  const qualityLevels = getQualityLevelsForModel(selectedId);
  const quality = resolveToolQuality(tool, selectedModel, qualityByTool);
  // The button says what the menu is for. What each engine is like belongs on
  // the menu items themselves, where the choice is actually made.
  const tooltipTitle = l10n(
    "AiImageEditor.Model.PickerTooltip",
    "Choose which AI image engine to use",
  );

  return (
    <>
      <Tooltip title={tooltipTitle} arrow>
        <span>
          <IconButton
            size="small"
            disabled={disabled}
            aria-label={`Model: ${selectedName}`}
            aria-haspopup="true"
            data-testid={`tool-model-picker-${tool.id}`}
            onClick={(event) => setAnchorEl(event.currentTarget)}
            sx={{
              color: showNotRecommended ? "warning.main" : theme.colors.textSecondary,
              "&:hover": { color: theme.colors.textPrimary },
              // MUI's default disabled color is near-black and vanishes on the
              // dark tool card — keep a visible faded text color instead.
              "&.Mui-disabled": { color: theme.colors.textMuted },
            }}
          >
            <TuneOutlinedIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(null)}
        MenuListProps={{
          dense: true,
          sx: {
            minWidth: 280,
            // MUI's default selected state is an 8%-opacity primary wash, which
            // disappears against this dark surface. Mark the current model with
            // a solid accent bar down its left edge plus a stronger background,
            // and keep both through hover so moving the pointer over a
            // neighbour doesn't make the selection ambiguous.
            "& .MuiMenuItem-root": {
              borderLeft: "3px solid transparent",
            },
            "& .MuiMenuItem-root.Mui-selected": {
              borderLeftColor: theme.colors.accent,
              backgroundColor: theme.colors.accentSubtle,
              "& .MuiListItemText-primary": {
                color: theme.colors.textPrimary,
                fontWeight: 600,
              },
              "&:hover": {
                backgroundColor: theme.colors.accentSubtle,
              },
            },
          },
        }}
      >
        {options.map((model) => {
          const modelRecommended = recommendedSet.has(model.id);
          const stats = getMeasuredStats(
            tool.id,
            model.id,
            reasoningLevel,
            sizeToken,
            measuredStatsByKey,
          );
          return (
            <MenuItem
              key={model.id}
              selected={model.id === selectedId}
              data-testid={`model-option-${model.id}`}
              onClick={() => {
                onModelChange(model.id);
                setAnchorEl(null);
              }}
            >
              {/* The tooltip wraps the text rather than the MenuItem so the
                  MenuItem stays a direct child of the Menu, which needs to
                  reach its items to manage selection and focus. An empty title
                  disables the tooltip, so a model with no description simply
                  has none. */}
              <Tooltip title={modelDescription(l10n, model)} placement="right" arrow>
                <ListItemText
                  primary={
                    <Stack
                      direction="row"
                      spacing={1}
                      alignItems="center"
                      useFlexGap
                      flexWrap="wrap"
                    >
                      <span>{model.name}</span>
                      {model.badge && (
                        <Chip
                          label={modelBadge(l10n, model.badge)}
                          size="small"
                          variant="outlined"
                          sx={{ fontSize: "9pt", height: "auto", py: 0.25 }}
                        />
                      )}
                      {modelRecommended && (
                        <Chip
                          label={l10n(
                            "AiImageEditor.Model.RecommendedChip",
                            "recommended for this tool",
                          )}
                          size="small"
                          color="primary"
                          variant="outlined"
                          sx={{ fontSize: "9pt", height: "auto", py: 0.25 }}
                        />
                      )}
                    </Stack>
                  }
                  secondary={
                    describePlan(l10n, model.id, stats) ??
                    describePrice(
                      l10n,
                      estimateRunCostUsd?.(model.id) ?? null,
                      stats,
                      model.pricing,
                      getPricePerImageUsd(model, sizeToken) ?? undefined,
                    )
                  }
                />
              </Tooltip>
            </MenuItem>
          );
        })}

        {/* The model says which levels it takes; a model that takes none gets
            no control at all. */}
        {reasoningLevels.length > 0 && (
          <Box>
            <Divider />
            <Box sx={{ px: 2, py: 1 }} onClick={(event) => event.stopPropagation()}>
              <FormControl fullWidth size="small">
                <InputLabel id={`reasoning-label-${tool.id}`}>Reasoning</InputLabel>
                <Select
                  labelId={`reasoning-label-${tool.id}`}
                  label="Reasoning"
                  value={reasoningLevel}
                  data-testid={`tool-reasoning-${tool.id}`}
                  onChange={(event) => onReasoningChange(event.target.value as ModelReasoningLevel)}
                >
                  {reasoningLevels.map((level) => (
                    <MenuItem key={level} value={level}>
                      {REASONING_LABELS[level]}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Box>
          </Box>
        )}

        {/* Same rule for quality: only a model that lists quality levels (the
            GPT Image 2.5 pair) gets the control. */}
        {qualityLevels.length > 0 && quality && (
          <Box>
            <Divider />
            <Box sx={{ px: 2, py: 1 }} onClick={(event) => event.stopPropagation()}>
              <FormControl fullWidth size="small">
                <InputLabel id={`quality-label-${tool.id}`}>
                  {l10n("AiImageEditor.Quality.Label", "Quality")}
                </InputLabel>
                <Select
                  labelId={`quality-label-${tool.id}`}
                  label={l10n("AiImageEditor.Quality.Label", "Quality")}
                  value={quality}
                  data-testid={`tool-quality-${tool.id}`}
                  onChange={(event) => onQualityChange(event.target.value as ModelImageQuality)}
                >
                  {qualityLevels.map((level) => (
                    <MenuItem key={level} value={level}>
                      {QUALITY_LABELS[level]}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Box>
          </Box>
        )}

        {hostTarget && hostTarget.width > 0 && hostTarget.height > 0 && (
          <Box>
            <Divider />
            <Box sx={{ px: 2, py: 1 }} onClick={(event) => event.stopPropagation()}>
              <Typography
                variant="caption"
                data-testid={`tool-host-target-${tool.id}`}
                sx={{ display: "block", color: theme.colors.textSecondary }}
              >
                {`Image container on the page wants ${hostTarget.width} x ${hostTarget.height}`}
              </Typography>
              {hostTarget.memo?.trim() && (
                <Typography
                  variant="caption"
                  sx={{ display: "block", color: theme.colors.textMuted }}
                >
                  {hostTarget.memo.trim()}
                </Typography>
              )}
            </Box>
          </Box>
        )}
      </Menu>
    </>
  );
};
