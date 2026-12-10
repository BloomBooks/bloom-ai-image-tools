// The Model Evals Manager: edit tests/model-evals/cases.json, start runs, and
// rate their results. Dev-only; see server/plugin.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alert, Box, CssBaseline, Tab, Tabs, Typography } from "@mui/material";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { darkTheme } from "../../../components/materialUITheme";
import { api, type CasesResponse } from "./client/api";
import { CasesTab, type CaseChoice, type CasePane } from "./client/CasesTab";
import { RunsTab } from "./client/RunsTab";
import { ModelsByToolTab } from "./client/ModelsByToolTab";
import { validateCases, type EvalCase } from "./shared/caseModel";
import { TOOLS } from "../../../components/tools/tools-registry";
import {
  closingCouldLoseEdits,
  createAutosaver,
  type Autosaver,
  type AutosaveState,
} from "./client/autosave";

// The app's dark theme leaves icon buttons dark grey, which this page's dark
// background swallows.
const managerTheme = createTheme(darkTheme, {
  components: {
    MuiIconButton: { styleOverrides: { root: { color: "#c8c8c8" } } },
    MuiToggleButton: { styleOverrides: { root: { color: "#c8c8c8" } } },
  },
});

type TabId = "cases" | "runs" | "models";

const tabFromHash = (): TabId => {
  const tab = window.location.hash.replace(/^#/, "").split("/")[0];
  return tab === "runs" || tab === "models" ? tab : "cases";
};

const App = () => {
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const [loaded, setLoaded] = useState<CasesResponse | null>(null);
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The Cases tab's chosen case, its pane and its run folder filter (null:
  // every run), kept here so that the tab reopens where the person left it.
  const [caseChoice, setCaseChoice] = useState<CaseChoice>(null);
  const [casePane, setCasePane] = useState<CasePane>("results");
  const [runFilter, setRunFilter] = useState<string | null>(null);
  // Every edit to the cases is saved to cases.json as it is made (client/autosave.ts).
  const [saveState, setSaveState] = useState<AutosaveState>({ kind: "saved" });
  const saver = useRef<Autosaver<EvalCase[]> | null>(null);

  const reload = useCallback(async () => {
    try {
      const data = await api.getCases();
      setLoaded(data);
      setCases(data.cases);
      setLoadError(null);
      if (saver.current) saver.current.reset(data.cases, data.version);
      else
        saver.current = createAutosaver({
          saved: data.cases,
          version: data.version,
          save: (value, baseVersion) =>
            api.saveCases(value, baseVersion).then((result) => result.version),
          // The server also checks that each file exists, and refuses the save if not.
          canSave: (value) =>
            !validateCases(value, { fileExists: () => true, tools: TOOLS }).some(
              (p) => p.severity === "error",
            ),
          onState: setSaveState,
        });
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => saver.current?.dispose();
  }, [reload]);

  const editCases = useCallback((next: EvalCase[]) => {
    setCases(next);
    saver.current?.edit(next);
  }, []);
  const flushSaves = useCallback(() => saver.current?.flush() ?? Promise.resolve(true), []);

  // Closing the page sends a waiting edit at once, and asks first whenever an
  // edit is not yet on disk: staying lets the save finish.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (saveState.kind === "waiting") void flushSaves();
      if (closingCouldLoseEdits(saveState)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState, flushSaves]);

  const choose = (next: TabId) => {
    setTab(next);
    window.history.replaceState(null, "", `#${next}`);
  };

  return (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          px: 2,
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        <Typography variant="h6" sx={{ fontSize: 17, whiteSpace: "nowrap" }}>
          Model Evals
        </Typography>
        <Tabs value={tab} onChange={(_, v: TabId) => choose(v)}>
          <Tab value="cases" label="Cases" data-testid="tab-cases" />
          <Tab value="runs" label="Run" data-testid="tab-runs" />
          <Tab value="models" label="Models by tool" data-testid="tab-models" />
        </Tabs>
        <Box sx={{ flex: 1 }} />
        {loaded && (
          <Typography
            variant="caption"
            color={loaded.isRepoFile ? "text.secondary" : "warning.main"}
            noWrap
            title={loaded.file}
          >
            {loaded.isRepoFile ? loaded.file : `Editing a copy: ${loaded.file}`}
          </Typography>
        )}
      </Box>
      {loadError && <Alert severity="error">Could not read the cases: {loadError}</Alert>}
      <Box sx={{ flex: 1, minHeight: 0 }}>
        {tab === "cases" && loaded && (
          <CasesTab
            cases={cases}
            setCases={editCases}
            saveState={saveState}
            flushSaves={flushSaves}
            onReload={reload}
            selection={caseChoice}
            onSelect={setCaseChoice}
            pane={casePane}
            onPaneChange={setCasePane}
            runFilter={runFilter}
            onRunFilterChange={setRunFilter}
          />
        )}
        {tab === "runs" && (
          <RunsTab
            cases={cases}
            flushSaves={flushSaves}
            isRepoFile={loaded?.isRepoFile ?? true}
            onReview={(run) => {
              setRunFilter(run);
              setCaseChoice(null);
              setCasePane("results");
              choose("cases");
            }}
          />
        )}
        {tab === "models" && <ModelsByToolTab />}
      </Box>
    </Box>
  );
};

createRoot(document.getElementById("root")!).render(
  <ThemeProvider theme={managerTheme}>
    <CssBaseline />
    <App />
  </ThemeProvider>,
);
