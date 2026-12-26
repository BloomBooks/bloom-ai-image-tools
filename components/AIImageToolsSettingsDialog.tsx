import React from "react";
import {
  Dialog,
  Divider,
  DialogTitle,
  DialogContent,
  DialogActions,
  IconButton,
  Typography,
  Stack,
  Box,
  Paper,
  Button,
  Alert,
} from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import { IMAGE_TOOLS_FS_IMAGES_DIR } from "../services/persistence/constants";
import openRouterIcon from "../assets/openrouter.svg";
import { Icon, Icons } from "./Icons";
import { OpenRouterConnect } from "./OpenRouterConnect";
import { ConnectionChoice, type ConnectionChoiceProps } from "./ConnectionChoice";
import { useBrandedDarkTheme } from "./materialUITheme";
import { theme as appTheme } from "../themes";
import { interpolateJsx, useL10n } from "../lib/localization";

interface OpenRouterSectionProps {
  isAuthenticated: boolean;
  isLoading: boolean;
  usingEnvKey: boolean;
  authMethod: "oauth" | "manual" | null;
  apiKeyPreview: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onProvideKey: (key: string) => void;
  onOpenExternalUrl: (url: string) => void;
  /** Look-around mode: the credential-setting UI is disabled. */
  playgroundMode?: boolean;
}

interface HistorySectionProps {
  isSupported: boolean;
  isLoading: boolean;
  isFolderPersistenceActive: boolean;
  directoryName: string | null;
  error: string | null;
  onEnableFolder: () => void;
  onDisableFolder: () => void;
}

interface AIImageToolsSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  openRouter: OpenRouterSectionProps;
  /** The choice between OpenRouter and the person's own plans. Omitted when the host cannot use
   *  plans, in which case there is only OpenRouter. */
  connections?: Omit<ConnectionChoiceProps, "onOpenExternalUrl">;
  /** History-storage section config. Omitted when the host (e.g. Bloom) supplies its
   *  own history mechanism, in which case the section is not shown at all. */
  history?: HistorySectionProps;
}

const folderPathFromName = (name: string | null) => {
  if (!name) {
    return null;
  }
  return `${name}/${IMAGE_TOOLS_FS_IMAGES_DIR}`;
};

// No frame: the cards of the connections are the only boxes in the dialog.
const sectionStyles = {
  border: "none",
  backgroundColor: "transparent",
  boxShadow: "none",
};

const primaryContainedButtonStyles = {
  borderRadius: 999,
  fontWeight: 600,
  px: 3,
  boxShadow: appTheme.colors.accentShadow,
  backgroundColor: appTheme.colors.accent,
  color: appTheme.colors.textOnAccent,
  "&:hover": {
    backgroundColor: appTheme.colors.accentHover,
    boxShadow: appTheme.colors.accentShadow,
  },
};

const dialogBackground = "#000";

