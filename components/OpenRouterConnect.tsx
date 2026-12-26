import React, { useEffect, useState } from "react";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { theme } from "../themes";
import { fetchOpenRouterKeyStatus } from "../lib/openRouterKeyStatus";
import { LOOK_AROUND_MODE_MESSAGE, LOOK_AROUND_MODE_MESSAGE_ID } from "../lib/lookAroundMode";
import { useL10n } from "../lib/localization";
import { kPrimaryButtonStyles } from "./materialUITheme";
import { NoSpendingLimitWarning } from "./NoSpendingLimitWarning";

// NOTE: We previously also supported connecting to OpenRouter via OAuth login.
// That option has been removed from the UI (the underlying OAuth code in
// lib/openRouterOAuth.ts is retained in case we bring it back). This component
// now only handles the API-key connection.

interface OpenRouterConnectProps {
  // Retained for compatibility with the settings dialog's prop shape (and to
  // make re-enabling OAuth login easier later); not all are used here.
  isAuthenticated?: boolean;
  isLoading?: boolean;
  usingEnvKey: boolean;
  authMethod?: "oauth" | "manual" | null;
  apiKeyPreview: string | null;
  onConnect?: () => void;
  onDisconnect: () => void;
  onProvideKey: (key: string) => void;
  onOpenExternalUrl: (url: string) => void;
  /** When true, the AI image generators cannot be used at
   *  all, so the OpenRouter credential controls are disabled. */
  playgroundMode?: boolean;
  /** Shown inside a card that names OpenRouter and has a radio button of its own
   *  (ConnectionChoice), so this adds none. */
  isInConnectionCard?: boolean;
}

