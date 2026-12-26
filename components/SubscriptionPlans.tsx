import React, { useEffect, useRef } from "react";
import { Box, Button, LinearProgress, Link, Stack, Typography } from "@mui/material";
import { theme } from "../themes";
import { useL10n } from "../lib/localization";
import { hasReset, percentLeft } from "../lib/planLimits";
import type { SubscriptionStatus, SubscriptionUsageLimit } from "../lib/subscriptionHost";
import type { SubscriptionSetup } from "../lib/useSubscriptionStatuses";
import { LeftBar } from "./LeftBar";
import { kErrorTextColor } from "./materialUITheme";
import { describeSubscriptionError, FoldedDetails } from "./describeSubscriptionError";
import { describeAccount, describeLimitLeft, describeLimitName } from "./planLimitText";

const CODEX_INSTRUCTIONS_URL = "https://developers.openai.com/codex/cli";
const ANTIGRAVITY_INSTRUCTIONS_URL = "https://antigravity.google/docs/getting-started?tab=cli";
const ANTIGRAVITY_TERMS_URL = "https://antigravity.google/terms";

const primaryButtonStyles = {
  borderRadius: 999,
  fontWeight: 600,
  px: 3,
  backgroundColor: theme.colors.accent,
  color: theme.colors.textOnAccent,
  "&:hover": { backgroundColor: theme.colors.accent, opacity: 0.9 },
};

const UsageLimit: React.FC<{ limit: SubscriptionUsageLimit }> = ({ limit }) => {
  const l10n = useL10n();
  const now = Date.now();
  return (
    <LeftBar
      name={describeLimitName(l10n, limit)}
      left={describeLimitLeft(l10n, limit, now)}
      percentLeft={hasReset(limit, now) ? null : percentLeft(limit)}
    />
  );
};

const Actions: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Stack direction="row" spacing={2} alignItems="center" useFlexGap flexWrap="wrap">
    {children}
  </Stack>
);

interface PlanDetailsProps {
  status: SubscriptionStatus;
  setup: SubscriptionSetup;
  onOpenExternalUrl: (url: string) => void;
}

