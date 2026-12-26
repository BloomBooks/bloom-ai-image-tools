import React from "react";
import { Box, LinearProgress, Stack, Typography } from "@mui/material";
import { theme } from "../themes";

export interface LeftBarProps {
  name: string;
  /** What is left, in words. */
  left: string;
  /** Null when it is not known, and then there is no bar. */
  percentLeft: number | null;
}

/** What is left of a plan's limit or of the credits, on a connection's card in the settings. */
export const LeftBar: React.FC<LeftBarProps> = ({ name, left, percentLeft }) => (
  <Box>
    <Stack direction="row" justifyContent="space-between" spacing={2}>
      <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
        {name}
      </Typography>
      <Typography variant="body2" sx={{ color: theme.colors.textSecondary, textAlign: "right" }}>
        {left}
      </Typography>
    </Stack>
    {percentLeft !== null && (
      <LinearProgress
        variant="determinate"
        value={percentLeft}
        aria-label={name}
        sx={{ borderRadius: 999, height: 6, mt: 0.5 }}
      />
    )}
  </Box>
);
