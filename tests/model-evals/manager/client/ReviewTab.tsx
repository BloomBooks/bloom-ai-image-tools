// Review & rate: every case that has results, and the chosen case's results
// from every run folder (the same Results panel as the case page). The Runs
// menu narrows it to one run folder when wanted.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { caseTitle, type EvalCase } from "../shared/caseModel";
import { api, type CaseReviewSummary, type RunSummary } from "./api";
import { CaseResults } from "./CaseResults";
import { CaseThumb, categoryStyle } from "./categoryStyle";
import { FOCUS, PASS } from "./reviewParts";

const ALL_RUNS = "";

export const ReviewTab = ({
  cases,
  runFilter,
  onRunFilterChange,
  selectedCase,
  onSelectedCaseChange,
}: {
  cases: EvalCase[];
  /** The run folder to show only, or null for every run. */
  runFilter: string | null;
  onRunFilterChange: (run: string | null) => void;
  /** The case being reviewed; kept by the caller so the tab reopens on it. */
  selectedCase: string | null;
  onSelectedCaseChange: (caseId: string) => void;
}) => {
  const [summary, setSummary] = useState<CaseReviewSummary[] | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(() => {
    api
      .getReviewSummary()
      .then((data) => setSummary(data.cases))
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    loadSummary();
    api
      .listRuns()
      .then((data) => setRuns(data.runs))
      .catch((e: Error) => setError(e.message));
  }, [loadSummary]);

  /** The cases with results, in the order of cases.json, then any that left it. */
  const listed = useMemo(() => {
    if (!summary) return [];
    const order = new Map(cases.map((c, i) => [c.id, i]));
    return summary
      .filter((s) => !runFilter || s.runIds.includes(runFilter))
      .map((s) => ({ ...s, c: cases.find((c) => c.id === s.caseId) ?? s.snapshot }))
      .sort(
        (a, b) =>
          (order.get(a.caseId) ?? 1e6) - (order.get(b.caseId) ?? 1e6) ||
          a.caseId.localeCompare(b.caseId),
      );
  }, [summary, cases, runFilter]);

  // The chosen case stays listed while it is being reviewed, even once it is
  // all reviewed, so that it does not vanish from under the person.
  const shown = onlyUnreviewed
    ? listed.filter((s) => s.reviewed < s.outputs || s.caseId === selectedCase)
    : listed;
  const current = listed.find((s) => s.caseId === selectedCase) ?? null;

  // With nothing chosen yet, or the choice not in the list, choose the first
  // case that still needs reviewing. That waits for cases.json, whose order
  // decides which case is first.
  useEffect(() => {
    if (!summary || !cases.length || !listed.length || current) return;
    const first = listed.find((s) => s.reviewed < s.outputs) ?? listed[0];
    onSelectedCaseChange(first.caseId);
  }, [summary, cases.length, listed, current, onSelectedCaseChange]);

  const reviewed = listed.reduce((n, s) => n + s.reviewed, 0);
  const total = listed.reduce((n, s) => n + s.outputs, 0);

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
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      <Box sx={{ flex: 1, minHeight: 0, display: "flex" }}>
        <Box
          sx={{
            width: 280,
            flexShrink: 0,
            overflowY: "auto",
            borderRight: 1,
            borderColor: "divider",
            background: "rgba(0,0,0,0.22)",
            py: 0.5,
          }}
        >
          {summary === null && (
            <Typography color="text.secondary" sx={{ p: 2 }}>
              Reading the runs…
            </Typography>
          )}
          {summary !== null && !shown.length && (
            <Typography color="text.secondary" sx={{ p: 2 }}>
              {listed.length ? "Every result is reviewed." : "No case has results yet."}
            </Typography>
          )}
          {shown.map((s) => {
            const isCurrent = s.caseId === selectedCase;
            const color = categoryStyle(s.c?.category ?? "").color;
            const gone = !cases.some((c) => c.id === s.caseId);
            return (
              <Tooltip
                key={s.caseId}
                placement="right"
                enterDelay={500}
                title={`${s.c?.about ? `${s.c.about} ` : ""}(id: ${s.caseId})${gone ? " This case is no longer in cases.json." : ""}`}
              >
                <Box
                  component="button"
                  type="button"
                  onClick={() => onSelectedCaseChange(s.caseId)}
                  data-testid={`review-case-${s.caseId}`}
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
                    opacity: gone ? 0.6 : 1,
                    background: isCurrent ? `${color}22` : "transparent",
                    boxShadow: isCurrent ? `inset 0 0 0 1px ${color}55` : undefined,
                    "&:hover": {
                      background: isCurrent ? `${color}22` : "rgba(255,255,255,0.04)",
                    },
                    "&:focus-visible": { outline: `2px solid ${FOCUS}`, outlineOffset: -2 },
                  }}
                >
                  {s.c ? (
                    <CaseThumb c={s.c} />
                  ) : (
                    <Box sx={{ width: 40, height: 40, flexShrink: 0 }} />
                  )}
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography noWrap sx={{ fontSize: 13.5 }}>
                      {s.c ? caseTitle(s.c) : s.caseId}
                    </Typography>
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
                            background: s.reviewed === s.outputs ? PASS : color,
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
                  </Box>
                </Box>
              </Tooltip>
            );
          })}
        </Box>
        <Box sx={{ flex: 1, minWidth: 0, overflowY: "auto", px: 3, py: 2.5 }}>
          {current?.c ? (
            <CaseResults
              key={current.caseId}
              c={current.c}
              active
              runFilter={runFilter}
              onRatingsChanged={loadSummary}
            />
          ) : (
            current && (
              <Typography color="text.secondary">
                The case {current.caseId} is not in cases.json, and its runs kept no copy of it.
              </Typography>
            )
          )}
        </Box>
      </Box>
    </Box>
  );
};