/** How one plan stands, and what the person can do about it: the content of its card. */
export const PlanDetails: React.FC<PlanDetailsProps> = ({ status, setup, onOpenExternalUrl }) => {
  const l10n = useL10n();
  const { providerId, state, error } = status;
  const isGoogle = providerId === "google";

  // The host gives the sign-in page a moment after the press of the button. Open it then, once,
  // and only for a sign-in that was started here. The button below stays for a blocked pop-up.
  const startedSignInRef = useRef(false);
  const { signInUrl } = status;
  useEffect(() => {
    if (!signInUrl || !startedSignInRef.current) return;
    startedSignInRef.current = false;
    onOpenExternalUrl(signInUrl);
  }, [signInUrl, onOpenExternalUrl]);
  const signIn = () => {
    startedSignInRef.current = true;
    setup.signIn(providerId);
  };
  const tryAgain = () => {
    if (error?.during === "install") setup.install(providerId);
    else if (error?.during === "sign-in") signIn();
    else setup.recheck(providerId);
  };

  const primaryButton = (label: string, onClick: () => void, action: string) => (
    <Button
      variant="contained"
      disableElevation
      size="small"
      onClick={onClick}
      data-testid={`plan-${providerId}-${action}`}
      sx={primaryButtonStyles}
    >
      {label}
    </Button>
  );
  const cancelButton = (
    <Button size="small" onClick={() => setup.cancelSetup(providerId)}>
      {l10n("Common.Cancel", "Cancel")}
    </Button>
  );
  const checkAgainButton = (
    <Button
      size="small"
      onClick={() => setup.recheck(providerId)}
      data-testid={`plan-${providerId}-check-again`}
    >
      {l10n("AiImageEditor.Plan.CheckAgain", "Check again")}
    </Button>
  );
  const externalLink = (label: string, url: string) => (
    <Link
      component="button"
      type="button"
      variant="body2"
      onClick={() => onOpenExternalUrl(url)}
      sx={{ color: theme.colors.textSecondary, textDecorationColor: "currentColor" }}
    >
      {label}
    </Link>
  );
  const paragraph = (text: string) => (
    <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
      {text}
    </Typography>
  );
  const accountLines = describeAccount(l10n, status);
  const signedInAs = accountLines.length > 0 && (
    <Box data-testid={`plan-${providerId}-account`} sx={{ overflowWrap: "anywhere" }}>
      {accountLines.map((line) => (
        <Typography key={line} variant="body2" sx={{ color: theme.colors.textPrimary }}>
          {line}
        </Typography>
      ))}
    </Box>
  );

  const describeDownload = () => {
    if (!status.downloadedBytes) {
      return l10n("AiImageEditor.Plan.Installing", "Installing Antigravity…");
    }
    return l10n(
      "AiImageEditor.Plan.Downloaded",
      "Installing Antigravity… {0} MB downloaded",
      String(Math.round(status.downloadedBytes / 1_000_000)),
    );
  };

  const body = () => {
    switch (state) {
      case "checking":
        return paragraph(l10n("AiImageEditor.Plan.Checking", "Checking…"));

      case "not-installed":
        return isGoogle ? (
          <>
            {paragraph(
              l10n(
                "AiImageEditor.Plan.Google.WhatItIs",
                "This needs Antigravity, a program that Google supplies. You sign in to it with your own Google account, free or paid, and Google's terms apply: you must be 18 or older and in a country where Google offers it.",
              ),
            )}
            {paragraph(
              l10n(
                "AiImageEditor.Plan.Google.DataUse",
                "Google may use what you send, pictures included, to improve its products, unless you turn that off in Antigravity's own settings.",
              ),
            )}
            <Actions>
              {status.canInstall &&
                primaryButton(
                  l10n("AiImageEditor.Plan.DownloadAndInstall", "Download and install"),
                  () => setup.install(providerId),
                  "install",
                )}
              {externalLink(
                l10n("AiImageEditor.Plan.Google.Instructions", "Google's own instructions"),
                ANTIGRAVITY_INSTRUCTIONS_URL,
              )}
              {externalLink(
                l10n("AiImageEditor.Plan.Google.Terms", "Google's terms"),
                ANTIGRAVITY_TERMS_URL,
              )}
              {checkAgainButton}
            </Actions>
          </>
        ) : (
          <>
            {paragraph(
              l10n(
                "AiImageEditor.Plan.ChatGpt.WhatItIs",
                "This needs Codex, a program that OpenAI supplies, and a paid ChatGPT plan. Install Codex, then check again.",
              ),
            )}
            <Actions>
              {externalLink(
                l10n("AiImageEditor.Plan.ChatGpt.Instructions", "How to install Codex"),
                CODEX_INSTRUCTIONS_URL,
              )}
              {checkAgainButton}
            </Actions>
          </>
        );

      case "installing":
        return (
          <>
            {paragraph(describeDownload())}
            <LinearProgress sx={{ borderRadius: 999 }} />
            {Boolean(status.log?.length) && <FoldedDetails text={status.log!.join("\n")} />}
            <Actions>{cancelButton}</Actions>
          </>
        );

      case "signed-out":
        return (
          <>
            {paragraph(
              isGoogle
                ? l10n(
                    "AiImageEditor.Plan.Google.SignInNote",
                    "Antigravity is installed. Sign in with the Google account whose plan you want to use.",
                  )
                : l10n(
                    "AiImageEditor.Plan.ChatGpt.SignInNote",
                    "Codex is installed. Making images needs a paid ChatGPT plan.",
                  ),
            )}
            <Actions>
              {primaryButton(
                isGoogle
                  ? l10n("AiImageEditor.Plan.Google.SignIn", "Sign in with Google")
                  : l10n("AiImageEditor.Plan.ChatGpt.SignIn", "Sign in with ChatGPT"),
                signIn,
                "sign-in",
              )}
            </Actions>
          </>
        );

      case "signing-in":
        return (
          <>
            {paragraph(
              isGoogle
                ? l10n(
                    "AiImageEditor.Plan.Google.SigningIn",
                    "First, choose your Google account in your browser. Then go to the window named “Antigravity sign-in”, which may be behind this one. Type the number of your plan there and press Enter.",
                  )
                : l10n(
                    "AiImageEditor.Plan.ChatGpt.SigningIn",
                    "Finish signing in, in your browser. Then come back here.",
                  ),
            )}
            <Actions>
              {signInUrl &&
                primaryButton(
                  l10n("AiImageEditor.Plan.OpenSignInPage", "Open the sign-in page"),
                  () => onOpenExternalUrl(signInUrl),
                  "open-sign-in-page",
                )}
              {cancelButton}
            </Actions>
          </>
        );

      case "ready":
        return (
          <>
            {signedInAs}
            {status.usage?.map((limit, index) => (
              <UsageLimit key={index} limit={limit} />
            ))}
          </>
        );

      case "error":
        return (
          <>
            {signedInAs}
            <Typography variant="body2" role="alert" sx={{ color: kErrorTextColor }}>
              {error && describeSubscriptionError(l10n, providerId, error)}
            </Typography>
            {error?.details && <FoldedDetails text={error.details} />}
            <Actions>
              {primaryButton(
                l10n("AiImageEditor.Plan.TryAgain", "Try again"),
                tryAgain,
                "try-again",
              )}
              {isGoogle &&
                error?.during === "install" &&
                externalLink(
                  l10n("AiImageEditor.Plan.Google.Instructions", "Google's own instructions"),
                  ANTIGRAVITY_INSTRUCTIONS_URL,
                )}
            </Actions>
          </>
        );
    }
  };

  return <Stack spacing={1.5}>{body()}</Stack>;
};
