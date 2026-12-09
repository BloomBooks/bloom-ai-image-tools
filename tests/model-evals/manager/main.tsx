// The Model Evals Manager: edit tests/model-evals/cases.json, start runs, and
// rate their results. Dev-only; see server/plugin.ts.

import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alert, Box, CssBaseline, Tab, Tabs, Typography } from "@mui/material";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { darkTheme } from "../../../components/materialUITheme";
import { api, type CasesResponse } from "./client/api";
import { CasesTab } from "./client/CasesTab";
import { RunsTab } from "./client/RunsTab";
import { ReviewTab } from "./client/ReviewTab";
import type { EvalCase } from "./shared/caseModel";

// The app's dark theme leaves icon buttons dark grey, which this page's dark
// background swallows.
const managerTheme = createTheme(darkTheme, {
  components: {
    MuiIconButton: { styleOverrides: { root: { color: "#c8c8c8" } } },
    MuiToggleButton: { styleOverrides: { root: { color: "#c8c8c8" } } },
  },
});

type TabId = "cases" | "runs" | "review";

const tabFromHash = (): TabId => {
  const tab = window.location.hash.replace(/^#/, "").split("/")[0];
  return tab === "runs" || tab === "review" ? tab : "cases";
};

const App = () => {
  const [tab, setTab] = useState<TabId>(tabFromHash);
  const [loaded, setLoaded] = useState<CasesResponse | null>(null);
  const [cases, setCases] = useState<EvalCase[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The Review tab's run folder filter (null: every run) and its chosen case,
  // kept here so that the tab reopens where the person left it.
  const [reviewRun, setReviewRun] = useState<string | null>(null);
  const [reviewCase, setReviewCase] = useState<string | null>(null);
  const dirty = loaded !== null && JSON.stringify(cases) !== JSON.stringify(loaded.cases);

  const reload = useCallback(async () => {
    try {
      const data = await api.getCases();
      setLoaded(data);
      setCases(data.cases);
      setLoadError(null);
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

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
          <Tab value="cases" label={dirty ? "Cases •" : "Cases"} data-testid="tab-cases" />
          <Tab value="runs" label="Run" data-testid="tab-runs" />
          <Tab value="review" label="Review & rate" data-testid="tab-review" />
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
            setCases={setCases}
            version={loaded.version}
            dirty={dirty}
            onSaved={(version) => setLoaded({ ...loaded, cases, version })}
            onReload={reload}
          />
        )}
        {tab === "runs" && (
          <RunsTab
            cases={loaded?.cases ?? []}
            dirty={dirty}
            isRepoFile={loaded?.isRepoFile ?? true}
            onReview={(run) => {
              setReviewRun(run);
              setReviewCase(null);
              choose("review");
            }}
          />
        )}
        {tab === "review" && (
          <ReviewTab
            cases={cases}
            runFilter={reviewRun}
            onRunFilterChange={setReviewRun}
            selectedCase={reviewCase}
            onSelectedCaseChange={setReviewCase}
          />
        )}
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
