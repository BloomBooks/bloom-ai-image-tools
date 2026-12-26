/**
 * BloomHostHarness — a *fake* Bloom host for running the embedded editor standalone.
 * =================================================================================
 *
 * Reached via `?mode=bloom-harness` (see App.tsx). There is no real Bloom here: this
 * component stands in for everything the C# host + overlay JS would normally provide,
 * so we can develop and e2e-test the Bloom integration in a plain browser.
 *
 * It builds a `createHarnessBloomHostBridge` (in-memory files, synchronous init) seeded
 * with a realistic `init` payload — a sample book, whole-book images including an empty
 * placeholder slot, and an enumerated history folder (with one sidecar-less "orphan" to
 * exercise recovery) — then renders <BloomHostedImageEditor> around it. The on-screen panel
 * surfaces what a real host would receive: the commit payload, ready-call count, and
 * cancel state, which the Playwright specs assert against (tests/bloom-host-harness.spec.ts).
 *
 * The `?seed=` query selects alternate starting states (current-result, stale-reopen)
 * to test load/rehydration edge cases.
 */
import React from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import type { ISubscriptionHost } from "../lib/subscriptionHost";
import retroFuturism from "../assets/art-styles/retro-futurism.png";
import watercolorDream from "../assets/art-styles/watercolor-dream.png";
import paperCutCollage from "../assets/art-styles/paper-cut-collage.png";
import cleanLineArt from "../assets/art-styles/clean-line-art.png";
import {
  IBloomCommitReplacement,
  IBloomHostHistoryImage,
  createHarnessBloomHostBridge,
} from "../services/host/BloomHostBridge";
import { ImageCredits, PersistedImageToolsState } from "../types";
import { BloomHostedImageEditor } from "./BloomHostedImageEditor";
import { theme } from "../themes";

const HARNESS_BOOK_ID = "sample-book";

// A deliberately unreachable httpBase. The harness bridge serves all file I/O from an
// in-memory Map and opens external URLs in a real tab, so it never fetches this. The
// only consumer of `httpBase` is the host-OAuth flow, which fundamentally needs a real
// Bloom server and so isn't exercised here. We do NOT hard-code Bloom's real port
// (8089 is only its default; the live port is whatever Bloom bound and is supplied via
// `init`) — using `.invalid` makes it obvious this value is a stand-in, not an endpoint.
const HARNESS_UNUSED_HTTP_BASE = "https://bloom-host.invalid/bloom/api/aiImageEditor";
const SEEDED_RESULT_HISTORY_ID = "history-seeded-result-1";

// IP credits for some book-image slots (others deliberately have none).
const HARNESS_BOOK_IMAGE_CREDITS: Record<string, ImageCredits> = {
  "book-image-1": {
    copyrightNotice: "Copyright © 2020, Acme Art Collective",
    creator: "Ada Artist",
    licenseUrl: "http://creativecommons.org/licenses/by/4.0/",
    // A CC license with license notes as well as its URL, the case that has to survive
    // being carried through an edit chain (Bloom's BL-16603).
    licenseRightsStatement: "Not to be used in advertising.",
    attributionUrl: "https://acme-art.invalid/retro-futurism",
    collectionName: "Acme Art Collective",
    collectionUri: "https://acme-art.invalid",
  },
  "book-image-3": {
    copyrightNotice: "Copyright © 2018, Paper Cut Press",
    creator: "Pat Papercut",
    licenseUrl: "http://creativecommons.org/licenses/by-nc/3.0/",
  },
};

// Resolutions a real Bloom would compute for some slots from the size their
// image container occupies on the page (see IBloomHostBookImage.suggestedTarget).
// Slots absent from this map deliberately have none, so the harness exercises
// both the "Auto" and the no-Auto paths of the Size selector.
const HARNESS_BOOK_IMAGE_SUGGESTED_TARGETS: Record<
  string,
  { width: number; height: number; memo?: string }
> = {
  "book-image-1": {
    width: 1417,
    height: 945,
    memo: "Upscale the existing 600 x 400 image to 1417 x 945 in order to supply 300 dpi for this 120mm x 80mm image container.",
  },
  "book-image-3": {
    width: 1063,
    height: 1417,
    memo: "Upscale the existing 492 x 700 image to 1063 x 1417 in order to supply 300 dpi for this 90mm x 120mm image container.",
  },
};

