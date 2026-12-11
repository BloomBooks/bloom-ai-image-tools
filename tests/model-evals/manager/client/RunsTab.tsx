// Starting a run of chosen cases on chosen models, watching it, and scoring it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import { MODEL_CATALOG } from "../../../../lib/modelsCatalog";
import { LOCAL_DUMMY_MODEL_ID } from "../../../../lib/localModels";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { caseTitle, groupCasesByTool, type EvalCase } from "../shared/caseModel";
import { estimateCost, runsOfCase, type CostHistory, type JobProgress } from "../shared/runModel";
import { optionsToRun, useLineDrawings } from "./lineDrawings";
import { api, type Progress, type RunSummary } from "./api";

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

const modelName = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.name ?? id;

const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

const JOB_STATE_TEXT: Record<JobProgress["state"], string> = {
  waiting: "waiting",
  running: "running…",
  ok: "done",
  failed: "failed",
};

const JOB_STATE_COLOR: Record<JobProgress["state"], string> = {
  waiting: "text.disabled",
  running: "info.main",
  ok: "success.main",
  failed: "error.main",
};

/** One line saying where the run is, so the developer can see it is alive. */
const runStatus = (progress: Progress): string => {
  const elapsed = progress.startedAt ? duration(Date.now() - Date.parse(progress.startedAt)) : "";
  const ok = progress.jobs.filter((j) => j.state === "ok").length;
  const failed = progress.jobs.filter((j) => j.state === "failed").length;
  const inFlight = progress.jobs.filter((j) => j.state === "running").length;
  const spent = progress.jobs.reduce((sum, j) => sum + (j.costUsd ?? 0), 0);
  const total = progress.jobs.length || progress.expected || progress.done;
  if (progress.run.state === "running") {
    if (!progress.appStarted)
      return `Starting a test copy of the app on port 3100 (usually 10–20 seconds)… ${elapsed}`;
    return `Running for ${elapsed}: ${ok + failed} of ${total} done, ${inFlight} in progress${failed ? `, ${failed} failed` : ""}; ${usd(spent)} spent so far.`;
  }
  if (progress.run.state === "exited") {
    if (ok + failed < total)
      return `Stopped after ${ok + failed} of ${total} (exit code ${progress.run.exitCode ?? "?"}); ${usd(spent)} spent. The log below says why.`;
    return `Finished: ${ok} done${failed ? `, ${failed} failed` : ""}; ${usd(spent)} spent.`;
  }
  return `${progress.done} of ${total} saved. This run was started before the dev server last started.`;
};

