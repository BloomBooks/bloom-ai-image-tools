// Cases: every case, grouped by its tool under the app's sections of tools, with how much of its results is
// reviewed; for the chosen case, its results from every run folder (the pane
// that opens when a case is chosen) and its settings (the editor). Each edit is
// saved to cases.json as it is made (client/autosave.ts, driven from main.tsx).
// The Runs menu narrows the list and the results to one run folder.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  ListSubheader,
  Menu,
  MenuItem,
  Switch,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import AddIcon from "@mui/icons-material/Add";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import { TOOLS } from "../../../../components/tools/tools-registry";
import type { ToolDefinition } from "../../../../types";
import {
  caseTitle,
  groupCasesByTool,
  slugOf,
  validateCases,
  type EvalCase,
  type Problem,
} from "../shared/caseModel";
import { api, ApiError, type CaseReviewSummary, type RunSummary } from "./api";
import type { AutosaveState } from "./autosave";
import { CaseEditor } from "./CaseEditor";
import { CaseResults } from "./CaseResults";
import { CaseThumb, LIST_COLOR, sectionIcon } from "./sectionStyle";
import { FOCUS, PASS } from "./reviewParts";

const ALL_RUNS = "";

/** The case's about line and the codes that cases.json and the run folders use. */
const CaseCodes = ({ c, gone }: { c: EvalCase | null; gone?: string }) => (
  <Box sx={{ maxWidth: 320 }}>
    {c?.about && <Box sx={{ mb: 0.75 }}>{c.about}</Box>}
    <Box sx={{ fontFamily: "ui-monospace, Consolas, monospace", fontSize: 11.5, opacity: 0.85 }}>
      id: {c?.id || gone || "(none)"}
      <br />
      tool: {c?.tool ?? "?"}
    </Box>
    {gone && <Box sx={{ mt: 0.75 }}>This case is no longer in cases.json.</Box>}
  </Box>
);

const newId = (cases: EvalCase[], base: string) => {
  let id = base;
  for (let n = 2; cases.some((c) => c.id === id); n += 1) id = `${base}-${n}`;
  return id;
};

const blankCase = (cases: EvalCase[], tool: ToolDefinition): EvalCase => ({
  id: newId(cases, `${slugOf(tool.title)}-new`),
  about: "",
  tool: tool.id,
  params: {},
});

/** The title the app gives the tool, or its id when the app has no such tool. */
const toolTitleOf = (toolId: string) => TOOLS.find((t) => t.id === toolId)?.title ?? toolId;

/**
 * Whether a case shows in the list: with a run chosen, only a case that has
 * results in it; with "only unreviewed" on, only a case with results still to
 * review. (The chosen case shows whatever these say.)
 */
export const caseListed = (
  results: CaseReviewSummary | undefined,
  { runFilter, onlyUnreviewed }: { runFilter: string | null; onlyUnreviewed: boolean },
) => {
  if (runFilter && !results) return false;
  if (onlyUnreviewed && !(results && results.reviewed < results.outputs)) return false;
  return true;
};

/** The case the tab opens on: the first with results still to review, else the first. */
export const firstCaseToOpen = (cases: EvalCase[], resultsOf: Map<string, CaseReviewSummary>) => {
  const first = cases.findIndex((c) => {
    const s = resultsOf.get(c.id);
    return !!s && s.reviewed < s.outputs;
  });
  return first >= 0 ? first : 0;
};

/** The chosen case: its index in cases.json, or the id of one that has results but left cases.json. */
export type CaseChoice = number | { gone: string } | null;
export type CasePane = "settings" | "results";

