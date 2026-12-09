// The list of cases grouped by category, the editor for the chosen one, and saving.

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
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
  Tab,
  Tabs,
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
import {
  CATEGORIES,
  CATEGORY_TITLES,
  caseTitle,
  caseToolLine,
  validateCases,
  type EvalCase,
  type Problem,
} from "../shared/caseModel";
import { api, ApiError } from "./api";
import { CaseEditor } from "./CaseEditor";
import { CaseResults } from "./CaseResults";
import { CaseThumb, categoryStyle } from "./categoryStyle";

/** The case's about line and the codes that cases.json and the run folders use. */
const CaseCodes = ({ c }: { c: EvalCase }) => (
  <Box sx={{ maxWidth: 320 }}>
    {c.about && <Box sx={{ mb: 0.75 }}>{c.about}</Box>}
    <Box sx={{ fontFamily: "ui-monospace, Consolas, monospace", fontSize: 11.5, opacity: 0.85 }}>
      id: {c.id || "(none)"}
      <br />
      tool: {c.tool}
    </Box>
  </Box>
);

const newId = (cases: EvalCase[], base: string) => {
  let id = base;
  for (let n = 2; cases.some((c) => c.id === id); n += 1) id = `${base}-${n}`;
  return id;
};

const blankCase = (cases: EvalCase[], category: string): EvalCase => ({
  id: newId(cases, `${category}-new`),
  category,
  about: "",
  tool:
    category === "improve-quality"
      ? "improve_quality"
      : category === "create"
        ? "generate_image"
        : "custom",
  params: {},
});

