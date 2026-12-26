import React from "react";
import { Box, Chip, FormControlLabel, Radio, RadioGroup, Stack, Typography } from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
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
import { kCautionColor } from "./materialUITheme";
import { PLAN_NAMES } from "./describeSubscriptionError";
import { LeftBar, type LeftBarProps } from "./LeftBar";
import { PlanDetails } from "./SubscriptionPlans";

const NoteLine: React.FC<{ icon: React.ReactElement; text: string }> = ({ icon, text }) => (
  <Stack direction="row" spacing={1}>
    {icon}
    <Typography variant="body2" fontWeight={600} sx={{ color: theme.colors.textPrimary }}>
      {text}
    </Typography>
  </Stack>
);

export interface ConnectionChoiceProps {
  setup: SubscriptionSetup;
  /** The connection in use; null when there is none yet. */
  connection: ConnectionId | null;
  facts: ConnectionFacts;
  /** What is left of the key's limit and of the account's credits; empty without a key. */
  openRouterCredits: LeftBarProps[];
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
> = ({
  setup,
  connection,
  facts,
  openRouterCredits,
  onChoose,
  isBusy,
  onOpenExternalUrl,
  openRouter,
}) => {
  const l10n = useL10n();
  const introductionId = React.useId();
  /** The good side and the catch of each, so that people can compare before setting one up. */
  const notes: Record<ConnectionId, { good: string; catch: string }> = {
    chatgpt: {
      good: l10n(
        "AiImageEditor.Connection.ChatGpt.Good",
        "If you already pay for ChatGPT, this makes images at no extra cost.",
      ),
      catch: l10n(
        "AiImageEditor.Connection.ChatGpt.Catch",
        "It does not use OpenAI's newest and best image models. You cannot choose the image size, or make GIFs.",
      ),
    },
    google: {
      good: l10n(
        "AiImageEditor.Connection.Google.Good",
        "This is a good way to try out the tools at no extra cost.",
      ),
      catch: l10n(
        "AiImageEditor.Connection.Google.Catch",
        "Google's plans do not include the high-quality, full-size images that you will probably want for a finished book. Images are only about 1000 pixels wide, and a few tools do not work well.",
      ),
    },
    openrouter: {
      good: l10n(
        "AiImageEditor.Connection.OpenRouter.Good",
        "This lets you use the newest and best image models from both OpenAI and Google, with every tool.",
      ),
      catch: l10n(
        "AiImageEditor.Connection.OpenRouter.Catch",
        "You pay for each image, usually 1 to 4 US cents.",
      ),
    },
  };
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
      {isBusy && (
        <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
          {l10n(
            "AiImageEditor.Connection.Busy",
            "You can change this when the image that is being made is done.",
          )}
        </Typography>
      )}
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
              {/* useFlexGap, because the other kind of spacing resets the label's own margin. */}
              <Stack direction="row" spacing={1.5} alignItems="center" useFlexGap>
                <FormControlLabel
                  value={id}
                  // The chosen one stays enabled when it stops being ready, so that the keyboard
                  // still finds the group.
                  disabled={isBusy || (!isReady && !isChosen)}
                  control={
                    <Radio
                      size="small"
                      sx={{ "&.Mui-disabled": { color: theme.colors.textMuted, opacity: 0.7 } }}
                    />
                  }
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
              <Box sx={{ pl: 3, pt: 1 }}>
                <Stack spacing={0.75} sx={{ mb: 1.5 }}>
                  <NoteLine
                    icon={<CheckCircleIcon fontSize="small" sx={{ color: theme.colors.success }} />}
                    text={notes[id].good}
                  />
                  <NoteLine
                    icon={
                      // Paying for images is how OpenRouter works, not a shortcoming of it.
                      id === "openrouter" ? (
                        <InfoOutlinedIcon
                          fontSize="small"
                          sx={{ color: theme.colors.textSecondary }}
                        />
                      ) : (
                        <WarningAmberIcon fontSize="small" sx={{ color: kCautionColor }} />
                      )
                    }
                    text={notes[id].catch}
                  />
                </Stack>
                {status ? (
                  <PlanDetails
                    status={status}
                    setup={setup}
                    onOpenExternalUrl={onOpenExternalUrl}
                  />
                ) : (
                  <Stack spacing={2}>
                    {openRouterCredits.map((limit) => (
                      <LeftBar key={limit.name} {...limit} />
                    ))}
                    {openRouter}
                  </Stack>
                )}
              </Box>
            </Box>
          );
        })}
      </RadioGroup>
    </Stack>
  );
};