export const CasesTab = ({
  cases,
  setCases,
  saveState,
  flushSaves,
  onReload,
  selection,
  onSelect,
  pane,
  onPaneChange,
  runFilter,
  onRunFilterChange,
}: {
  cases: EvalCase[];
  /** Changes the cases; the change is saved to cases.json as edits pause. */
  setCases: (cases: EvalCase[]) => void;
  saveState: AutosaveState;
  /** Saves any edit still waiting; resolves to whether cases.json holds every edit. */
  flushSaves: () => Promise<boolean>;
  /** Reads cases.json again, dropping edits that it does not hold. */
  onReload: () => Promise<void>;
  /** Kept by the caller, with the pane and the run filter, so the tab reopens where it was left. */
  selection: CaseChoice;
  onSelect: (choice: CaseChoice) => void;
  pane: CasePane;
  onPaneChange: (pane: CasePane) => void;
  /** The run folder to show only, or null for every run. */
  runFilter: string | null;
  onRunFilterChange: (run: string | null) => void;
}) => {
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  // The run each case was last started with from this page, by case id.
  const [runOfCase, setRunOfCase] = useState<Record<string, string>>({});
  const [fixtures, setFixtures] = useState<Set<string> | null>(null);
  const [summary, setSummary] = useState<CaseReviewSummary[] | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(false);
  const [status, setStatus] = useState<{
    severity: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The tools of the section whose + was clicked, and that button, for the menu it opens.
  const [addMenu, setAddMenu] = useState<{ anchor: HTMLElement; tools: ToolDefinition[] } | null>(
    null,
  );
  const paneBox = useRef<HTMLDivElement>(null);

  const selected = typeof selection === "number" && selection < cases.length ? selection : null;
  const goneId = selection !== null && typeof selection === "object" ? selection.gone : null;
  useEffect(() => {
    paneBox.current?.scrollTo({ top: 0 });
  }, [selection]);

  const refreshFixtures = useCallback(() => {
    api
      .getFixtures()
      .then((data) => setFixtures(new Set(data.fixtures.map((f) => f.path))))
      .catch((e: Error) => setStatus({ severity: "error", text: e.message }));
  }, []);
  useEffect(refreshFixtures, [refreshFixtures]);

  const loadSummary = useCallback(() => {
    api
      .getReviewSummary()
      .then((data) => setSummary(data.cases))
      .catch((e: Error) => setStatus({ severity: "error", text: e.message }));
  }, []);
  useEffect(() => {
    loadSummary();
    api
      .listRuns()
      .then((data) => setRuns(data.runs))
      .catch((e: Error) => setStatus({ severity: "error", text: e.message }));
  }, [loadSummary]);

  const fileExists = useCallback(
    (path: string) => (fixtures ? fixtures.has(path) : true),
    [fixtures],
  );
  const problems = useMemo(
    () => (fixtures ? validateCases(cases, { fileExists, tools: TOOLS }) : []),
    [cases, fixtures, fileExists],
  );
  const errorCount = problems.filter((p) => p.severity === "error").length;
  // The problems the server found when it refused the last save, such as a
  // file that does not exist, less those that the page already lists.
  const saveError = saveState.kind === "failed" ? saveState.error : null;
  const serverProblems = useMemo(
    () =>
      saveError instanceof ApiError && Array.isArray(saveError.body.problems)
        ? (saveError.body.problems as Problem[]).filter(
            (sp) =>
              !problems.some(
                (p) =>
                  p.caseIndex === sp.caseIndex && p.field === sp.field && p.message === sp.message,
              ),
          )
        : [],
    [saveError, problems],
  );
  const conflict = saveError instanceof ApiError && saveError.status === 409;
  const current = selected === null ? undefined : cases[selected];

  /** Each case's results, narrowed to the run filter; a case with none in it is absent. */
  const resultsOf = useMemo(() => {
    const map = new Map<string, CaseReviewSummary>();
    for (const s of summary ?? [])
      if (!runFilter || s.runIds.includes(runFilter)) map.set(s.caseId, s);
    return map;
  }, [summary, runFilter]);
  const gone = useMemo(
    () => [...resultsOf.values()].filter((s) => !cases.some((c) => c.id === s.caseId)),
    [resultsOf, cases],
  );
  const goneCase = goneId ? (summary ?? []).find((s) => s.caseId === goneId) : undefined;

  // With nothing chosen yet, choose the first case that still has results to
  // review, else the first case.
  useEffect(() => {
    if (selection !== null || !cases.length || !summary) return;
    onSelect(firstCaseToOpen(cases, resultsOf));
  }, [selection, cases, summary, resultsOf, onSelect]);

  const listed = (c: EvalCase, index: number) =>
    index === selected || caseListed(resultsOf.get(c.id), { runFilter, onlyUnreviewed });
  const reviewed = [...resultsOf.values()].reduce((n, s) => n + s.reviewed, 0);
  const total = [...resultsOf.values()].reduce((n, s) => n + s.outputs, 0);

  const choose = (choice: CaseChoice, nextPane: CasePane) => {
    onSelect(choice);
    onPaneChange(nextPane);
  };

  const updateCase = (index: number, next: EvalCase) =>
    setCases(cases.map((c, i) => (i === index ? next : c)));

  /** Moves a case past its neighbour with the same tool. */
  const move = (index: number, direction: -1 | 1) => {
    const tool = cases[index].tool;
    let j = index + direction;
    while (j >= 0 && j < cases.length && cases[j].tool !== tool) j += direction;
    if (j < 0 || j >= cases.length) return;
    const next = [...cases];
    [next[index], next[j]] = [next[j], next[index]];
    setCases(next);
    onSelect(j);
  };

  // A new case has no results, so it opens on its settings.
  const insertAfterTool = (c: EvalCase) => {
    let at = cases.length;
    for (let i = cases.length - 1; i >= 0; i -= 1)
      if (cases[i].tool === c.tool) {
        at = i + 1;
        break;
      }
    setCases([...cases.slice(0, at), c, ...cases.slice(at)]);
    choose(at, "settings");
  };

  // A run reads cases.json from disk, so a waiting edit is saved first.
  const runCurrent = async () => {
    if (!current) return;
    if (!(await flushSaves())) {
      setStatus({
        severity: "error",
        text: "This edit could not be saved to cases.json, so the run would not see it.",
      });
      return;
    }
    onPaneChange("results");
    setRunDialogOpen(true);
  };
  const runBlocker = !current
    ? null
    : current.disabled
      ? "Switch this case on to run it."
      : errorCount
        ? "Fix the errors first: a run reads cases.json, which takes the edits once they are fixed."
        : null;

  const problemsOf = (index: number) => problems.filter((p) => p.caseIndex === index);
  const allProblems = [...problems, ...serverProblems];

  const caseRow = (
    key: string,
    c: EvalCase | null,
    s: CaseReviewSummary | undefined,
    isCurrent: boolean,
    onClick: () => void,
    opts: { goneId?: string; hasError?: boolean } = {},
  ) => {
    return (
      <Tooltip
        key={key}
        placement="right"
        enterDelay={500}
        enterNextDelay={300}
        title={<CaseCodes c={c} gone={opts.goneId} />}
      >
        <Box
          component="button"
          type="button"
          onClick={onClick}
          data-testid={`case-item-${c?.id ?? opts.goneId}`}
          sx={{
            all: "unset",
            boxSizing: "border-box",
            width: "100%",
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            px: 2,
            py: 0.75,
            cursor: "pointer",
            opacity: c?.disabled || opts.goneId ? 0.55 : 1,
            background: isCurrent ? `${LIST_COLOR}22` : "transparent",
            boxShadow: isCurrent ? `inset 0 0 0 1px ${LIST_COLOR}55` : undefined,
            "&:hover": { background: isCurrent ? `${LIST_COLOR}22` : "rgba(255,255,255,0.04)" },
            "&:focus-visible": { outline: `2px solid ${FOCUS}`, outlineOffset: -2 },
          }}
        >
          {c ? <CaseThumb c={c} /> : <Box sx={{ width: 40, height: 40, flexShrink: 0 }} />}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              noWrap
              sx={{ fontSize: 13.5, textDecoration: c?.disabled ? "line-through" : undefined }}
            >
              {c ? caseTitle(c, toolTitleOf(c.tool)) : opts.goneId}
            </Typography>
            {s ? (
              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5 }}>
                <Box
                  sx={{
                    flex: 1,
                    height: 3,
                    borderRadius: 2,
                    background: "rgba(255,255,255,0.08)",
                    overflow: "hidden",
                  }}
                >
                  <Box
                    sx={{
                      height: "100%",
                      width: `${(s.reviewed / s.outputs) * 100}%`,
                      background: s.reviewed === s.outputs ? PASS : LIST_COLOR,
                    }}
                  />
                </Box>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ fontVariantNumeric: "tabular-nums", fontSize: 11 }}
                >
                  {s.reviewed}/{s.outputs}
                </Typography>
              </Box>
            ) : (
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                No results yet
              </Typography>
            )}
          </Box>
          {opts.hasError && <Chip size="small" color="error" label="!" />}
        </Box>
      </Tooltip>
    );
  };

  /** A heading in the list: an app section's, or the one over runs whose case left cases.json. */
  const header = (section: string | null, title: string, add?: (anchor: HTMLElement) => void) => {
    const Icon = sectionIcon(section ?? "");
    return (
      <ListSubheader
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          lineHeight: "34px",
          background: "#0b1016",
          color: LIST_COLOR,
          fontWeight: 600,
          fontSize: 13,
        }}
      >
        <Icon sx={{ fontSize: 17 }} />
        <Box sx={{ flex: 1 }}>{title}</Box>
        {add && (
          <Tooltip title={`New case for a tool in ${title}`}>
            <IconButton
              size="small"
              onClick={(e) => add(e.currentTarget)}
              data-testid={`add-case-${section}`}
            >
              <AddIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </ListSubheader>
    );
  };

  /** The heading over a tool's cases, under its section's heading. */
  const toolHeader = (tool: ToolDefinition) => (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        px: 2,
        pt: 0.75,
        color: LIST_COLOR,
        fontSize: 12,
        fontWeight: 600,
        opacity: 0.85,
      }}
    >
      <Box sx={{ flex: 1 }}>{tool.title}</Box>
      <Tooltip title={`New ${tool.title} case`}>
        <IconButton
          size="small"
          sx={{ p: 0.25 }}
          onClick={() => insertAfterTool(blankCase(cases, tool))}
          data-testid={`add-case-${tool.id}`}
        >
          <AddIcon sx={{ fontSize: 16 }} />
        </IconButton>
      </Tooltip>
    </Box>
  );

  const grouped = groupCasesByTool(cases, TOOLS);
  const row = (index: number) =>
    caseRow(
      String(index),
      cases[index],
      resultsOf.get(cases[index].id),
      index === selected,
      () => choose(index, "results"),
      { hasError: problemsOf(index).some((p) => p.severity === "error") },
    );

  return (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 2.5,
          px: 2,
          py: 1,
          borderBottom: 1,
          borderColor: "divider",
          flexWrap: "wrap",
        }}
      >
        <TextField
          select
          size="small"
          label="Runs"
          value={runFilter ?? ALL_RUNS}
          onChange={(e) => onRunFilterChange(e.target.value || null)}
          sx={{ minWidth: 300 }}
          inputProps={{ "data-testid": "review-run" }}
          SelectProps={{ displayEmpty: true }}
          InputLabelProps={{ shrink: true }}
        >
          <MenuItem value={ALL_RUNS}>All runs</MenuItem>
          {runs.map((r) => (
            <MenuItem key={r.id} value={r.id}>
              {r.id} ({r.runCount} results{r.ratedCount ? `, ${r.ratedCount} reviewed` : ""})
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ minWidth: 160 }}>
          <Typography
            variant="body2"
            data-testid="reviewed-count"
            sx={{ fontVariantNumeric: "tabular-nums" }}
          >
            {reviewed} of {total} reviewed
          </Typography>
          <Box
            sx={{
              mt: 0.5,
              height: 4,
              borderRadius: 2,
              background: "rgba(255,255,255,0.08)",
              overflow: "hidden",
            }}
          >
            <Box
              sx={{
                height: "100%",
                width: `${total ? (reviewed / total) * 100 : 0}%`,
                background: FOCUS,
                transition: "width 300ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          </Box>
        </Box>
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={onlyUnreviewed}
              onChange={(e) => setOnlyUnreviewed(e.target.checked)}
            />
          }
          label={<Typography variant="body2">Only cases with unreviewed results</Typography>}
        />
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
        <Box
          sx={{
            width: 300,
            background: "rgba(0,0,0,0.22)",
            borderRight: 1,
            borderColor: "divider",
            overflowY: "auto",
            flexShrink: 0,
          }}
        >
          {grouped.sections.map(({ section, title, tools }) => {
            if (!tools.length) return null;
            return (
              <Box key={section} data-testid={`case-group-${section}`}>
                {title &&
                  header(section, title, (anchor) =>
                    setAddMenu({ anchor, tools: tools.map((t) => t.tool) }),
                  )}
                {tools.map(({ tool, cases: indexes }) => {
                  const shown = indexes.filter((i) => listed(cases[i], i));
                  return shown.length ? (
                    <Box key={tool.id} data-testid={`case-tool-${tool.id}`}>
                      {toolHeader(tool)}
                      {shown.map(row)}
                    </Box>
                  ) : null;
                })}
              </Box>
            );
          })}
          {grouped.unknownTool.some((i) => listed(cases[i], i)) && (
            <Box>
              <ListSubheader>Tool not in the app</ListSubheader>
              {grouped.unknownTool.filter((i) => listed(cases[i], i)).map(row)}
            </Box>
          )}
          <Menu open={!!addMenu} anchorEl={addMenu?.anchor} onClose={() => setAddMenu(null)}>
            {addMenu?.tools.map((tool) => (
              <MenuItem
                key={tool.id}
                onClick={() => {
                  setAddMenu(null);
                  insertAfterTool(blankCase(cases, tool));
                }}
              >
                New {tool.title} case
              </MenuItem>
            ))}
          </Menu>
          {gone.length > 0 && (
            <Box>
              {header(null, "No longer in cases.json")}
              {gone
                .filter((s) => !onlyUnreviewed || s.reviewed < s.outputs || s.caseId === goneId)
                .map((s) =>
                  caseRow(
                    `gone-${s.caseId}`,
                    s.snapshot,
                    s,
                    s.caseId === goneId,
                    () => choose({ gone: s.caseId }, "results"),
                    { goneId: s.caseId },
                  ),
                )}
            </Box>
          )}
        </Box>
        <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <Box
            sx={{
              display: "flex",
              gap: 1,
              alignItems: "center",
              px: 2,
              borderBottom: 1,
              borderColor: "divider",
              flexWrap: "wrap",
            }}
          >
            {current && (
              <Tabs
                value={pane}
                onChange={(_, v: CasePane) => onPaneChange(v)}
                sx={{ minHeight: 44, mr: 2 }}
              >
                <Tab
                  value="settings"
                  label="Settings"
                  sx={{ minHeight: 44 }}
                  data-testid="pane-settings"
                />
                <Tab
                  value="results"
                  label="Results"
                  sx={{ minHeight: 44 }}
                  data-testid="pane-results"
                />
              </Tabs>
            )}
            {errorCount > 0 && (
              <Typography
                variant="caption"
                color="warning.main"
                sx={{ mx: 1 }}
                data-testid="save-blocked"
              >
                {errorCount} error(s) to fix; cases.json takes these edits once they are fixed
              </Typography>
            )}
            <Box sx={{ flex: 1 }} />
            {current && selected !== null && (
              <>
                <Tooltip
                  title={
                    runBlocker ??
                    "Asks which models to run this case on. Its results show under Results."
                  }
                >
                  <span>
                    <Button
                      variant="outlined"
                      size="small"
                      startIcon={<PlayArrowIcon />}
                      disabled={runBlocker !== null}
                      onClick={() => void runCurrent()}
                      data-testid="run-this-case"
                      sx={{ mr: 1 }}
                    >
                      Run this case
                    </Button>
                  </span>
                </Tooltip>
                <Tooltip title="Move up among its tool's cases">
                  <IconButton onClick={() => move(selected, -1)}>
                    <ArrowUpwardIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Move down among its tool's cases">
                  <IconButton onClick={() => move(selected, 1)}>
                    <ArrowDownwardIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Duplicate">
                  <IconButton
                    data-testid="duplicate-case"
                    onClick={() => {
                      const copy = structuredClone(current);
                      copy.id = newId(cases, `${current.id}-copy`);
                      setCases([
                        ...cases.slice(0, selected + 1),
                        copy,
                        ...cases.slice(selected + 1),
                      ]);
                      choose(selected + 1, "settings");
                    }}
                  >
                    <ContentCopyIcon />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Delete">
                  <IconButton onClick={() => setConfirmDelete(true)} data-testid="delete-case">
                    <DeleteOutlineIcon />
                  </IconButton>
                </Tooltip>
              </>
            )}
          </Box>
          {status && (
            <Alert severity={status.severity} onClose={() => setStatus(null)}>
              {status.text}
            </Alert>
          )}
          {saveError !== null && (
            <Alert severity="error" data-testid="save-status">
              Not saved to cases.json:{" "}
              {saveError instanceof Error ? saveError.message : "the server did not say why."}
              {conflict && (
                <Button size="small" sx={{ ml: 2 }} onClick={() => void onReload()}>
                  Read cases.json again (drops the edits it does not hold)
                </Button>
              )}
            </Alert>
          )}
          {allProblems.some((p) => p.caseIndex !== selected && p.severity === "error") && (
            <Alert severity="warning" sx={{ maxHeight: 120, overflowY: "auto" }}>
              {allProblems
                .filter((p) => p.caseIndex !== selected && p.severity === "error")
                .map((p, i) => (
                  <Box key={i}>
                    <Button
                      size="small"
                      onClick={() => p.caseIndex !== null && choose(p.caseIndex, "settings")}
                    >
                      {p.caseId ?? `case ${(p.caseIndex ?? 0) + 1}`}
                    </Button>
                    {p.message}
                  </Box>
                ))}
            </Alert>
          )}
          <Box ref={paneBox} sx={{ flex: 1, overflowY: "auto", px: 4, py: 3 }}>
            {goneCase ? (
              goneCase.snapshot ? (
                <CaseResults
                  key={`gone-${goneCase.caseId}`}
                  c={goneCase.snapshot}
                  active
                  runFilter={runFilter}
                  onRatingsChanged={loadSummary}
                />
              ) : (
                <Typography color="text.secondary">
                  The case {goneCase.caseId} is not in cases.json, and its runs kept no copy of it.
                </Typography>
              )
            ) : current && selected !== null && pane === "results" ? (
              <CaseResults
                key={`${selected}-${current.id}`}
                c={current}
                active
                runFilter={runFilter}
                onRatingsChanged={loadSummary}
                runDialogOpen={runDialogOpen}
                onCloseRunDialog={() => setRunDialogOpen(false)}
                runningId={runOfCase[current.id] ?? null}
                onStarted={(runId) => setRunOfCase({ ...runOfCase, [current.id]: runId })}
              />
            ) : current && selected !== null ? (
              <>
                {problemsOf(selected)
                  .filter((p) => !p.field)
                  .map((p, i) => (
                    <Alert
                      key={i}
                      severity={p.severity === "error" ? "error" : "warning"}
                      sx={{ mb: 1 }}
                    >
                      {p.message}
                    </Alert>
                  ))}
                <CaseEditor
                  key={selected}
                  value={current}
                  onChange={(next) => updateCase(selected, next)}
                  problems={[
                    ...problemsOf(selected),
                    ...serverProblems.filter((p) => p.caseIndex === selected),
                  ]}
                  fileExists={fileExists}
                  onFixturesChanged={refreshFixtures}
                />
              </>
            ) : (
              !cases.length && (
                <Typography color="text.secondary">
                  No cases. Add one with + beside a section or a tool.
                </Typography>
              )
            )}
          </Box>
        </Box>
      </Box>
      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)}>
        <DialogTitle>Delete {current?.id}?</DialogTitle>
        <DialogContent>
          It leaves the list and cases.json. Its fixtures stay in fixtures/.
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button
            color="error"
            data-testid="confirm-delete"
            onClick={() => {
              if (selected === null) return;
              setCases(cases.filter((_, i) => i !== selected));
              onSelect(Math.max(0, selected - 1));
              setConfirmDelete(false);
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
