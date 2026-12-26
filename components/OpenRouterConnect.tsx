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
import { kErrorTextColor } from "./materialUITheme";
import { NoSpendingLimitWarning } from "./NoSpendingLimitWarning";

// NOTE: We previously also supported connecting to OpenRouter via OAuth login.
// That option has been removed from the UI (the underlying OAuth code in
// lib/openRouterOAuth.ts is retained in case we bring it back). This component
// now only handles the API-key connection.

type ConnectionMode = "disconnected" | "apiKey";

type OptionText = { active: string; inactive: string };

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
  const keyLabelId = React.useId();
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
  const hasEnvKey = usingEnvKey;
  const hasApiKey = hasEnvKey || hasManualKey;

  const connectionMode: ConnectionMode = hasApiKey ? "apiKey" : "disconnected";

  const handleDisconnect = () => {
    onDisconnect();
    setKeyValue("");
  };

  const handlePaste = async () => {
    if (playgroundMode) return;
    try {
      const text = await navigator.clipboard.readText();
      const trimmed = text.trim();
      if (trimmed) {
        setKeyValue(trimmed);
        setTestState("idle");
        setTestMessage("");
        setKeyHasNoLimit(false);
        onProvideKey(trimmed);
      }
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

  const visuallyHiddenStyles: React.CSSProperties = {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    border: 0,
  };

  const renderOptionCard = (
    value: ConnectionMode,
    labels: OptionText,
    content: React.ReactNode,
    testId: string,
    containerStyle: React.CSSProperties = {},
  ) => (
    <Box
      key={value}
      sx={{
        borderRadius: 3,
        p: isInConnectionCard ? 0 : 2.5,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        backgroundColor: isInConnectionCard
          ? "transparent"
          : connectionMode === value
            ? theme.colors.surfaceAlt
            : theme.colors.surface,
        ...containerStyle,
      }}
    >
      <Stack direction="row" spacing={2} alignItems="flex-start" useFlexGap>
        {!isInConnectionCard && (
          <input
            type="radio"
            name="openrouter-connection-mode"
            id={`openrouter-${value}`}
            checked={connectionMode === value}
            readOnly
            data-testid={testId}
            style={{ ...visuallyHiddenStyles, accentColor: theme.colors.accent }}
          />
        )}
        <Box>
          <Typography
            id={keyLabelId}
            variant={isInConnectionCard ? "body2" : "body1"}
            {...(isInConnectionCard
              ? {}
              : { component: "label" as const, htmlFor: `openrouter-${value}` })}
            sx={{
              fontWeight: 600,
              color: theme.colors.textPrimary,
              display: "block",
            }}
          >
            {connectionMode === value ? labels.active : labels.inactive}
          </Typography>
        </Box>
      </Stack>
      <Box sx={{ fontSize: "0.9rem", color: theme.colors.textPrimary }}>{content}</Box>
    </Box>
  );

  return (
    <Stack
      component="fieldset"
      spacing={2}
      aria-label="OpenRouter connection"
      sx={{ border: "none", p: 0, m: 0, minInlineSize: 0 }}
    >
      {!hasApiKey && (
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

      {renderOptionCard(
        "apiKey",
        {
          active: l10n(
            "AiImageEditor.OpenRouter.ConnectedWithKey",
            "Connected with OpenRouter API key",
          ),
          inactive: l10n(
            "AiImageEditor.OpenRouter.ConnectWithKey",
            "Connect with OpenRouter API key",
          ),
        },
        <Stack spacing={1.5}>
          <TextField
            type="text"
            data-testid="openrouter-api-key-input"
            value={keyValue}
            onChange={(e) => {
              setKeyValue(e.target.value);
              setTestState("idle");
              setTestMessage("");
              setKeyHasNoLimit(false);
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
            inputProps={{ "aria-labelledby": keyLabelId }}
            InputProps={{
              endAdornment: !usingEnvKey && !keyValue && !playgroundMode && (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    onClick={handlePaste}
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
            {(hasManualKey || hasEnvKey || Boolean(keyValue.trim())) && (
              <Button
                type="button"
                data-testid="openrouter-test-key"
                onClick={handleTestKey}
                disabled={testState === "testing"}
                variant="contained"
                disableElevation
                size="small"
                startIcon={testState === "testing" ? <CircularProgress size={14} /> : undefined}
                sx={{
                  fontWeight: 600,
                  px: 3,
                  backgroundColor: theme.colors.accent,
                  color: theme.colors.textOnAccent,
                  opacity: testState === "testing" ? 0.6 : 1,
                  "&:hover": { backgroundColor: theme.colors.accent, opacity: 0.9 },
                }}
              >
                {testState === "testing"
                  ? l10n("AiImageEditor.OpenRouter.Testing", "Testing…")
                  : l10n("AiImageEditor.OpenRouter.TestKey", "Test the Key")}
              </Button>
            )}
            {hasManualKey && !usingEnvKey && (
              <Button
                type="button"
                data-testid="openrouter-clear-key"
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
                <ErrorOutlineIcon fontSize="small" sx={{ color: kErrorTextColor }} />
              )}
              <Typography
                variant="body2"
                sx={{
                  color: testState === "success" ? theme.colors.textPrimary : kErrorTextColor,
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
        </Stack>,
        "openrouter-option-api-key",
      )}
    </Stack>
  );
}
