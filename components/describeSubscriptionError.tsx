import React from "react";
import { Box } from "@mui/material";
import { type L10nFunc, useL10n } from "../lib/localization";
import type { SubscriptionFailure, SubscriptionProviderId } from "../lib/subscriptionHost";

/** The company's plan, as its owner knows it. These are product names and stay in English. */
export const PLAN_NAMES: Record<SubscriptionProviderId, string> = {
  chatgpt: "ChatGPT",
  google: "Google",
};

export const formatResetTime = (resetsAt: number): string =>
  new Date(resetsAt).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** What to tell the person about a failure of a plan's provider. */
export const describeSubscriptionError = (
  l10n: L10nFunc,
  providerId: SubscriptionProviderId,
  failure: SubscriptionFailure,
): string => {
  const plan = PLAN_NAMES[providerId];
  switch (failure.code) {
    case "not-signed-in":
      return l10n(
        "AiImageEditor.Plan.Error.NotSignedIn",
        "You are not signed in to {0}. Sign in again in the settings.",
        plan,
      );
    case "not-included-in-plan":
      if (providerId === "chatgpt") {
        return l10n(
          "AiImageEditor.Plan.ChatGpt.NotIncluded",
          "OpenAI does not include making images in Codex on the free plan.",
        );
      }
      return l10n(
        "AiImageEditor.Plan.Error.NotIncluded",
        "Your {0} plan does not include making images.",
        plan,
      );
    case "limit-reached":
      return failure.resetsAt
        ? l10n(
            "AiImageEditor.Plan.Error.LimitReachedUntil",
            "You have used all that your {0} plan allows for now. You can make images again at {1}.",
            plan,
            formatResetTime(failure.resetsAt),
          )
        : l10n(
            "AiImageEditor.Plan.Error.LimitReached",
            "You have used all that your {0} plan allows for now. Try again later.",
            plan,
          );
    case "no-image":
      return l10n("AiImageEditor.Plan.Error.NoImage", "{0} answered without an image.", plan);
    case "busy":
      return l10n(
        "AiImageEditor.Plan.Error.Busy",
        "{0} is still making another image. Wait until it is done.",
        plan,
      );
    case "timeout":
      return l10n("AiImageEditor.Plan.Error.Timeout", "{0} took too long to answer.", plan);
    default:
      return failure.message;
  }
};

/** Text of a program, folded away until the person wants it. */
export const FoldedDetails: React.FC<{ text: string; open?: boolean }> = ({ text, open }) => {
  const l10n = useL10n();
  return (
    <Box
      component="details"
      open={open}
      data-testid="subscription-details"
      sx={{ mt: 0.5, fontSize: "0.875rem", "& summary": { cursor: "pointer" } }}
    >
      <summary>{l10n("AiImageEditor.Plan.Details", "Details")}</summary>
      <Box
        component="pre"
        sx={{
          m: 0,
          mt: 0.5,
          maxHeight: 180,
          overflow: "auto",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontSize: "0.75rem",
          fontWeight: 400,
        }}
      >
        {text}
      </Box>
    </Box>
  );
};