export function OpenRouterConnect({
  usingEnvKey,
  apiKeyPreview,
  onDisconnect,
  onProvideKey,
  onOpenExternalUrl,
  playgroundMode = false,
  isInConnectionCard = false,
}: OpenRouterConnectProps) {
  const l10n = useL10n();
  const keyInputId = React.useId();
  const [keyValue, setKeyValue] = useState(() => apiKeyPreview || "");
  const [testState, setTestState] = useState<"idle" | "testing" | "success" | "error">("idle");
  const [testMessage, setTestMessage] = useState("");
  // True when the last successful test found the key has no per-key spending limit set.
  const [keyHasNoLimit, setKeyHasNoLimit] = useState(false);

  useEffect(() => {
    setKeyValue(apiKeyPreview ?? "");
    setTestState("idle");
    setTestMessage("");
    setKeyHasNoLimit(false);
  }, [apiKeyPreview]);

  const hasManualKey = Boolean(apiKeyPreview) && !usingEnvKey;
  const hasApiKey = usingEnvKey || hasManualKey;
  // The key is taken when the field loses the focus, which happens while the mouse goes down on a
  // button. What depends on there being a key follows the typing instead, so that nothing moves
  // the button away before the mouse comes up, which would lose the click.
  const hasKeyOrText = hasApiKey || Boolean(keyValue.trim());

  const handleDisconnect = () => {
    onDisconnect();
    setKeyValue("");
  };

  const takePastedKey = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setKeyValue(trimmed);
    setTestState("idle");
    setTestMessage("");
    setKeyHasNoLimit(false);
    onProvideKey(trimmed);
  };

  const handlePasteButton = async () => {
    if (playgroundMode) return;
    try {
      takePastedKey(await navigator.clipboard.readText());
    } catch {
      // Clipboard access was denied or unavailable — let user type manually
    }
  };

  const handleTestKey = async () => {
    const key = keyValue.trim();
    if (!key) return;
    setTestState("testing");
    setTestMessage("");
    setKeyHasNoLimit(false);
    try {
      const status = await fetchOpenRouterKeyStatus(key);
      const remaining = status.limitRemaining ?? status.accountRemainingCredits;
      // Two whole sentences rather than one with a fragment slotted in: where the
      // amount falls in the sentence, and whether it needs a comma, is the
      // translator's to decide.
      const balance =
        remaining === null
          ? null
          : new Intl.NumberFormat("en-US", {
              style: "currency",
              currency: "USD",
              currencyDisplay: "symbol",
            }).format(remaining);
      setTestState("success");
      setTestMessage(
        balance === null
          ? l10n("AiImageEditor.OpenRouter.KeyVerified", "Key verified")
          : `Key verified, ${balance} available`,
      );
      // A null limit means there's no per-key spending cap; warn so the user can set one.
      setKeyHasNoLimit(status.limit === null);
    } catch (err) {
      setTestState("error");
      setTestMessage(
        err instanceof Error
          ? err.message
          : l10n("AiImageEditor.OpenRouter.KeyVerificationFailed", "Key verification failed"),
      );
    }
  };

  const handleKeyBlur = () => {
    if (usingEnvKey || playgroundMode) {
      return;
    }
    const trimmed = keyValue.trim();
    if (!trimmed) {
      handleDisconnect();
      return;
    }
    const previewTrimmed = (apiKeyPreview ?? "").trim();
    if (trimmed !== previewTrimmed) {
      onProvideKey(trimmed);
    }
    if (trimmed !== keyValue) {
      setKeyValue(trimmed);
    }
  };

  return (
    <Stack
      component="fieldset"
      spacing={2}
      aria-label="OpenRouter connection"
      sx={{ border: "none", p: 0, m: 0, minInlineSize: 0 }}
    >
      {!hasKeyOrText && (
        <Typography variant="body2" sx={{ color: theme.colors.textSecondary }}>
          {l10n(
            "AiImageEditor.OpenRouter.CreditsExplanation",
            "OpenRouter credits are how you pre-pay for use of the AI Image Tools from Google and others. Once you have an OpenRouter account, paste in an API key below.",
          )}
        </Typography>
      )}

      {playgroundMode && (
        <Typography variant="body2" sx={{ color: theme.colors.textSecondary, fontStyle: "italic" }}>
          {l10n(LOOK_AROUND_MODE_MESSAGE_ID, LOOK_AROUND_MODE_MESSAGE)}
        </Typography>
      )}

      <Box
        sx={{
          borderRadius: 3,
          p: isInConnectionCard ? 0 : 2.5,
          backgroundColor: isInConnectionCard ? "transparent" : theme.colors.surface,
        }}
      >
        <Typography
          component="label"
          htmlFor={keyInputId}
          variant={isInConnectionCard ? "body2" : "body1"}
          sx={{ display: "block", mb: 1, fontWeight: 600, color: theme.colors.textPrimary }}
        >
          {hasApiKey
            ? l10n("AiImageEditor.OpenRouter.ConnectedWithKey", "Connected with OpenRouter API key")
            : l10n("AiImageEditor.OpenRouter.ConnectWithKey", "Connect with OpenRouter API key")}
        </Typography>
        <Stack spacing={1.5}>
          <TextField
            id={keyInputId}
            type="text"
            data-testid="openrouter-api-key-input"
            value={keyValue}
            onChange={(e) => {
              setKeyValue(e.target.value);
              setTestState("idle");
              setTestMessage("");
              setKeyHasNoLimit(false);
            }}
            onPaste={(e) => {
              // A key pasted into the empty field is whole, so there is no need to wait for blur.
              if (keyValue) return;
              e.preventDefault();
              takePastedKey(e.clipboardData.getData("text"));
            }}
            onBlur={handleKeyBlur}
            placeholder={l10n(
              "AiImageEditor.OpenRouter.PasteKeyPlaceholder",
              "Paste OpenRouter key",
            )}
            disabled={usingEnvKey || playgroundMode}
            size="small"
            fullWidth
            sx={{
              minWidth: 220,
              "& input::placeholder": { color: theme.colors.textMuted, opacity: 1 },
            }}
            InputProps={{
              endAdornment: !usingEnvKey && !keyValue && !playgroundMode && (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    onClick={handlePasteButton}
                    aria-label="Paste API key"
                    edge="end"
                    sx={{
                      color: theme.colors.textSecondary,
                      "&:hover": { color: theme.colors.textPrimary },
                    }}
                  >
                    <ContentPasteIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ),
            }}
          />
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            {hasKeyOrText && (
              <Button
                type="button"
                data-testid="openrouter-test-key"
                onClick={handleTestKey}
                disabled={testState === "testing"}
                variant="contained"
                disableElevation
                size="small"
                startIcon={testState === "testing" ? <CircularProgress size={14} /> : undefined}
                sx={{ ...kPrimaryButtonStyles, opacity: testState === "testing" ? 0.6 : 1 }}
              >
                {testState === "testing"
                  ? l10n("AiImageEditor.OpenRouter.Testing", "Testing…")
                  : l10n("AiImageEditor.OpenRouter.TestKey", "Test the Key")}
              </Button>
            )}
            {hasKeyOrText && !usingEnvKey && (
              <Button
                type="button"
                data-testid="openrouter-clear-key"
                // Keeps the focus in the field. Losing it would first take a typed key, which also
                // makes OpenRouter the connection in use.
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleDisconnect}
                disabled={playgroundMode}
                variant="outlined"
                size="small"
                sx={{
                  opacity: playgroundMode ? 0.5 : 1,
                  color: theme.colors.textPrimary,
                  borderColor: theme.colors.border,
                }}
              >
                {l10n("AiImageEditor.OpenRouter.ForgetKey", "Forget Key")}
              </Button>
            )}
          </Stack>

          {testState !== "idle" && testMessage && (
            <Stack direction="row" spacing={1} role="status">
              {testState === "success" ? (
                <CheckCircleIcon fontSize="small" sx={{ color: theme.colors.success }} />
              ) : (
                <ErrorOutlineIcon fontSize="small" sx={{ color: theme.colors.dangerText }} />
              )}
              <Typography
                variant="body2"
                sx={{
                  color:
                    testState === "success" ? theme.colors.textPrimary : theme.colors.dangerText,
                  overflowWrap: "anywhere",
                }}
              >
                {testMessage}
              </Typography>
            </Stack>
          )}

          {testState === "success" && keyHasNoLimit && (
            <NoSpendingLimitWarning onOpenExternalUrl={onOpenExternalUrl} />
          )}
        </Stack>
      </Box>
    </Stack>
  );
}
