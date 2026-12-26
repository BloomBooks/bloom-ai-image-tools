import React from "react";
import { Box, Stack, Typography } from "@mui/material";
import { theme } from "../themes";

export interface CreditsMeterProps {
  label: string;
  /** Beside the bar, when the bar alone does not say enough. */
  text?: string;
  /** How much of the bar is filled: what is left, never what is used. Null when not known. */
  fractionLeft: number | null;
  /** So little is left that the meter takes the color of a warning. */
  isLow: boolean;
  /** What is left could not be read. */
  hasError?: boolean;
  tooltipLines: string[];
}

/** For the link or button around a CreditsMeter: shows its details on hover and focus. */
export const showCreditsMeterDetails = {
  "&:hover [data-role='credits-tooltip'], &:focus-visible [data-role='credits-tooltip']": {
    opacity: 1,
  },
};

/**
 * The header's display of what the person can still spend: a small label, a bar, and a box with the
 * details (see showCreditsMeterDetails).
 */
export const CreditsMeter: React.FC<CreditsMeterProps> = ({
  label,
  text,
  fractionLeft,
  isLow,
  hasError = false,
  tooltipLines,
}) => {
  const borderColor = isLow ? theme.colors.danger : theme.colors.border;
  const trackBackground = hasError
    ? "rgba(239, 68, 68, 0.15)"
    : isLow
      ? theme.colors.dangerSubtle
      : theme.colors.surfaceAlt;
  const fillColor = hasError ? "#ef4444" : isLow ? theme.colors.danger : theme.colors.accent;
  const percentLeft = Math.max(0, Math.min(100, (fractionLeft ?? 0) * 100));
  const progressProps: React.HTMLAttributes<HTMLElement> =
    fractionLeft === null
      ? { role: "status" }
      : {
          role: "progressbar",
          "aria-valuemin": 0,
          "aria-valuemax": 100,
          "aria-valuenow": Math.round(percentLeft),
        };

  return (
    <Box
      component="span"
      sx={{
        display: "block",
        position: "relative",
        textAlign: "right",
        lineHeight: 1.2,
      }}
    >
      <Typography
        variant="caption"
        sx={{
          fontWeight: 600,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          color: isLow ? theme.colors.danger : theme.colors.textMuted,
          display: "block",
        }}
      >
        {label}
      </Typography>

      <Stack
        component="span"
        direction="row"
        spacing={1}
        alignItems="center"
        justifyContent="flex-end"
        mt={0.5}
      >
        {text && (
          <Typography component="span" variant="caption" sx={{ color: theme.colors.textSecondary }}>
            {text}
          </Typography>
        )}
        <Box
          component="span"
          sx={{
            display: "block",
            width: 160,
            height: 10,
            borderRadius: 999,
            overflow: "hidden",
            border: `1px solid ${borderColor}`,
            backgroundColor: trackBackground,
          }}
          {...progressProps}
        >
          <Box
            component="span"
            sx={{
              display: "block",
              height: "100%",
              borderRadius: 999,
              transition: "width 200ms ease",
              backgroundColor: fillColor,
              width: `${percentLeft}%`,
              opacity: fractionLeft !== null ? 1 : 0.35,
            }}
          />
        </Box>
      </Stack>

      {tooltipLines.length > 0 && (
        <Box
          component="span"
          data-role="credits-tooltip"
          sx={{
            display: "block",
            position: "absolute",
            top: "calc(100% + 8px)",
            right: 0,
            px: 1.25,
            py: 1,
            borderRadius: 1,
            fontSize: "0.75rem",
            boxShadow: theme.colors.panelShadow,
            width: "max-content",
            maxWidth: 380,
            transition: "opacity 150ms ease",
            opacity: 0,
            pointerEvents: "none",
            border: `1px solid ${borderColor}`,
            backgroundColor: theme.colors.surface,
            color: theme.colors.textPrimary,
          }}
        >
          {tooltipLines.map((line, index) => (
            <Box component="span" key={index} sx={{ display: "block" }}>
              {line}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};
