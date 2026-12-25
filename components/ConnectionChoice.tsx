import React from "react";
import { Box, Chip, FormControlLabel, Radio, RadioGroup, Stack, Typography } from "@mui/material";
import openRouterIcon from "../assets/openrouter.svg";
import {
  CONNECTION_IDS,
  type ConnectionFacts,
  type ConnectionId,
  isConnectionReady,
} from "../lib/connections";
import { useL10n } from "../lib/localization";
import type { SubscriptionSetup } from "../lib/useSubscriptionStatuses";
import { theme } from "../themes";
import { PLAN_NAMES } from "./describeSubscriptionError";
import { PlanDetails } from "./SubscriptionPlans";

export interface ConnectionChoiceProps {
  setup: SubscriptionSetup;
  /** The connection in use; null when there is none yet. */
  connection: ConnectionId | null;
  facts: ConnectionFacts;
  onChoose: (connection: ConnectionId) => void;
  /** An image is being made, so the connection must stay as it is. */
  isBusy: boolean;
  onOpenExternalUrl: (url: string) => void;
}

/**
 * The settings' list of connections, one of which the tools use. A card also holds what it takes
 * to set its connection up. `openRouter` is the content of OpenRouter's card.
 */
export const ConnectionChoice: React.FC<
  ConnectionChoiceProps & { openRouter: React.ReactNode }
> = ({ setup, connection, facts, onChoose, isBusy, onOpenExternalUrl, openRouter }) => {
  const l10n = useL10n();
  const introductionId = React.useId();
  // A provider that this host does not support has no status, and so no card.
  const listed = CONNECTION_IDS.filter(
    (id) => id === "openrouter" || setup.statuses?.some((status) => status.providerId === id),
  );

  return (
    <Stack spacing={2}>
      <Typography id={introductionId} variant="body2">
        {l10n(
          "AiImageEditor.Connection.Introduction",
          "Choose what the tools make images with. You can set up more than one. Only the one that you choose here is used, and you can change it whenever you like.",
        )}
      </Typography>
      <RadioGroup
        aria-labelledby={introductionId}
        name="ai-image-connection"
        value={connection ?? ""}
        onChange={(_event, value) => onChoose(value as ConnectionId)}
        sx={{ gap: 2 }}
      >
        {listed.map((id) => {
          const isChosen = id === connection;
          const isReady = isConnectionReady(id, facts);
          const status = setup.statuses?.find((candidate) => candidate.providerId === id);
          return (
            <Box
              key={id}
              data-testid={`plan-card-${id}`}
              data-state={status?.state ?? (isReady ? "ready" : "not-connected")}
              data-chosen={isChosen}
              sx={{
                borderRadius: 3,
                p: 2.5,
                border: "2px solid",
                borderColor: isChosen ? theme.colors.accent : "transparent",
                backgroundColor: isChosen ? theme.colors.surfaceRaised : theme.colors.surface,
              }}
            >
              <Stack direction="row" spacing={1.5} alignItems="center">
                <FormControlLabel
                  value={id}
                  // The chosen one stays enabled when it stops being ready, so that the keyboard
                  // still finds the group.
                  disabled={isBusy || (!isReady && !isChosen)}
                  control={<Radio size="small" />}
                  label={
                    <Stack direction="row" spacing={1} alignItems="center">
                      {id === "openrouter" && (
                        <Box component="img" src={openRouterIcon} alt="" sx={{ width: 18 }} />
                      )}
                      <Typography component="span" fontWeight={600}>
                        {id === "openrouter"
                          ? "OpenRouter"
                          : l10n("AiImageEditor.Plan.Title", "Your {0} plan", PLAN_NAMES[id])}
                      </Typography>
                    </Stack>
                  }
                  sx={{
                    mr: 0,
                    "& .MuiFormControlLabel-label.Mui-disabled": {
                      color: theme.colors.textPrimary,
                    },
                  }}
                />
                {isChosen ? (
                  <Chip
                    size="small"
                    color="primary"
                    label={l10n("AiImageEditor.Connection.InUse", "In use")}
                  />
                ) : (
                  isReady && (
                    <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
                      {l10n("AiImageEditor.Plan.ReadyLabel", "Ready to use")}
                    </Typography>
                  )
                )}
              </Stack>
              {/* In line with the label, past the radio button. */}
              <Box sx={{ pl: 3.5, pt: 1 }}>
                {status ? (
                  <PlanDetails
                    status={status}
                    setup={setup}
                    onOpenExternalUrl={onOpenExternalUrl}
                  />
                ) : (
                  openRouter
                )}
              </Box>
            </Box>
          );
        })}
      </RadioGroup>
      {isBusy && (
        <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
          {l10n(
            "AiImageEditor.Connection.Busy",
            "You can change this when the image that is being made is done.",
          )}
        </Typography>
      )}
    </Stack>
  );
};
