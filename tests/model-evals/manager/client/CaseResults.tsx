// The case page's Results: every run of one case from every run folder, newest
// first, to rate in place, and starting a new run of the case.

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
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { MODEL_CATALOG } from "../../../../lib/modelsCatalog";
import { LOCAL_DUMMY_MODEL_ID } from "../../../../lib/localModels";
import { caseHeading, type EvalCase } from "../shared/caseModel";
import { estimateCost, runsOfCase, type CostHistory, type Rating } from "../shared/runModel";
import { api, type CaseRunFolder } from "./api";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { optionsToRun, useLineDrawings } from "./lineDrawings";
import { LIST_COLOR, toolIcon } from "./sectionStyle";
import {
  EMPTY,
  InputStrip,
  modelName,
  outputImages,
  ParamChips,
  typedTexts,
  RatingCard,
  useRatingKeys,
  Viewer,
} from "./reviewParts";
import { inputsNote, inputsVary, runInputs, whatWasSent, type Output } from "./reviewInputs";
import { RunProgress } from "./RunsTab";
import {
  differingSettings,
  groupIntoSections,
  runSettings,
  summarizeRuns,
  VARIES,
  type ResultSection,
  type RunSetting,
} from "./resultSections";
import { IMPROVE_QUALITY_OPTION_PARAM } from "../shared/runModel";

interface CaseOutput extends Output {
  runId: string;
  /** The group the run is shown in, or null for a tool whose runs are one group. */
  section: ResultSection | null;
  /** The settings the run was given (runSettings). */
  settings: RunSetting[];
}

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

const when = (folder: CaseRunFolder) =>
  new Date(folder.startedAt ?? folder.modified).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

/** Asks which models to run the case on and what it will cost, then starts the run. */
const RunCaseDialog = ({
  c,
  onClose,
  onStart,
}: {
  c: EvalCase;
  onClose: () => void;
  onStart: (models: string[], repeats: number) => void;
}) => {
  const [models, setModels] = useState(() =>
    MODEL_CATALOG.filter((m) => m.id !== LOCAL_DUMMY_MODEL_ID).map((m) => m.id),
  );
  const [repeats, setRepeats] = useState(1);
  const [history, setHistory] = useState<CostHistory | null>(null);
  useEffect(() => {
    api
      .getCostHistory()
      .then(setHistory)
      .catch(() => setHistory({ byCaseAndModel: {}, byModel: {} }));
  }, []);
  const lineDrawings = useLineDrawings([c]);
  const runsPerCase = runsOfCase(c, optionsToRun(c.id, lineDrawings)).length;
  const estimate = history
    ? estimateCost([c.id], models, repeats, history, [LOCAL_DUMMY_MODEL_ID], () => runsPerCase)
    : null;
  return (
    <Dialog open onClose={onClose} data-testid="run-case-dialog">
      <DialogTitle>Run this case</DialogTitle>
      <DialogContent>
        {MODEL_CATALOG.map((m) => (
          <FormControlLabel
            key={m.id}
            sx={{ display: "flex" }}
            control={
              <Checkbox
                size="small"
                checked={models.includes(m.id)}
                onChange={() =>
                  setModels(
                    models.includes(m.id) ? models.filter((x) => x !== m.id) : [...models, m.id],
                  )
                }
                inputProps={{ "aria-label": m.id }}
              />
            }
            label={m.name}
          />
        ))}
        <TextField
          select
          size="small"
          label="Times on each model"
          value={repeats}
          onChange={(e) => setRepeats(Number(e.target.value))}
          sx={{ mt: 2, width: 200 }}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <MenuItem key={n} value={n}>
              {n}
            </MenuItem>
          ))}
        </TextField>
        <Typography variant="body2" sx={{ mt: 2 }} data-testid="run-case-estimate">
          {estimate
            ? `${estimate.runCount} run(s), about ${usd(estimate.runsUsd)}${estimate.guessed ? " (guessed: some models never ran this case)" : ""}.`
            : "Working out the cost…"}
        </Typography>
        {runsPerCase > 1 && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1, maxWidth: "50ch" }}>
            How Much to Do is not set, so each model runs once with each of its {runsPerCase}{" "}
            options.
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          disabled={!models.length}
          onClick={() => onStart(models, repeats)}
          data-testid="run-case-start"
        >
          Start
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const Label = ({ children }: { children: string }) => (
  <Typography
    variant="caption"
    color="text.secondary"
    sx={{ display: "block", fontWeight: 600, mt: 1.5, mb: 0.5 }}
  >
    {children}
  </Typography>
);