export const AIImageToolsSettingsDialog: React.FC<AIImageToolsSettingsDialogProps> = ({
  isOpen,
  onClose,
  openRouter,
  connections,
  history,
}) => {
  const darkTheme = useBrandedDarkTheme();
  const l10n = useL10n();
  const folderPath = history ? folderPathFromName(history.directoryName) : null;
  const openRouterConnect = (
    <OpenRouterConnect
      isAuthenticated={openRouter.isAuthenticated}
      isLoading={openRouter.isLoading}
      usingEnvKey={openRouter.usingEnvKey}
      authMethod={openRouter.authMethod}
      apiKeyPreview={openRouter.apiKeyPreview}
      onConnect={openRouter.onConnect}
      onDisconnect={openRouter.onDisconnect}
      onProvideKey={openRouter.onProvideKey}
      onOpenExternalUrl={openRouter.onOpenExternalUrl}
      playgroundMode={openRouter.playgroundMode}
      isInConnectionCard={Boolean(connections)}
    />
  );
  const historyLoadingLabel = history?.isLoading
    ? l10n("AiImageEditor.Settings.Working", "Working...")
    : undefined;

  return (
    <ThemeProvider theme={darkTheme}>
      <Dialog
        open={isOpen}
        onClose={onClose}
        fullWidth
        maxWidth="md"
        aria-labelledby="ai-settings-title"
        PaperProps={{
          sx: {
            backgroundColor: dialogBackground,
            backgroundImage: "none",
            borderRadius: 3,
            color: appTheme.colors.textPrimary,
            // Narrow enough that the text fills the cards at a readable line length.
            maxWidth: 680,
          },
        }}
      >
        <DialogTitle
          id="ai-settings-title"
          component="div"
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            pr: 1,
            gap: 2,
            backgroundColor: dialogBackground,
          }}
        >
          <Stack direction="row" spacing={2} alignItems="center">
            <Icon path={Icons.Gear} width={20} height={20} />
            <Typography variant="h6" component="p" fontWeight={600}>
              {l10n("AiImageEditor.Settings.Title", "AI Image Tools settings")}
            </Typography>
          </Stack>
          <IconButton
            onClick={onClose}
            aria-label="Close settings dialog"
            size="small"
            sx={{
              color: appTheme.colors.textSecondary,
              "&:hover": {
                color: appTheme.colors.textPrimary,
                backgroundColor: "transparent",
              },
            }}
          >
            <Icon path={Icons.X} width={16} height={16} />
          </IconButton>
        </DialogTitle>

        <DialogContent
          dividers
          sx={{
            backgroundColor: dialogBackground,
          }}
        >
          <Stack spacing={3}>
            <Paper
              elevation={0}
              square
              sx={sectionStyles}
              aria-labelledby="openrouter-section-title"
            >
              <Stack spacing={2}>
                <Stack direction="row" spacing={2} alignItems="center">
                  {!connections && (
                    <Box
                      component="img"
                      src={openRouterIcon}
                      alt="OpenRouter"
                      sx={{ width: 24, height: 24 }}
                    />
                  )}
                  <Typography id="openrouter-section-title" variant="subtitle1" fontWeight={600}>
                    {l10n(
                      "AiImageEditor.Settings.ConnectionSection",
                      "Connection to AI Image Generators",
                    )}
                  </Typography>
                </Stack>

                {connections ? (
                  <ConnectionChoice
                    {...connections}
                    onOpenExternalUrl={openRouter.onOpenExternalUrl}
                    openRouter={openRouterConnect}
                  />
                ) : (
                  openRouterConnect
                )}
              </Stack>
            </Paper>

            {history && <Divider />}
            {history && (
              <Paper
                elevation={0}
                square
                sx={sectionStyles}
                aria-labelledby="history-section-title"
              >
                <Stack spacing={2}>
                  <Stack direction="row" spacing={2} alignItems="flex-start">
                    <Icon path={Icons.History} width={20} height={20} />
                    <Box>
                      <Typography id="history-section-title" variant="subtitle1" fontWeight={600}>
                        History storage
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Link a folder on your computer to save your full history.
                      </Typography>
                    </Box>
                  </Stack>

                  {!history.isSupported && (
                    <Alert
                      severity="warning"
                      icon={
                        <Box component="span" sx={{ display: "inline-flex" }}>
                          <Icon path={Icons.AlertTriangle} width={20} height={20} />
                        </Box>
                      }
                    >
                      <Typography variant="body2" fontWeight={600}>
                        Local folders need Chromium-based browsers
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Try Chrome, Edge, Arc, or another Chromium browser to unlock folder-backed
                        history.
                      </Typography>
                    </Alert>
                  )}

                  {history.isFolderPersistenceActive ? (
                    <Box>
                      <Typography variant="body2" color="text.secondary">
                        {interpolateJsx("Images are written to {0}.", [
                          <Box
                            key="folder"
                            component="span"
                            sx={{ fontFamily: "monospace", fontSize: "0.85rem" }}
                          >
                            {folderPath || "your folder"}
                          </Box>,
                        ])}
                      </Typography>
                      <Stack direction="row" spacing={2} sx={{ mt: 2 }}>
                        <Button
                          variant="contained"
                          color="primary"
                          onClick={() => history.onDisableFolder()}
                          disabled={history.isLoading}
                          sx={{
                            borderRadius: 999,
                            fontWeight: 600,
                            px: 3,
                            backgroundColor: appTheme.colors.surfaceAlt,
                            color: appTheme.colors.textPrimary,
                            "&:hover": {
                              backgroundColor: appTheme.colors.surface,
                            },
                          }}
                        >
                          {historyLoadingLabel || "Stop storing history in folder"}
                        </Button>
                      </Stack>
                    </Box>
                  ) : (
                    <Button
                      variant="contained"
                      color="primary"
                      onClick={() => history.onEnableFolder()}
                      disabled={history.isLoading || !history.isSupported}
                      sx={{
                        ...primaryContainedButtonStyles,
                        alignSelf: "flex-start",
                      }}
                    >
                      {historyLoadingLabel ||
                        l10n("AiImageEditor.Settings.ChooseFolder", "Choose folder")}
                    </Button>
                  )}

                  {history.error && (
                    <Alert severity="error" sx={{ mt: 1 }}>
                      {history.error}
                    </Alert>
                  )}
                </Stack>
              </Paper>
            )}
          </Stack>
        </DialogContent>

        <DialogActions
          sx={{
            px: 3,
            py: 2,
            backgroundColor: dialogBackground,
          }}
        >
          <Button onClick={onClose} color="primary">
            {l10n("Common.Close", "Close")}
          </Button>
        </DialogActions>
      </Dialog>
    </ThemeProvider>
  );
};