export const RunProgress = ({
  runId,
  onReview,
  onProgress,
  scrollOnMount,
}: {
  runId: string;
  /** Shows a Review button that calls this. */
  onReview?: (run: string) => void;
  /** Called with each poll's progress. */
  onProgress?: (progress: Progress) => void;
  /** Bring the box into view as it appears, for a run that was just started. */
  scrollOnMount?: boolean;
}) => {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  const poll = useCallback(() => {
    api
      .getProgress(runId)
      .then((p) => {
        setProgress(p);
        setError(null);
        onProgressRef.current?.(p);
      })
      .catch((e: Error) => setError(e.message));
  }, [runId]);

  useEffect(() => {
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => window.clearInterval(timer);
  }, [poll]);

  useEffect(() => {
    if (scrollOnMount) boxRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [scrollOnMount]);

  if (!progress)
    return (
      <Box ref={boxRef} sx={{ mb: 2 }}>
        {error ? <Alert severity="error">{error}</Alert> : <LinearProgress />}
      </Box>
    );
  const expected = progress.expected ?? progress.done;
  const running = progress.run.state === "running";
  const scoring = progress.score.state === "running";
  return (
    <Box
      ref={boxRef}
      sx={{ border: 1, borderColor: "divider", borderRadius: 1, p: 2, mb: 2 }}
      data-testid={`run-progress-${runId}`}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 1 }}>
        <Typography variant="subtitle1" sx={{ fontFamily: "monospace" }}>
          {runId}
        </Typography>
        <Box sx={{ flex: 1 }} />
        {running && (
          <Button color="warning" onClick={() => void api.stopRun(runId).then(poll)}>
            Stop
          </Button>
        )}
        <Button
          disabled={running || scoring || progress.done === 0}
          onClick={() =>
            window.confirm(
              `The scorer calls OCR and judge models from the key: about $${(0.02 * progress.done).toFixed(2)} for ${progress.done} runs. Score?`,
            ) &&
            void api
              .score(runId)
              .then(poll)
              .catch((e: Error) => setError(e.message))
          }
          data-testid="score-run"
        >
          {progress.hasScores ? "Score again" : "Score"}
        </Button>
        {onReview && (
          <Button
            variant="contained"
            disabled={progress.done === 0}
            onClick={() => onReview(runId)}
          >
            Review
          </Button>
        )}
      </Box>
      <Typography
        variant="body2"
        sx={{ mb: 1 }}
        color={running ? "info.main" : progress.run.exitCode ? "warning.main" : "text.primary"}
        data-testid="run-status"
      >
        {runStatus(progress)}
      </Typography>
      <LinearProgress
        variant={running && !progress.appStarted ? "indeterminate" : "determinate"}
        value={expected ? (100 * progress.done) / expected : 0}
      />
      {error && <Alert severity="error">{error}</Alert>}
      {progress.jobs.length > 0 && (
        <Box
          component="table"
          sx={{
            mt: 1,
            borderCollapse: "collapse",
            fontSize: 13,
            "& td": { pr: 2, py: 0.25, verticalAlign: "top" },
          }}
          data-testid="run-jobs"
        >
          <tbody>
            {progress.jobs.map((job) => (
              <tr key={`${job.case}|${job.model}|${job.option ?? ""}|${job.repeat}`}>
                <Box
                  component="td"
                  sx={{ color: JOB_STATE_COLOR[job.state], whiteSpace: "nowrap" }}
                >
                  {JOB_STATE_TEXT[job.state]}
                </Box>
                <td>{job.case}</td>
                <td>{job.option ?? ""}</td>
                <td>{modelName(job.model)}</td>
                <td>{progress.jobs.some((j) => j.repeat > 1) ? `#${job.repeat}` : ""}</td>
                <td>{job.seconds != null ? `${Math.round(job.seconds)}s` : ""}</td>
                <td>{job.costUsd != null ? usd(job.costUsd) : ""}</td>
                <Box component="td" sx={{ color: "error.main" }}>
                  {job.error ?? ""}
                </Box>
              </tr>
            ))}
          </tbody>
        </Box>
      )}
      {progress.run.logTail && (
        <Box
          component="details"
          sx={{ mt: 1 }}
          // Open on its own when the run ended with an error, since it says why.
          open={progress.run.state === "exited" && progress.run.exitCode !== 0}
        >
          <Typography component="summary" variant="caption" color="text.secondary">
            The run's log: {progress.run.log}
          </Typography>
          <Box
            component="pre"
            sx={{
              fontSize: 11,
              maxHeight: 220,
              overflow: "auto",
              background: "#111",
              p: 1,
              m: 0,
              whiteSpace: "pre-wrap",
            }}
            data-testid="run-log"
          >
            {progress.run.logTail}
          </Box>
        </Box>
      )}
      {progress.score.logTail && (
        <>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
            Scorer{" "}
            {scoring
              ? "running"
              : progress.score.state === "exited"
                ? `finished (exit code ${progress.score.exitCode ?? "?"})`
                : ""}
            : {progress.score.log}
          </Typography>
          <Box
            component="pre"
            sx={{
              fontSize: 11,
              maxHeight: 220,
              overflow: "auto",
              background: "#111",
              p: 1,
              m: 0,
              whiteSpace: "pre-wrap",
            }}
          >
            {progress.score.logTail}
          </Box>
        </>
      )}
    </Box>
  );
};