const preSx = {
  m: 0,
  p: 1.25,
  borderRadius: 1,
  background: "rgba(0,0,0,0.35)",
  fontSize: 12.5,
  lineHeight: 1.5,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  fontFamily: "ui-monospace, Consolas, monospace",
} as const;

/**
 * What one run folder's runs of a case were given: the pictures, the tool's
 * parameters, the exact prompt, and each model's other request settings.
 * Folded away except for the newest run.
 */
const WhatWasSent = ({
  folder,
  outputs,
  c,
  open,
}: {
  folder: CaseRunFolder;
  outputs: CaseOutput[];
  /** The case as this run ran it, when the run kept a copy. */
  c: EvalCase;
  open: boolean;
}) => {
  const { prompts, settings } = whatWasSent(outputs);
  const inputs = runInputs(folder.id, outputs[0], c);
  const tool = TOOLS.find((t) => t.id === c.tool);
  const several = prompts.length > 1;
  return (
    <Box
      component="details"
      open={open}
      data-testid={`what-was-sent-${folder.id}`}
      sx={{
        mb: 1.5,
        px: 1.5,
        py: 1,
        borderRadius: 1.5,
        background: "rgba(255,255,255,0.03)",
        border: "1px solid rgba(255,255,255,0.07)",
        "& > summary": { cursor: "pointer", fontSize: 13, fontWeight: 600 },
      }}
    >
      <summary>What the models were given</summary>
      <Box sx={{ display: "flex", gap: 3, alignItems: "flex-start", flexWrap: "wrap", mt: 1 }}>
        {inputs.inputs.length > 0 && (
          <InputStrip inputs={inputs.inputs} note={inputsNote(folder.id, outputs, c)} />
        )}
        <Box sx={{ flex: 1, minWidth: 320 }}>
          <Label>Tool and its settings</Label>
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>
            <Typography variant="body2">{tool?.title ?? c.tool}</Typography>
            <ParamChips c={c} />
          </Box>
          {!folder.caseSnapshot && (
            <Typography variant="caption" color="warning.main">
              This run kept no copy of the case, so these are its settings as they are now.
            </Typography>
          )}
          <Label>{several ? "The exact prompts" : "The exact prompt"}</Label>
          {prompts.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              Not recorded.
            </Typography>
          )}
          {prompts.map((p) => (
            <Box key={p.text} sx={{ mb: 1 }}>
              {several && (
                <Typography variant="caption" color="text.secondary">
                  {p.models.map(modelName).join(", ")}:
                </Typography>
              )}
              <Box component="pre" sx={preSx} data-testid="prompt-used">
                {p.text}
              </Box>
            </Box>
          ))}
          <Label>Other settings sent</Label>
          {settings.map((s) => (
            <Box key={s.model} sx={{ mb: 1 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {modelName(s.model)}
              </Typography>
              {s.settings === null ? (
                <Typography variant="caption" color="text.secondary">
                  Not recorded: this run is older than the recording of request settings.
                </Typography>
              ) : (
                <>
                  <Box
                    component="table"
                    sx={{ fontSize: 12.5, "& td": { pr: 2, verticalAlign: "top" } }}
                  >
                    <tbody>
                      {s.settings.map(([k, v]) => (
                        <tr key={k}>
                          <Box component="td" sx={{ color: "text.secondary" }}>
                            {k}
                          </Box>
                          <Box
                            component="td"
                            sx={{ fontFamily: "ui-monospace, Consolas, monospace" }}
                          >
                            {v}
                          </Box>
                        </tr>
                      ))}
                    </tbody>
                  </Box>
                  <Box component="details" sx={{ mt: 0.5, fontSize: 12 }}>
                    <Box component="summary" sx={{ cursor: "pointer", color: "text.secondary" }}>
                      The whole request
                    </Box>
                    <Box component="pre" sx={preSx}>
                      {JSON.stringify(s.request, null, 2)}
                    </Box>
                  </Box>
                </>
              )}
            </Box>
          ))}
        </Box>
      </Box>
    </Box>
  );
};

/** Settings as "Label: value" lines; a value that varies is in a muted color. */
const SettingLines = ({
  settings,
}: {
  settings: { key: string; label: string; value: string }[];
}) => (
  <Box component="table" sx={{ fontSize: 12.5, "& td": { pr: 1.5, verticalAlign: "top" } }}>
    <tbody>
      {settings.map((s) => (
        <tr key={s.key} data-testid={`summary-setting-${s.key}`}>
          <Box component="td" sx={{ color: "text.secondary", whiteSpace: "nowrap" }}>
            {s.label}
          </Box>
          <Box
            component="td"
            sx={{ color: s.value === VARIES ? "text.secondary" : "text.primary" }}
          >
            {s.value}
          </Box>
        </tr>
      ))}
    </tbody>
  </Box>
);

/**
 * The top right of the pane: the pictures the runs were given, each setting
 * and the prompt, each with its value when every run had the same one.
 */
const RunsSummary = ({ outputs, c }: { outputs: CaseOutput[]; c: EvalCase }) => {
  const summary = summarizeRuns(
    outputs.map((o) => ({ settings: o.settings, prompt: o.run?.promptUsed })),
  );
  const inputs = inputsVary(outputs) ? null : runInputs(outputs[0].runId, outputs[0], c).inputs;
  return (
    <Box
      data-testid="runs-summary"
      sx={{
        width: 440,
        flexShrink: 0,
        p: 1.5,
        borderRadius: 1.5,
        background: "rgba(255,255,255,0.03)",
        border: "1px solid rgba(255,255,255,0.07)",
      }}
    >
      {inputs === null ? (
        <>
          <Label>Pictures given</Label>
          <Typography variant="body2" color="text.secondary" data-testid="summary-inputs">
            {VARIES}
          </Typography>
        </>
      ) : (
        inputs.length > 0 && <InputStrip inputs={inputs} />
      )}
      <Label>Settings</Label>
      {summary.settings.length ? (
        <SettingLines settings={summary.settings} />
      ) : (
        <Typography variant="body2" color="text.secondary">
          None besides the tool's defaults.
        </Typography>
      )}
      <Label>Prompt</Label>
      {summary.prompt === null ? (
        <Typography variant="body2" color="text.secondary">
          Not recorded.
        </Typography>
      ) : summary.prompt === VARIES ? (
        <Typography variant="body2" color="text.secondary" data-testid="summary-prompt">
          {VARIES}
        </Typography>
      ) : (
        <Box
          component="pre"
          sx={{ ...preSx, maxHeight: 220, overflowY: "auto" }}
          data-testid="summary-prompt"
        >
          {summary.prompt}
        </Box>
      )}
    </Box>
  );
};

/**
 * The heading over one group of an Improve Quality case's runs: the How Much
 * to Do option (or which other prompt the runs sent), the paragraph of the
 * prompt that puts a run in the group, and the settings every run in the group had.
 */
const GroupHeading = ({ section, items }: { section: ResultSection; items: CaseOutput[] }) => {
  const summary = summarizeRuns(
    items.map((o) => ({ settings: o.settings, prompt: o.run?.promptUsed })),
  );
  const same = summary.settings.filter(
    (s) => s.value !== VARIES && s.key !== `params.${IMPROVE_QUALITY_OPTION_PARAM}`,
  );
  const prompt = section.paragraph ?? (summary.prompt === VARIES ? null : summary.prompt);
  return (
    <Box sx={{ mb: 1.5, pb: 1, borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
      <Typography component="h3" sx={{ fontSize: 17, fontWeight: 600 }}>
        {section.option ? `How Much to Do: ${section.heading}` : section.heading}
      </Typography>
      {same.length > 0 && <SettingLines settings={same} />}
      {prompt ? (
        <Box component="details" sx={{ mt: 0.5, fontSize: 12.5 }}>
          <Box component="summary" sx={{ cursor: "pointer", color: "text.secondary" }}>
            {section.paragraph ? "The prompt's first paragraph" : "The prompt"}
          </Box>
          <Box component="pre" sx={preSx} data-testid="group-prompt">
            {prompt}
          </Box>
        </Box>
      ) : (
        summary.prompt === VARIES && (
          <Typography variant="caption" color="text.secondary">
            The prompt differs between these runs; each run folder's details below show it.
          </Typography>
        )
      )}
    </Box>
  );
};

export const CaseResults = ({
  c,
  active,
  runDialogOpen,
  onCloseRunDialog,
  runningId = null,
  onStarted,
  runFilter = null,
  onResultsChanged,
}: {
  c: EvalCase;
  /** Whether this panel is the one showing, so the rating keys apply. */
  active: boolean;
  runDialogOpen?: boolean;
  onCloseRunDialog?: () => void;
  /** The run of this case started from this page, if any; kept by the caller across cases. */
  runningId?: string | null;
  onStarted?: (runId: string) => void;
  /** Show only this run folder's runs of the case. */
  runFilter?: string | null;
  /** Called after a rating has been saved, and when a run of the case brings new results. */
  onResultsChanged?: () => void;
}) => {
  const [folders, setFolders] = useState<CaseRunFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState(0);
  const [viewing, setViewing] = useState(false);
  // Whether the run in progress was started from this pane just now: only then
  // does its progress scroll into view, so that opening a case never scrolls.
  const [startedHere, setStartedHere] = useState(false);
  const noteRefs = useRef(new Map<string, HTMLInputElement>());
  // Ratings by run folder, then by output folder.
  const [ratings, setRatings] = useState<Record<string, Record<string, Rating>>>({});
  const ratingsRef = useRef(ratings);
  ratingsRef.current = ratings;

  const load = useCallback(() => {
    api
      .getCaseHistory(c.id)
      .then((data) => {
        setFolders(data.runs);
        setRatings(Object.fromEntries(data.runs.map((f) => [f.id, f.ratings])));
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [c.id]);
  useEffect(() => {
    setFolders(null);
    setFocus(0);
    load();
  }, [load]);

  const shownFolders = useMemo(
    () => (folders && runFilter ? folders.filter((f) => f.id === runFilter) : folders),
    [folders, runFilter],
  );
  // The runs in their groups (for Improve Quality, one per How Much to Do
  // option), and within a group by run folder, newest first; `outputs` is that
  // order, which the rating keys move through.
  const groups = useMemo(() => {
    const all = (shownFolders ?? []).flatMap((f) =>
      [...f.runs]
        .sort(
          (a, b) =>
            (a.run?.model ?? "").localeCompare(b.run?.model ?? "") ||
            (a.run?.repeat ?? 0) - (b.run?.repeat ?? 0),
        )
        .map(({ folder, run }) => ({ f, folder, run })),
    );
    return groupIntoSections(c.tool, all, (o) => o.run?.promptUsed).map(({ section, items }) => ({
      section,
      items: items.map(
        ({ f, folder, run }): CaseOutput => ({
          runId: f.id,
          folder,
          run,
          caseId: c.id,
          score: f.scores.find((s) => s.folder === folder),
          images: outputImages(f.id, folder, run),
          section,
          settings: runSettings(run, f.caseSnapshot ?? c, section),
        }),
      ),
    }));
  }, [shownFolders, c]);
  const outputs = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const lineDrawings = useLineDrawings([c]);
  const keyOf = (o: CaseOutput) => `${o.runId}/${o.folder}`;
  const ratingOf = (o: CaseOutput) => ratingsRef.current[o.runId]?.[o.folder] ?? EMPTY;

  const rate = (o: CaseOutput, change: Partial<Rating>) => {
    const before = ratingsRef.current[o.runId]?.[o.folder];
    const next = { ...EMPTY, ...before, ...change };
    const put = (r: Rating) => {
      ratingsRef.current = {
        ...ratingsRef.current,
        [o.runId]: { ...ratingsRef.current[o.runId], [o.folder]: r },
      };
      setRatings(ratingsRef.current);
    };
    put(next);
    api
      .saveRating(o.runId, o.folder, next)
      .then(() => onResultsChanged?.())
      .catch((e: Error) => {
        setError(`Rating of ${o.folder} not saved: ${e.message}`);
        put(before ?? EMPTY);
      });
  };

  useRatingKeys({
    outputs,
    focus,
    setFocus,
    ratingOf,
    rate,
    autoAdvance: true,
    setViewing,
    noteOf: (o) => noteRefs.current.get(keyOf(o)),
    enabled: active,
  });
  const focused = outputs[Math.min(focus, outputs.length - 1)];

  const start = (models: string[], repeats: number) => {
    onCloseRunDialog?.();
    const expected =
      runsOfCase(c, optionsToRun(c.id, lineDrawings)).length * models.length * repeats;
    api
      .startRun({
        cases: [c.id],
        models,
        repeats,
        concurrency: Math.min(2, expected),
        expected,
      })
      .then(({ runId }) => {
        setStartedHere(true);
        onStarted?.(runId);
      })
      .catch((e: Error) => setError(e.message));
  };

  // Reload the list as each run of the case finishes, so its pictures show at
  // once. The case list's counts are read again once, when the whole run is
  // over, since that reads every run folder.
  const doneSeen = useRef(-1);
  const runOver = useRef(false);
  const onProgress = (p: { done: number; run: { state: string } }) => {
    if (p.done !== doneSeen.current) {
      doneSeen.current = p.done;
      load();
    }
    const over = p.run.state !== "running";
    if (over && !runOver.current) onResultsChanged?.();
    runOver.current = over;
  };

  // The newest run folder's details open, in the first group that has it.
  const newestFolder = shownFolders?.[0]?.id;
  const newest = outputs.find((o) => o.runId === newestFolder) as CaseOutput;
  const typed = typedTexts(c);
  const Icon = toolIcon(c.tool);
  const heading = caseHeading(c, TOOLS.find((t) => t.id === c.tool)?.title ?? c.tool);
  return (
    <Box>
      <Box sx={{ display: "flex", gap: 3, alignItems: "flex-start", mb: 2.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
            <Icon sx={{ color: LIST_COLOR, fontSize: 18 }} />
            <Tooltip title={`id: ${c.id} · tool: ${c.tool}`} placement="top-start">
              <Typography
                component="h2"
                sx={{ fontSize: 15, fontWeight: 600, color: "text.secondary" }}
              >
                {heading}
              </Typography>
            </Tooltip>
            <ParamChips c={c} />
          </Box>
          {/* What the person typed is what a reviewer reads first, so it is the
              largest text here. */}
          {typed.map((t) => (
            <Box key={t.label} sx={{ mt: 1.25, maxWidth: "70ch" }} data-testid="typed-text">
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
                {t.label}
              </Typography>
              <Typography sx={{ fontSize: 22, lineHeight: 1.35, fontWeight: 500 }}>
                {t.text}
              </Typography>
            </Box>
          ))}
          {c.about && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
              {c.about}
            </Typography>
          )}
          {c.judge && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75, maxWidth: "80ch" }}>
              <Box component="span" sx={{ color: "text.secondary", fontWeight: 600 }}>
                Judge rubric:{" "}
              </Box>
              {c.judge}
            </Typography>
          )}
        </Box>
        {outputs.length > 0 && <RunsSummary outputs={outputs} c={c} />}
      </Box>
      {error && (
        <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {runningId && (
        <RunProgress
          key={runningId}
          runId={runningId}
          onProgress={onProgress}
          scrollOnMount={startedHere}
        />
      )}
      {shownFolders === null ? (
        <Typography color="text.secondary">Reading this case's runs…</Typography>
      ) : !shownFolders.length ? (
        <Typography color="text.secondary">
          {runFilter
            ? "This case is not in the chosen run folder."
            : "This case has not run yet. Run this case, above, runs it on the models you choose."}
        </Typography>
      ) : (
        groups.map(({ section, items: inGroup }) => (
          <Box
            key={section?.key ?? "all"}
            sx={{ mb: section ? 4 : 0 }}
            data-testid={section ? `result-group-${section.key}` : undefined}
          >
            {section && <GroupHeading section={section} items={inGroup} />}
            {shownFolders
              .filter((f) => inGroup.some((o) => o.runId === f.id))
              .map((f) => {
                const items = inGroup.filter((o) => o.runId === f.id);
                const groupSettings = inGroup.map((o) => o.settings);
                // A pass or fail with no number still counts as reviewed.
                const reviewed = items.filter((o) => {
                  const r = ratings[f.id]?.[o.folder];
                  return r?.rating != null || r?.verdict != null;
                }).length;
                return (
                  <Box
                    key={f.id}
                    sx={{ mb: 3 }}
                    data-testid={`case-run-${f.id}${section ? `-${section.key}` : ""}`}
                  >
                    <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 1 }}>
                      {when(f)}
                      <Typography
                        component="span"
                        variant="caption"
                        color="text.secondary"
                        sx={{ ml: 1.5, fontFamily: "monospace" }}
                      >
                        {f.id}
                      </Typography>
                      <Typography
                        component="span"
                        variant="caption"
                        color="text.secondary"
                        sx={{ ml: 1.5 }}
                      >
                        {reviewed} of {items.length} reviewed
                      </Typography>
                    </Typography>
                    <Box
                      sx={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                        gap: 2,
                      }}
                    >
                      {items.map((o) => {
                        const i = outputs.indexOf(o);
                        return (
                          <RatingCard
                            key={keyOf(o)}
                            c={c}
                            output={o}
                            runId={o.runId}
                            settings={differingSettings(
                              o.settings,
                              groupSettings,
                              section ? [`params.${IMPROVE_QUALITY_OPTION_PARAM}`] : [],
                            )}
                            rating={ratings[o.runId]?.[o.folder] ?? EMPTY}
                            focused={active && focused !== undefined && keyOf(focused) === keyOf(o)}
                            onFocus={() => setFocus(i)}
                            onOpen={() => {
                              setFocus(i);
                              setViewing(true);
                            }}
                            onRate={(r) => rate(o, r)}
                            noteRef={(el) => {
                              if (el) noteRefs.current.set(keyOf(o), el);
                              else noteRefs.current.delete(keyOf(o));
                            }}
                          />
                        );
                      })}
                    </Box>
                    <Box sx={{ mt: 1.5 }}>
                      <WhatWasSent
                        folder={f}
                        outputs={items}
                        c={f.caseSnapshot ?? c}
                        open={items.includes(newest)}
                      />
                    </Box>
                  </Box>
                );
              })}
          </Box>
        ))
      )}
      {viewing && focused && (
        <Viewer
          output={focused}
          inputs={runInputs(focused.runId, focused, c).inputs}
          title={heading}
          rating={ratings[focused.runId]?.[focused.folder] ?? EMPTY}
          onClose={() => setViewing(false)}
        />
      )}
      {runDialogOpen && onCloseRunDialog && (
        <RunCaseDialog c={c} onClose={onCloseRunDialog} onStart={start} />
      )}
    </Box>
  );
};