// Default harness history: the host enumerates `.ai-image-editor/history/` and
// supplies each image with its `<id>.json` sidecar — except the last entry, an
// "orphan" dropped in by hand with no sidecar, which is still recovered.
const DEMO_HISTORY: IBloomHostHistoryImage[] = [
  {
    id: "history-edit-1",
    url: paperCutCollage,
    metadata: {
      id: "history-edit-1",
      parentId: null,
      toolId: "edit-image",
      parameters: { prompt: "Make it papercut" },
      durationMs: 1200,
      cost: 0.01,
      model: "google/gemini-2.5-flash-image",
      timestamp: 1000,
      promptUsed: "Make it papercut",
      sourceSummary: { kind: "text", text: "Papercut edit" },
      origin: "generated",
    },
  },
  {
    id: "history-edit-2",
    url: cleanLineArt,
    metadata: {
      id: "history-edit-2",
      parentId: "history-edit-1",
      toolId: "edit-image",
      parameters: { prompt: "Clean line art" },
      durationMs: 1500,
      cost: 0.01,
      model: "google/gemini-2.5-flash-image",
      timestamp: 2000,
      promptUsed: "Clean line art",
      sourceSummary: { kind: "text", text: "Line art edit" },
      isStarred: true,
      origin: "generated",
      // Credits carried from an edited source image, persisted in the sidecar.
      credits: {
        copyrightNotice: "Copyright © 2015, History House",
        creator: "Hana History",
        licenseUrl: "http://creativecommons.org/licenses/by-sa/4.0/",
      },
    },
  },
  // Orphan: present in the folder, no sidecar.
  { id: "history-orphan-1", url: watercolorDream },
];

// A single enumerated history image that is the current result, assigned to
// book-image-1. The host supplies the bytes by URL + a sidecar.
const seededResultHistoryImage = (resultUrl: string): IBloomHostHistoryImage => ({
  id: SEEDED_RESULT_HISTORY_ID,
  url: resultUrl,
  metadata: {
    id: SEEDED_RESULT_HISTORY_ID,
    parentId: null,
    incomingSlotId: "book-image-1",
    toolId: "edit-image",
    parameters: {},
    durationMs: 0,
    cost: 0,
    model: "manual",
    timestamp: 1,
    promptUsed: "",
    sourceSummary: null,
    origin: "generated",
  },
});

// UI-only state.json that points the result pane at the seeded result. History
// itself now comes from the enumerated folder, not from state.json.
const createSeededResultUiState = (): PersistedImageToolsState => ({
  version: 1,
  appState: {
    targetImageId: null,
    referenceImageIds: [],
    rightPanelImageId: SEEDED_RESULT_HISTORY_ID,
    history: [],
  },
  replacementImageIdByIncomingId: {},
  paramsByTool: {},
  activeToolId: null,
  auth: {
    apiKey: null,
    authMethod: null,
  },
  thumbnailStrips: {
    activeStripId: "bookImages",
    pinnedStripIds: [],
    itemIdsByStrip: {
      history: [],
      characters: [],
      starred: [],
      reference: [],
      bookImages: [],
    },
  },
});

// Simulates relaunching after a prior session: a stale book-image record for
// book-image-1 (an old image) and a replacement assignment are persisted. On
// load the host should refresh book-image-1 to the *current* init image and start
// with empty replacement slots.
const createStaleReopenState = (): PersistedImageToolsState => ({
  version: 1,
  appState: {
    targetImageId: null,
    referenceImageIds: [],
    rightPanelImageId: null,
    history: [
      {
        id: SEEDED_RESULT_HISTORY_ID,
        parentId: null,
        incomingSlotId: "book-image-1",
        imageData: watercolorDream,
        imageFileName: null,
        toolId: "edit-image",
        parameters: {},
        sourceStyleId: null,
        durationMs: 0,
        cost: 0,
        model: "manual",
        timestamp: 1,
        promptUsed: "",
        sourceSummary: null,
        resolution: undefined,
        isStarred: false,
        origin: "generated",
      },
      {
        // Stale "current" book image persisted under book-image-1's slot id; the
        // init supplies retroFuturism for that slot, which should win.
        id: "book-image-1",
        parentId: null,
        incomingSlotId: undefined,
        imageData: paperCutCollage,
        imageFileName: null,
        toolId: "bookImages",
        parameters: {},
        sourceStyleId: null,
        durationMs: 0,
        cost: 0,
        model: "",
        timestamp: 0,
        promptUsed: "Book Image",
        sourceSummary: { kind: "bookImage" },
        resolution: undefined,
        isStarred: false,
        origin: "bookImages",
      },
    ],
  },
  replacementImageIdByIncomingId: { "book-image-1": SEEDED_RESULT_HISTORY_ID },
  paramsByTool: {},
  activeToolId: null,
  auth: { apiKey: null, authMethod: null },
  thumbnailStrips: {
    activeStripId: "bookImages",
    pinnedStripIds: [],
    itemIdsByStrip: {
      history: [SEEDED_RESULT_HISTORY_ID],
      characters: [],
      starred: [],
      reference: [],
      bookImages: ["book-image-1", "book-image-2", "book-image-3", "book-image-4", "book-image-5"],
    },
  },
});