export const RunsTab = ({
  cases,
  flushSaves,
  isRepoFile,
  onReview,
}: {
  cases: EvalCase[];
  /** Saves any case edit still waiting; resolves to whether cases.json holds every edit. */
  flushSaves: () => Promise<boolean>;
  isRepoFile: boolean;
  onReview: (run: string) => void;
}) => {
  const enabled = cases.filter((c) => !c.disabled);
  const [chosenCases, setChosenCases] = useState<string[]>(() => enabled.map((c) => c.id));
  // The cases arrive after the first render when the page opens on this tab.
  const [casesSeen, setCasesSeen] = useState(cases.length > 0);
  if (!casesSeen && cases.length > 0) {
    setCasesSeen(true);
    setChosenCases(enabled.map((c) => c.id));
  }
  const [chosenModels, setChosenModels] = useState<string[]>(() =>
    MODEL_CATALOG.filter((m) => m.id !== LOCAL_DUMMY_MODEL_ID).map((m) => m.id),
  );
  const [repeats, setRepeats] = useState(1);
  const [concurrency, setConcurrency] = useState(1);
  const [history, setHistory] = useState<CostHistory | null>(null);
  const [credit, setCredit] = useState<{
    error?: string;
    limitRemaining?: number | null;
    usage?: number | null;
  } | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [shown, setShown] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [justStarted, setJustStarted] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api
      .getCostHistory()
      .then(setHistory)
      .catch((e: Error) => setError(e.message));
    api
      .getCredit()
      .then(setCredit)
      .catch((e: Error) => setCredit({ error: e.message }));
    api
      .listRuns()
      .then((data) => {
        setRuns(data.runs);
        setShown((s) => [...new Set([...data.active, ...s])]);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(refresh, [refresh]);

  const lineDrawings = useLineDrawings(cases);
  const estimate = useMemo(
    () =>
      history
        ? estimateCost(
            chosenCases,
            chosenModels,
            repeats,
            history,
            [LOCAL_DUMMY_MODEL_ID],
            (id) =>
              runsOfCase(
                cases.find((c) => c.id === id) ?? { tool: "" },
                optionsToRun(id, lineDrawings),
              ).length,
          )
        : null,
    [history, chosenCases, chosenModels, repeats, cases, lineDrawings],
  );
  const toggle = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  const start = async () => {
    setConfirm(false);
    setError(null);
    try {
      // The run reads cases.json from disk.
      if (!(await flushSaves())) {
        setError("A case edit could not be saved to cases.json; the Cases tab says why.");
        return;
      }
      const { runId } = await api.startRun({
        cases: chosenCases,
        models: chosenModels,
        repeats,
        concurrency,
        expected: estimate?.runCount,
      });
      setShown((s) => [runId, ...s.filter((x) => x !== runId)]);
      setJustStarted(runId);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const creditText =
    credit === null
      ? "reading…"
      : credit.error
        ? "credit unknown"
        : credit.limitRemaining === null || credit.limitRemaining === undefined
          ? "no limit set"
          : `${usd(credit.limitRemaining)} left`;

  const blocker = !chosenCases.length
    ? "Choose at least one case."
    : !chosenModels.length
      ? "Choose at least one model."
      : null;

  return (
    <Box sx={{ height: "100%", overflowY: "auto", p: 3 }}>
      <Alert severity="info" sx={{ mb: 2, maxWidth: "90ch" }}>
        This page might never be used. Normally, Claude does the runs, or you run a particular case
        from its page in the Cases tab.
      </Alert>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "minmax(320px, 1fr) minmax(280px, 380px)",
          gap: 4,
          maxWidth: 1300,
        }}
      >
        <Box>
          <Typography variant="h6" sx={{ fontSize: 16 }}>
            Cases
          </Typography>
          <Box sx={{ display: "flex", gap: 1, mb: 1 }}>
            <Button size="small" onClick={() => setChosenCases(enabled.map((c) => c.id))}>
              All enabled
            </Button>
            <Button size="small" onClick={() => setChosenCases([])}>
              None
            </Button>
          </Box>
          {!isRepoFile && (
            <Alert severity="info" sx={{ mb: 1 }}>
              The page is editing a copy of the cases, but a run always uses the repo's
              tests/model-evals/cases.json.
            </Alert>
          )}
          {(() => {
            const grouped = groupCasesByTool(cases, TOOLS);
            const checkbox = (c: EvalCase, toolTitle: string) => (
              <FormControlLabel
                key={c.id}
                sx={{ display: "flex" }}
                disabled={c.disabled === true}
                control={
                  <Checkbox
                    size="small"
                    checked={chosenCases.includes(c.id)}
                    onChange={() => setChosenCases(toggle(chosenCases, c.id))}
                    inputProps={{ "aria-label": c.id }}
                  />
                }
                label={
                  <span>
                    {caseTitle(c, toolTitle)}
                    {c.disabled ? " (disabled)" : ""}
                    <Typography component="span" variant="caption" color="text.secondary">
                      {"  "}
                      {c.id}
                    </Typography>
                  </span>
                }
              />
            );
            return (
              <>
                {grouped.sections.flatMap(({ section, title, tools }) =>
                  tools
                    .filter((t) => t.cases.length)
                    .map(({ tool, cases: indexes }) => (
                      <Box key={`${section}-${tool.id}`} sx={{ mb: 1 }}>
                        <Typography variant="overline" color="text.secondary">
                          {title ? `${title} · ${tool.title}` : tool.title}
                        </Typography>
                        {indexes.map((i) => checkbox(cases[i], tool.title))}
                      </Box>
                    )),
                )}
                {grouped.unknownTool.length > 0 && (
                  <Box sx={{ mb: 1 }}>
                    <Typography variant="overline" color="text.secondary">
                      Tool not in the app
                    </Typography>
                    {grouped.unknownTool.map((i) => checkbox(cases[i], cases[i].tool))}
                  </Box>
                )}
              </>
            );
          })()}
        </Box>
        <Box>
          <Typography variant="h6" sx={{ fontSize: 16 }}>
            Models
          </Typography>
          {MODEL_CATALOG.map((m) => (
            <FormControlLabel
              key={m.id}
              sx={{ display: "flex" }}
              control={
                <Checkbox
                  size="small"
                  checked={chosenModels.includes(m.id)}
                  onChange={() => setChosenModels(toggle(chosenModels, m.id))}
                  inputProps={{ "aria-label": m.id }}
                />
              }
              label={
                <span>
                  {m.name}{" "}
                  <Typography component="span" variant="caption" color="text.secondary">
                    {m.id}
                  </Typography>
                </span>
              }
            />
          ))}
          <Box sx={{ display: "flex", gap: 2, mt: 2, alignItems: "flex-start" }}>
            <TextField
              label="Repeats"
              type="number"
              size="small"
              value={repeats}
              onChange={(e) =>
                setRepeats(Math.max(1, Math.min(10, Math.round(Number(e.target.value)) || 1)))
              }
              sx={{ width: 100 }}
            />
            <TextField
              select
              label="Concurrency"
              size="small"
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value))}
              sx={{ width: 230 }}
              inputProps={{ "data-testid": "run-concurrency" }}
              helperText={`Runs in flight at once. On a small balance (${creditText}) two paid requests at once can get OpenRouter's 402 "in-flight budget".`}
            >
              {[1, 2, 3, 4].map((n) => (
                <MenuItem key={n} value={n}>
                  {n}
                </MenuItem>
              ))}
            </TextField>
          </Box>
          <Box sx={{ mt: 2, p: 2, background: "rgba(255,255,255,0.04)", borderRadius: 1 }}>
            {estimate && (
              <Typography variant="body2" data-testid="cost-estimate">
                {estimate.runCount} runs, about <b>{usd(estimate.runsUsd)}</b> for the models
                {estimate.guessed
                  ? ` (${estimate.guessed} case/model pair(s) never run before, guessed)`
                  : ", from past runs"}
                , plus about {usd(estimate.scoringUsd)} to score.
              </Typography>
            )}
            <Typography variant="body2" sx={{ mt: 1 }} data-testid="credit">
              {credit === null
                ? "Reading the key's credit…"
                : credit.error
                  ? `Credit unknown: ${credit.error}`
                  : `Key credit left: ${credit.limitRemaining === null || credit.limitRemaining === undefined ? "no limit set" : usd(credit.limitRemaining)}; used so far ${usd(credit.usage ?? 0)}.`}
            </Typography>
          </Box>
          {blocker && (
            <Alert severity="info" sx={{ mt: 2 }}>
              {blocker}
            </Alert>
          )}
          <Button
            variant="contained"
            sx={{ mt: 2 }}
            disabled={!!blocker}
            onClick={() => (estimate && estimate.runsUsd > 0 ? setConfirm(true) : void start())}
            data-testid="start-run"
          >
            Start run
          </Button>
        </Box>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}

      <Typography variant="h6" sx={{ fontSize: 16, mt: 4, mb: 1 }}>
        Runs
      </Typography>
      {shown.map((id) => (
        <RunProgress key={id} runId={id} onReview={onReview} scrollOnMount={id === justStarted} />
      ))}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
        {runs
          .filter((r) => !shown.includes(r.id))
          .map((r) => (
            <Box key={r.id} sx={{ display: "flex", alignItems: "center", gap: 2 }}>
              <Typography variant="body2" sx={{ fontFamily: "monospace", minWidth: 260 }}>
                {r.id}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ minWidth: 300 }}>
                {r.runCount}
                {r.expected ? ` of ${r.expected}` : ""} runs{r.hasScores ? ", scored" : ""}
                {r.ratedCount ? `, ${r.ratedCount} rated` : ""};{" "}
                {new Date(r.modified).toLocaleString()}
              </Typography>
              <Button size="small" onClick={() => setShown((s) => [r.id, ...s])}>
                Progress & score
              </Button>
              <Button size="small" onClick={() => onReview(r.id)}>
                Review
              </Button>
            </Box>
          ))}
      </Box>

      <Dialog open={confirm} onClose={() => setConfirm(false)}>
        <DialogTitle>Spend about {estimate ? usd(estimate.runsUsd) : "?"}?</DialogTitle>
        <DialogContent>
          {estimate?.runCount} runs of {chosenCases.length} case(s) on {chosenModels.length}{" "}
          model(s), {repeats} time(s) each, from the key in
          BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS.
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(false)}>Cancel</Button>
          <Button variant="contained" onClick={() => void start()} data-testid="confirm-start">
            Start
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