export const CasesTab = ({
  cases,
  setCases,
  version,
  dirty,
  onSaved,
  onReload,
}: {
  cases: EvalCase[];
  setCases: (cases: EvalCase[]) => void;
  version: string;
  dirty: boolean;
  onSaved: (version: string) => void;
  onReload: () => Promise<void>;
}) => {
  const [selected, setSelected] = useState(0);
  // Which of the chosen case's two panes shows; it stays as the person moves between cases.
  const [pane, setPane] = useState<"case" | "results">("case");
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  // The run each case was last started with from this page, by case id.
  const [runOfCase, setRunOfCase] = useState<Record<string, string>>({});
  const [fixtures, setFixtures] = useState<Set<string> | null>(null);
  const [status, setStatus] = useState<{
    severity: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [serverProblems, setServerProblems] = useState<Problem[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const editorBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    editorBox.current?.scrollTo({ top: 0 });
  }, [selected]);

  const refreshFixtures = useCallback(() => {
    api
      .getFixtures()
      .then((data) => setFixtures(new Set(data.fixtures.map((f) => f.path))))
      .catch((e: Error) => setStatus({ severity: "error", text: e.message }));
  }, []);
  useEffect(refreshFixtures, [refreshFixtures]);

  const fileExists = useCallback(
    (path: string) => (fixtures ? fixtures.has(path) : true),
    [fixtures],
  );
  const problems = useMemo(
    () => (fixtures ? validateCases(cases, { fileExists, tools: TOOLS }) : []),
    [cases, fixtures, fileExists],
  );
  const errorCount = problems.filter((p) => p.severity === "error").length;
  const current = cases[selected];

  const updateCase = (index: number, next: EvalCase) =>
    setCases(cases.map((c, i) => (i === index ? next : c)));

  /** Moves a case past its neighbour in the same category. */
  const move = (index: number, direction: -1 | 1) => {
    const category = cases[index].category;
    let j = index + direction;
    while (j >= 0 && j < cases.length && cases[j].category !== category) j += direction;
    if (j < 0 || j >= cases.length) return;
    const next = [...cases];
    [next[index], next[j]] = [next[j], next[index]];
    setCases(next);
    setSelected(j);
  };

  const insertAfterCategory = (c: EvalCase) => {
    let at = cases.length;
    for (let i = cases.length - 1; i >= 0; i -= 1)
      if (cases[i].category === c.category) {
        at = i + 1;
        break;
      }
    setCases([...cases.slice(0, at), c, ...cases.slice(at)]);
    setSelected(at);
  };

  /** Saves cases.json; resolves to whether the save went through. */
  const save = async () => {
    setStatus({ severity: "info", text: "Saving…" });
    setServerProblems([]);
    try {
      const result = await api.saveCases(cases, version);
      onSaved(result.version);
      setStatus({ severity: "success", text: "Saved." });
      return true;
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.body.problems))
        setServerProblems(e.body.problems as Problem[]);
      setStatus({ severity: "error", text: (e as Error).message });
      return false;
    }
  };

  // A run reads cases.json from disk, so unsaved edits are saved first.
  const runCurrent = async () => {
    if (!current) return;
    if (dirty && !(await save())) return;
    setPane("results");
    setRunDialogOpen(true);
  };
  const runBlocker = !current
    ? null
    : current.disabled
      ? "Switch this case on to run it."
      : errorCount
        ? "Fix the errors first; a run needs cases.json saved."
        : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "s") {
        event.preventDefault();
        if (dirty && errorCount === 0) void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const problemsOf = (index: number) => problems.filter((p) => p.caseIndex === index);
  const allProblems = [...problems, ...serverProblems];

  return (
    <Box sx={{ display: "flex", height: "100%" }}>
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
        <List dense disablePadding>
          {CATEGORIES.map((category) => (
            <Box key={category}>
              <ListSubheader
                sx={{
                  display: "flex",
                  alignItems: "center",
                  gap: 1,
                  lineHeight: "34px",
                  background: "#0b1016",
                  color: categoryStyle(category).color,
                  fontWeight: 600,
                  fontSize: 13,
                }}
              >
                {(() => {
                  const { Icon } = categoryStyle(category);
                  return <Icon sx={{ fontSize: 17 }} />;
                })()}
                <Box sx={{ flex: 1 }}>{CATEGORY_TITLES[category]}</Box>
                <Tooltip title={`New ${CATEGORY_TITLES[category]} case`}>
                  <IconButton
                    size="small"
                    onClick={() => insertAfterCategory(blankCase(cases, category))}
                    data-testid={`add-case-${category}`}
                  >
                    <AddIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </ListSubheader>
              {cases.map((c, index) =>
                c.category !== category ? null : (
                  <Tooltip
                    key={index}
                    placement="right"
                    enterDelay={500}
                    enterNextDelay={300}
                    title={<CaseCodes c={c} />}
                  >
                    <ListItemButton
                      selected={index === selected}
                      onClick={() => setSelected(index)}
                      data-testid={`case-item-${c.id}`}
                      sx={{
                        opacity: c.disabled ? 0.5 : 1,
                        gap: 1.5,
                        py: 0.5,
                        "&.Mui-selected": {
                          background: `${categoryStyle(category).color}22`,
                          boxShadow: `inset 0 0 0 1px ${categoryStyle(category).color}55`,
                        },
                      }}
                    >
                      <CaseThumb c={c} />
                      <ListItemText
                        primary={caseTitle(c)}
                        secondary={caseToolLine(
                          c,
                          TOOLS.find((t) => t.id === c.tool)?.title ?? c.tool,
                        )}
                        sx={{ my: 0 }}
                        primaryTypographyProps={{
                          noWrap: true,
                          sx: {
                            fontSize: 13.5,
                            textDecoration: c.disabled ? "line-through" : undefined,
                          },
                        }}
                        secondaryTypographyProps={{ noWrap: true, sx: { fontSize: 12 } }}
                      />
                      {problemsOf(index).some((p) => p.severity === "error") && (
                        <Chip size="small" color="error" label="!" />
                      )}
                    </ListItemButton>
                  </Tooltip>
                ),
              )}
            </Box>
          ))}
          {cases.some((c) => !CATEGORIES.includes(c.category as never)) && (
            <>
              <ListSubheader>Unknown category</ListSubheader>
              {cases.map((c, index) =>
                CATEGORIES.includes(c.category as never) ? null : (
                  <ListItemButton
                    key={index}
                    selected={index === selected}
                    onClick={() => setSelected(index)}
                  >
                    <ListItemText primary={c.id} secondary={c.category} />
                  </ListItemButton>
                ),
              )}
            </>
          )}
        </List>
      </Box>
      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <Box
          sx={{
            display: "flex",
            gap: 1,
            alignItems: "center",
            px: 2,
            py: 1,
            borderBottom: 1,
            borderColor: "divider",
          }}
        >
          <Button
            variant="contained"
            disabled={!dirty || errorCount > 0}
            onClick={() => void save()}
            data-testid="save-cases"
          >
            Save cases.json
          </Button>
          <Button disabled={!dirty} onClick={() => setConfirmRevert(true)}>
            Revert
          </Button>
          <Typography variant="caption" color="text.secondary" sx={{ mx: 1 }}>
            {errorCount
              ? `${errorCount} error(s) to fix before saving`
              : dirty
                ? "Unsaved changes (Ctrl+S saves)"
                : "No unsaved changes"}
          </Typography>
          <Box sx={{ flex: 1 }} />
          {current && (
            <>
              <Tooltip
                title={
                  runBlocker ??
                  (dirty
                    ? "Saves your changes, then asks which models to run this case on."
                    : "Asks which models to run this case on. Its results show under Results.")
                }
              >
                <span>
                  <Button
                    variant="outlined"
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
              <Tooltip title="Move up within its category">
                <IconButton onClick={() => move(selected, -1)}>
                  <ArrowUpwardIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title="Move down within its category">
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
                    const next = [
                      ...cases.slice(0, selected + 1),
                      copy,
                      ...cases.slice(selected + 1),
                    ];
                    setCases(next);
                    setSelected(selected + 1);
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
          <Alert
            severity={status.severity}
            onClose={() => setStatus(null)}
            data-testid="save-status"
          >
            {status.text}
            {status.text.includes("changed on disk") && (
              <Button size="small" sx={{ ml: 2 }} onClick={() => setConfirmRevert(true)}>
                Reload from disk (drops your edits)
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
                    onClick={() => p.caseIndex !== null && setSelected(p.caseIndex)}
                  >
                    {p.caseId ?? `case ${(p.caseIndex ?? 0) + 1}`}
                  </Button>
                  {p.message}
                </Box>
              ))}
          </Alert>
        )}
        {current && (
          <Tabs
            value={pane}
            onChange={(_, v: "case" | "results") => setPane(v)}
            sx={{ px: 3, minHeight: 40, borderBottom: 1, borderColor: "divider" }}
          >
            <Tab value="case" label="Case" sx={{ minHeight: 40 }} data-testid="pane-case" />
            <Tab
              value="results"
              label="Results"
              sx={{ minHeight: 40 }}
              data-testid="pane-results"
            />
          </Tabs>
        )}
        <Box ref={editorBox} sx={{ flex: 1, overflowY: "auto", px: 4, py: 3 }}>
          {current && pane === "results" ? (
            <CaseResults
              key={current.id}
              c={current}
              active
              runDialogOpen={runDialogOpen}
              onCloseRunDialog={() => setRunDialogOpen(false)}
              runningId={runOfCase[current.id] ?? null}
              onStarted={(runId) => setRunOfCase({ ...runOfCase, [current.id]: runId })}
            />
          ) : current ? (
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
            <Typography color="text.secondary">
              No cases. Add one with + beside a category.
            </Typography>
          )}
        </Box>
      </Box>
      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)}>
        <DialogTitle>Delete {current?.id}?</DialogTitle>
        <DialogContent>
          It leaves the list now and leaves cases.json when you save. Its fixtures stay in
          fixtures/.
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button
            color="error"
            data-testid="confirm-delete"
            onClick={() => {
              setCases(cases.filter((_, i) => i !== selected));
              setSelected(Math.max(0, selected - 1));
              setConfirmDelete(false);
            }}
          >
            Delete
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={confirmRevert} onClose={() => setConfirmRevert(false)}>
        <DialogTitle>Throw away your unsaved changes?</DialogTitle>
        <DialogContent>The page reloads cases.json from disk.</DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmRevert(false)}>Cancel</Button>
          <Button
            color="warning"
            onClick={() => {
              setConfirmRevert(false);
              setStatus(null);
              setServerProblems([]);
              void onReload();
            }}
          >
            Reload from disk
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