export const BloomHostHarness: React.FC<{ subscriptionHost?: ISubscriptionHost | null }> = ({
  subscriptionHost,
}) => {
  const [commitPayload, setCommitPayload] = React.useState<IBloomCommitReplacement[]>([]);
  const [wasCancelled, setWasCancelled] = React.useState(false);
  const [readyCount, setReadyCount] = React.useState(0);
  const requestCloseListenersRef = React.useRef<Array<() => void>>([]);
  const seedMode =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("seed") : null;
  // The harness plays a developer-mode Bloom by default (the e2e specs lean on
  // the free dummy model); `?devtools=off` simulates a normal end-user Bloom.
  const showDeveloperTools =
    typeof window === "undefined" ||
    new URLSearchParams(window.location.search).get("devtools") !== "off";
  // `?playground=on` plays a Bloom whose subscription does not cover AI image editing.
  const playgroundMode =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("playground") === "on";
  const initialFiles = React.useMemo(() => {
    if (seedMode === "current-result") {
      return { "state.json": JSON.stringify(createSeededResultUiState()) };
    }
    if (seedMode === "stale-reopen") {
      return { "state.json": JSON.stringify(createStaleReopenState()) };
    }
    return undefined;
  }, [seedMode]);

  const historyImages = React.useMemo<IBloomHostHistoryImage[]>(() => {
    if (seedMode === "current-result") {
      return [seededResultHistoryImage(retroFuturism)];
    }
    return DEMO_HISTORY;
  }, [seedMode]);

  const bridge = React.useMemo(
    () =>
      createHarnessBloomHostBridge({
        initPayload: {
          book: { id: HARNESS_BOOK_ID, title: "Harness Book" },
          bookImages: [
            ...[retroFuturism, watercolorDream, paperCutCollage, cleanLineArt].map(
              (src, index) => ({
                id: `book-image-${index + 1}`,
                src,
                pageLabel: `Page ${index + 1}`,
                // Some slots carry IP credits (as a real book would), others
                // don't — the specs assert both cases round-trip on commit.
                credits: HARNESS_BOOK_IMAGE_CREDITS[`book-image-${index + 1}`] ?? null,
                suggestedTarget:
                  HARNESS_BOOK_IMAGE_SUGGESTED_TARGETS[`book-image-${index + 1}`] ?? null,
              }),
            ),
            // Two empty placeholder slots on ONE page: the editor shows its own
            // placeholder graphic rather than trying to load the book's
            // placeHolder.png, and the two are told apart only by their labels.
            {
              id: "book-image-5",
              src: "https://bloom-book.invalid/placeHolder.png",
              pageLabel: "Page 5 - Canvas Background",
              isPlaceholder: true,
            },
            {
              id: "book-image-6",
              src: "https://bloom-book.invalid/placeHolder.png",
              pageLabel: "Page 5 - Image 1",
              isPlaceholder: true,
            },
          ],
          // The host enumerates `.ai-image-editor/history/` and supplies the list;
          // see DEMO_HISTORY (includes an unsidecar'd orphan to exercise recovery).
          history: historyImages,
          references: [],
          apiKey: "",
          httpBase: HARNESS_UNUSED_HTTP_BASE,
          sessionToken: "harness-session",
          // Simulate launching on a specific image: it should land in "Image to Edit".
          // `?seed=empty-slot` launches on the EMPTY slot instead, as Bloom does when
          // the user picks "Edit with AI..." on an image placeholder: nothing goes into
          // "Image to Edit" and the editor opens on "Create an Image".
          selectedBookImageId: seedMode === "empty-slot" ? "book-image-5" : "book-image-3",
          showDeveloperTools,
          playgroundMode,
        },
        initialFiles,
        onCommit(replacements) {
          setCommitPayload(replacements);
          setWasCancelled(false);
        },
        onCancel() {
          setWasCancelled(true);
        },
        onReady() {
          setReadyCount((count) => count + 1);
        },
      }),
    [initialFiles, historyImages, showDeveloperTools, playgroundMode, seedMode],
  );

  React.useEffect(() => {
    const unsubscribe = bridge.onRequestClose(() => {
      requestCloseListenersRef.current.forEach((listener) => listener());
    });
    return unsubscribe;
  }, [bridge]);

  // The panel sits on top of the editor's own header and sidebar, so it stays
  // shut until asked for: open, it is an opaque card; shut, it is one small
  // chip in the corner. Its readouts stay mounted either way, since the specs
  // read their text without opening anything.
  const [isPanelOpen, setIsPanelOpen] = React.useState(false);

  const readouts = (
    <>
      <Typography
        data-testid="bloom-harness-ready-count"
        variant="caption"
        sx={{ color: theme.colors.textPrimary }}
      >
        ready calls: {readyCount}
      </Typography>
      <Typography
        data-testid="bloom-harness-cancelled"
        variant="caption"
        sx={{ color: theme.colors.textPrimary }}
      >
        cancelled: {wasCancelled ? "yes" : "no"}
      </Typography>
      <Box
        data-testid="bloom-harness-commit-payload"
        sx={{
          p: 1.5,
          borderRadius: 2,
          maxHeight: 220,
          overflow: "auto",
          backgroundColor: "rgba(15, 23, 42, 0.9)",
          color: "#fff",
          fontSize: 12,
          whiteSpace: "pre-wrap",
          fontFamily: "monospace",
        }}
      >
        {JSON.stringify(commitPayload, null, 2)}
      </Box>
    </>
  );

  return (
    <Box sx={{ backgroundColor: theme.colors.appBackground, minHeight: "100vh" }}>
      <Box
        sx={{
          position: "fixed",
          left: 0,
          top: 0,
          zIndex: 1300,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          gap: 1,
          maxWidth: 380,
          // Never steal a click meant for the app underneath; the panel's own
          // controls opt back in.
          pointerEvents: "none",
        }}
      >
        <Button
          data-testid="bloom-harness-panel-toggle"
          size="small"
          onClick={() => setIsPanelOpen((open) => !open)}
          sx={{
            pointerEvents: "auto",
            minWidth: 0,
            padding: "1px 8px",
            fontSize: 11,
            lineHeight: 1.6,
            textTransform: "none",
            color: theme.colors.textMuted,
            backgroundColor: "rgba(15, 23, 42, 0.85)",
            borderBottomLeftRadius: 0,
            borderTopLeftRadius: 0,
            borderTopRightRadius: 0,
            opacity: isPanelOpen ? 1 : 0.55,
            "&:hover": { opacity: 1, color: theme.colors.textPrimary },
          }}
        >
          {isPanelOpen ? "hide fake-Bloom panel" : "fake Bloom"}
        </Button>
        {isPanelOpen ? (
          <Box
            sx={{
              pointerEvents: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 1,
              m: 1,
              p: 1.5,
              borderRadius: 2,
              border: `1px solid ${theme.colors.border}`,
              backgroundColor: theme.colors.surface,
              boxShadow: theme.colors.panelShadow,
            }}
          >
            <Stack direction="row" spacing={1}>
              <Button
                data-testid="bloom-harness-request-close"
                size="small"
                variant="outlined"
                onClick={() => bridge.cancel()}
              >
                Request Close
              </Button>
              <Button
                data-testid="bloom-harness-reset-state"
                size="small"
                variant="outlined"
                onClick={() => void bridge.clearAllFiles()}
              >
                Reset Host Files
              </Button>
            </Stack>
            {readouts}
          </Box>
        ) : (
          // Shut: kept in the DOM (the specs read the commit payload without
          // opening the panel) but clipped to nothing on screen.
          <Box
            sx={{
              position: "absolute",
              width: 1,
              height: 1,
              overflow: "hidden",
              clipPath: "inset(50%)",
            }}
          >
            {readouts}
          </Box>
        )}
      </Box>
      <BloomHostedImageEditor bridge={bridge} subscriptionHost={subscriptionHost} />
    </Box>
  );
};
