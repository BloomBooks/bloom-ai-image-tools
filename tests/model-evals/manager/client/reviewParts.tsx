// The pieces of reviewing results that a case's Results pane uses: the
// rating card, the full-size viewer, the rating keys, the inputs
// strip and the case's details. A rating is saved to ratings.json in the run
// folder of the result it rates.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  MenuItem,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { MODEL_CATALOG } from "../../../../lib/modelsCatalog";
import type { EvalCase } from "../shared/caseModel";
import type { Rating } from "../shared/runModel";
import { runFileUrl, type RunJson, type Score } from "./api";
import { checkerboard } from "./sectionStyle";
import {
  costAndTime,
  JUDGE_CHECK,
  judgeLines,
  objectiveChecks,
  PICTURE_CHECK,
  scorerChecks,
  textProblems,
  type Output,
  type ViewerImage,
} from "./reviewInputs";
import SearchIcon from "@mui/icons-material/Search";
import { MagnifiedImage } from "./Magnifier";
import { AUTOSAVE_DELAY_MS } from "./autosave";
import { TextCompare } from "./TextCompare";

export const EMPTY: Rating = { rating: null, verdict: null, note: "" };

export const modelName = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.name ?? id;

/**
 * The model a run used, for its card. A run whose `model` is an experiment's
 * label rather than a model id still names the model it recorded, before the label.
 */
export const runModelName = (run: Pick<RunJson, "model" | "modelRecorded">): string => {
  if (MODEL_CATALOG.some((m) => m.id === run.model)) return modelName(run.model);
  const recorded = [...new Set(run.modelRecorded ?? [])];
  return recorded.length ? `${recorded.map(modelName).join(", ")} · ${run.model}` : run.model;
};

export const outputImages = (runId: string, folder: string, run: RunJson | null) => {
  const results = run?.results ?? [];
  const order = { result: 0, piece: 1, "source-sheet": 2 } as const;
  return [...results]
    .sort((a, b) => order[a.role] - order[b.role])
    .map((r) => ({
      label: `${r.file} (${r.width}x${r.height})`,
      url: runFileUrl(runId, `${folder}/${r.file}`),
    }));
};

const scoreFacts = (s: Score) =>
  [
    "size",
    "ssim",
    "ssimPlainEnlargement",
    "psnr",
    "psnrPlainEnlargement",
    "outsideChange",
    "pieces",
    "wordErrors",
  ]
    .filter((k) => s[k] !== undefined)
    .map((k) => `${k} ${String(s[k])}`)
    .join(" · ");

const isTyping = () => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
};

/** Full-size view of one output, compared with an input side by side or by flipping. */
export const Viewer = ({
  output,
  inputs,
  onClose,
  rating,
  title,
}: {
  output: Output;
  inputs: ViewerImage[];
  /** The case's title, for the heading. */
  title: string;
  onClose: () => void;
  rating: Rating;
}) => {
  const [imageIndex, setImageIndex] = useState(0);
  const [compareIndex, setCompareIndex] = useState(0);
  const [mode, setMode] = useState<"single" | "side" | "flip">(inputs.length ? "side" : "single");
  const [flipped, setFlipped] = useState(false);
  const image = output.images[Math.min(imageIndex, output.images.length - 1)];
  const compare = inputs[compareIndex];

  useEffect(() => {
    setImageIndex(0);
    setFlipped(false);
  }, [output.folder]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping()) return;
      if (event.key === "c" || event.key === "C") {
        setMode("flip");
        setFlipped((f) => !f);
      } else if (event.key === "s") setMode("side");
      else if (event.key === "x") setMode("single");
      else if (event.key === "]") setImageIndex((i) => (i + 1) % Math.max(1, output.images.length));
      else if (event.key === "[")
        setImageIndex((i) => (i - 1 + output.images.length) % Math.max(1, output.images.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [output.images.length]);

  const pane = (img: ViewerImage | undefined, caption: string) => (
    <Box
      sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", alignItems: "center" }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ mb: 0.5 }} noWrap>
        {caption}
      </Typography>
      {img ? (
        <Box
          component="img"
          src={img.url}
          sx={{ maxWidth: "100%", maxHeight: "calc(100vh - 140px)", objectFit: "contain" }}
        />
      ) : (
        <Typography color="text.secondary">
          No picture: {output.run?.error ?? "nothing saved"}
        </Typography>
      )}
    </Box>
  );

  return (
    <Dialog
      open
      fullScreen
      onClose={onClose}
      data-viewer
      PaperProps={{ sx: { background: "#111" } }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          p: 1,
          borderBottom: 1,
          borderColor: "divider",
          flexWrap: "wrap",
        }}
      >
        <Tooltip title={output.folder}>
          <Typography variant="subtitle2">
            {title} · {output.run ? runModelName(output.run) : "?"} #{output.run?.repeat ?? "?"}
          </Typography>
        </Tooltip>
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v) => v && setMode(v)}>
          <ToggleButton value="single">Result (x)</ToggleButton>
          <ToggleButton value="side" disabled={!inputs.length}>
            Side by side (s)
          </ToggleButton>
          <ToggleButton value="flip" disabled={!inputs.length}>
            Flip (c)
          </ToggleButton>
        </ToggleButtonGroup>
        {inputs.length > 0 && (
          <TextField
            select
            size="small"
            value={compareIndex}
            onChange={(e) => setCompareIndex(Number(e.target.value))}
            sx={{ minWidth: 240 }}
          >
            {inputs.map((input, i) => (
              <MenuItem key={i} value={i}>
                {input.label}
              </MenuItem>
            ))}
          </TextField>
        )}
        {output.images.length > 1 && (
          <Typography variant="caption">
            picture {imageIndex + 1} of {output.images.length} ([ and ])
          </Typography>
        )}
        <Box sx={{ flex: 1 }} />
        <Typography variant="body2">
          Rating {rating.rating ?? "–"} · {rating.verdict ?? "no verdict"}
        </Typography>
        <Button onClick={onClose}>Close (Esc)</Button>
      </Box>
      <Box sx={{ flex: 1, display: "flex", gap: 1, p: 1, minHeight: 0 }} data-testid="viewer">
        {mode === "side" && compare && pane(compare, compare.label)}
        {mode === "flip" && compare
          ? flipped
            ? pane(compare, `${compare.label}  (press c to flip back)`)
            : pane(image, `${image?.label ?? "result"}  (press c to flip)`)
          : pane(image, image?.label ?? "result")}
      </Box>
    </Dialog>
  );
};

export const PASS = "#5cc98a";
const FAIL = "#ef6f61";
export const FOCUS = "#d6bb7b";

/**
 * The rating keys (see KEY_HELP) for a list of outputs, one of which has the
 * focus. Keys can arrive faster than React renders, so the handler reads and
 * moves the focus, and reads the ratings, through refs that change at once.
 */
export const useRatingKeys = <O extends Output>({
  outputs,
  focus,
  setFocus,
  ratingOf,
  rate,
  autoAdvance,
  setViewing,
  noteOf,
  enabled = true,
}: {
  outputs: O[];
  focus: number;
  setFocus: (index: number) => void;
  /** Must read a ref, not render-time state, so quick keys see each other's ratings. */
  ratingOf: (output: O) => Rating;
  rate: (output: O, change: Partial<Rating>) => void;
  autoAdvance: boolean;
  setViewing: (viewing: boolean) => void;
  noteOf: (output: O) => HTMLInputElement | undefined;
  enabled?: boolean;
}) => {
  const focusRef = useRef(focus);
  focusRef.current = Math.min(focus, Math.max(0, outputs.length - 1));
  const moveFocus = useCallback(
    (to: number) => {
      focusRef.current = Math.max(0, Math.min(outputs.length - 1, to));
      setFocus(focusRef.current);
    },
    [outputs.length, setFocus],
  );
  // The callers pass new functions on every render; the handler uses the latest.
  const latest = useRef({ ratingOf, rate, noteOf });
  latest.current = { ratingOf, rate, noteOf };

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (isTyping() || event.ctrlKey || event.metaKey || event.altKey) return;
      // A dialog other than the full-size viewer (such as a run's) owns the keys.
      if (document.querySelector(".MuiDialog-root:not([data-viewer])")) return;
      const output = outputs[focusRef.current];
      if (!output) return;
      const { ratingOf, rate, noteOf } = latest.current;
      const current = ratingOf(output);
      if (/^[0-9]$/.test(event.key) || event.key === "t") {
        rate(output, { rating: event.key === "t" ? 10 : Number(event.key) });
        if (autoAdvance) moveFocus(focusRef.current + 1);
      } else if (event.key === "p")
        rate(output, { verdict: current.verdict === "pass" ? null : "pass" });
      else if (event.key === "f")
        rate(output, { verdict: current.verdict === "fail" ? null : "fail" });
      else if (event.key === "j" || event.key === "ArrowRight" || event.key === "ArrowDown")
        moveFocus(focusRef.current + 1);
      else if (event.key === "k" || event.key === "ArrowLeft" || event.key === "ArrowUp")
        moveFocus(focusRef.current - 1);
      else if (event.key === "Enter" || event.key === " ") setViewing(true);
      else if (event.key === "Escape") setViewing(false);
      else if (event.key === "n") {
        setViewing(false);
        // While the full-size viewer is open, its focus trap takes focus
        // straight back from the note. So focus now, so that keys typed at
        // once land in the note, and again once the viewer is gone.
        const note = noteOf(output);
        note?.focus();
        window.setTimeout(() => note?.focus(), 0);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [outputs, moveFocus, autoAdvance, setViewing, enabled]);

  return { moveFocus };
};

const MARK = { fail: "✗", con: "−", pro: "+", pass: "✓", note: "•", unchecked: "○" } as const;

const NoteLine = ({
  mark,
  color,
  text,
  detail,
}: {
  mark: string;
  color: string;
  text: string;
  detail?: string;
}) => (
  <Box sx={{ display: "flex", gap: 0.75, alignItems: "baseline" }}>
    <Box
      component="span"
      sx={{ color, fontWeight: 700, width: "1em", flexShrink: 0, textAlign: "center" }}
    >
      {mark}
    </Box>
    <Box sx={{ minWidth: 0 }}>
      <Box component="span" sx={{ color }}>
        {text}
      </Box>
      {detail && (
        <Box sx={{ color: "text.secondary", fontSize: 11.5, wordBreak: "break-word" }}>
          {detail}
        </Box>
      )}
    </Box>
  </Box>
);

/**
 * What is known about one result, a finding per line: the automatic checks it
 * failed, the AI judge's problems, the judge's strengths, then the checks it
 * passed. A check's line starts with ✗ or ✓, the judge's with − or +.
 */
const ResultNotes = ({ c, score }: { c: EvalCase | undefined; score: Score | undefined }) => {
  if (!score) return null;
  const checks = objectiveChecks(c, score);
  const { cons, pros, notes } = judgeLines(score);
  const facts = scoreFacts(score);
  return (
    <Box
      sx={{
        fontSize: 12.5,
        lineHeight: 1.45,
        display: "flex",
        flexDirection: "column",
        gap: 0.4,
        // About ten lines; a longer list scrolls.
        maxHeight: "15.5em",
        overflowY: "auto",
        flexShrink: 0,
        pr: 0.5,
      }}
      data-testid="result-notes"
    >
      {checks
        .filter((l) => l.passed === false)
        .map((l, i) => (
          <NoteLine key={`f${i}`} mark={MARK.fail} color={FAIL} text={l.label} detail={l.detail} />
        ))}
      {cons.map((t, i) => (
        <NoteLine key={`c${i}`} mark={MARK.con} color={FAIL} text={t} />
      ))}
      {notes.map((t, i) => (
        <NoteLine key={`n${i}`} mark={MARK.note} color="text.secondary" text={t} />
      ))}
      {pros.map((t, i) => (
        <NoteLine key={`p${i}`} mark={MARK.pro} color={PASS} text={t} />
      ))}
      {checks
        // Every scored result with a picture passes this one, so only its failure is news.
        .filter((l) => l.passed !== false && l.label !== PICTURE_CHECK.label)
        .map((l, i) => (
          <NoteLine
            key={`s${i}`}
            mark={l.passed ? MARK.pass : MARK.unchecked}
            color={l.passed ? PASS : "text.secondary"}
            text={l.passed ? l.label : `${l.label} (not judged yet, so not checked)`}
          />
        ))}
      {facts && <Box sx={{ color: "text.secondary", fontSize: 11, mt: 0.25 }}>{facts}</Box>}
    </Box>
  );
};

export const RatingCard = ({
  output,
  rating,
  focused,
  onFocus,
  onOpen,
  onRate,
  noteRef,
  c,
  runId,
  settings = [],
}: {
  output: Output;
  /** Settings of this run that differ from other runs beside it, for its title. */
  settings?: { key: string; label: string; value: string }[];
  /** The run folder the result is in, for finding its failed text. */
  runId: string;
  /** The case, for what the scorer checks and what the AI judge scored. */
  c: EvalCase | undefined;
  rating: Rating;
  focused: boolean;
  onFocus: () => void;
  onOpen: () => void;
  onRate: (rating: Rating) => void;
  noteRef: (el: HTMLInputElement | null) => void;
}) => {
  const [note, setNote] = useState(rating.note);
  useEffect(() => setNote(rating.note), [rating.note]);
  // The note saves as it is typed, once the typing pauses.
  const latestRate = useRef({ rating, onRate });
  latestRate.current = { rating, onRate };
  useEffect(() => {
    if (note === latestRate.current.rating.note) return;
    const timer = window.setTimeout(() => {
      const { rating: now, onRate: save } = latestRate.current;
      if (note !== now.note) save({ ...now, note });
    }, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  const card = useRef<HTMLDivElement>(null);
  // Brings the card into view when the rating keys move to it. A card that is
  // focused as it appears (the first card, when a case opens) is left where it
  // is, so that a case opens at the top of its pane.
  const mounted = useRef(false);
  useEffect(() => {
    if (focused && mounted.current)
      card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    mounted.current = true;
  }, [focused]);
  const run = output.run;
  const s = output.score;
  const autoPassed = s?.passed;
  const checks = scorerChecks(c);
  const judgeRubric = c?.judge;
  const hasTextProblems = textProblems(s).length > 0;
  const [comparingText, setComparingText] = useState(false);
  return (
    <Box
      ref={card}
      onClick={onFocus}
      data-testid={`output-${output.folder}`}
      data-focused={focused ? "true" : "false"}
      sx={{
        minWidth: 0,
        p: 1.25,
        borderRadius: 2,
        background: focused ? "rgba(214,187,123,0.09)" : "rgba(255,255,255,0.025)",
        outline: focused ? `2px solid ${FOCUS}` : "1px solid rgba(255,255,255,0.07)",
        transition: "background 160ms cubic-bezier(0.22, 1, 0.36, 1)",
        display: "flex",
        flexDirection: "column",
        gap: 1,
      }}
    >
      <Box sx={{ display: "flex", alignItems: "baseline", gap: 1, minWidth: 0 }}>
        <Tooltip
          title={`${run?.model ?? "unknown model"} · ${output.folder}`}
          placement="top-start"
        >
          {/* Wraps rather than cut off: what tells two cards apart is often at the end. */}
          <Typography
            sx={{ fontSize: 14, fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
            data-testid="card-title"
          >
            {run ? runModelName(run) : output.folder}
            <Box component="span" sx={{ color: "text.secondary", fontWeight: 400, ml: 0.75 }}>
              #{run?.repeat ?? "?"}
            </Box>
            {settings.map((s) => (
              <Box
                key={s.key}
                component="span"
                sx={{ display: "block", fontWeight: 400, fontSize: 12.5, color: "text.secondary" }}
              >
                {s.label}:{" "}
                <Box component="span" sx={{ color: "text.primary" }}>
                  {s.value}
                </Box>
              </Box>
            ))}
          </Typography>
        </Tooltip>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
        >
          {costAndTime(run)}
        </Typography>
      </Box>
      <Box
        onDoubleClick={onOpen}
        title="Double-click or press Enter to open full size"
        sx={{
          ...checkerboard,
          position: "relative",
          aspectRatio: "4 / 3",
          borderRadius: 1.5,
          overflow: "hidden",
          display: "grid",
          gridTemplateColumns: output.images.length > 1 ? "1fr 1fr" : "1fr",
          // Rows that fill the box and no more. An "auto" row grows to the
          // picture's own height, and the box's overflow: hidden then cuts off
          // the bottom of a picture taller than 4:3.
          gridTemplateRows:
            output.images.length > 2 ? "repeat(2, minmax(0, 1fr))" : "minmax(0, 1fr)",
          gap: 0.5,
          placeItems: "center",
        }}
      >
        {output.images.length ? (
          output.images
            .slice(0, 4)
            .map((img, i) => (
              <MagnifiedImage
                key={i}
                src={img.url}
                alt={img.label}
                sx={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
              />
            ))
        ) : (
          <Typography variant="body2" sx={{ color: FAIL, p: 2, textAlign: "center" }}>
            {run?.error ?? "No picture saved."}
          </Typography>
        )}
      </Box>
      {/* Below the picture, never over it, and always one line tall so the
          rating rows of a row of cards line up. */}
      <Box sx={{ display: "flex", gap: 0.5, minHeight: 20 }} data-testid="score-badges">
        {s && (
          <>
            {/* Only a failure is shown; a pass is what the reviewer expects. */}
            {!autoPassed && (
              <Tooltip
                placement="bottom-start"
                title={
                  <Box>
                    <Box sx={{ fontWeight: 600, mb: 0.5 }}>The automatic checks:</Box>
                    {["A picture came back", ...checks].map((check) => (
                      <Box key={check}>
                        • {check}
                        {check === JUDGE_CHECK && s.judge === undefined
                          ? " (not judged yet, so not checked)"
                          : ""}
                      </Box>
                    ))}
                    {s.verdictBy === "human" && (
                      <Box sx={{ mt: 0.5, opacity: 0.8 }}>
                        Your pass or fail replaced its verdict.
                      </Box>
                    )}
                    {hasTextProblems && (
                      <Box sx={{ mt: 0.5, fontWeight: 600 }}>
                        Click to compare the text with what was expected.
                      </Box>
                    )}
                  </Box>
                }
              >
                <Box
                  data-testid="scorer-badge"
                  component={hasTextProblems ? "button" : "div"}
                  onClick={
                    hasTextProblems
                      ? (e: React.MouseEvent) => {
                          e.stopPropagation();
                          setComparingText(true);
                        }
                      : undefined
                  }
                  sx={{
                    all: "unset",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 0.5,
                    whiteSpace: "nowrap",
                    cursor: hasTextProblems ? "pointer" : "help",
                    "&:focus-visible": { outline: `2px solid ${FOCUS}` },
                    px: 0.75,
                    borderRadius: 1,
                    fontSize: 11.5,
                    fontWeight: 700,
                    lineHeight: "20px",
                    color: "#10151a",
                    background: FAIL,
                  }}
                >
                  Failed automatic checks
                  {hasTextProblems && <SearchIcon sx={{ fontSize: 15 }} />}
                </Box>
              </Tooltip>
            )}
            {s.judge !== undefined && (
              <Tooltip
                placement="bottom-start"
                title={
                  <Box>
                    <Box sx={{ fontWeight: 600, mb: 0.5 }}>What the AI judge scored:</Box>
                    {judgeRubric ?? "This case has no rubric now."}
                    {typeof s.judgeBy === "string" && (
                      <Box sx={{ mt: 0.5, opacity: 0.8 }}>Judged by {s.judgeBy}.</Box>
                    )}
                  </Box>
                }
              >
                <Box
                  data-testid="judge-badge"
                  sx={{
                    cursor: "help",
                    px: 0.75,
                    borderRadius: 1,
                    fontSize: 11.5,
                    fontWeight: 600,
                    lineHeight: "20px",
                    color: "#fff",
                    background: "rgba(255,255,255,0.1)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  AI judge: {s.judge}/10
                </Box>
              </Tooltip>
            )}
          </>
        )}
      </Box>
      {comparingText && (
        <TextCompare runId={runId} output={output} onClose={() => setComparingText(false)} />
      )}
      {run?.error && output.images.length > 0 && (
        <Typography variant="caption" sx={{ color: FAIL }}>
          {run.error}
        </Typography>
      )}
      <ResultNotes c={c} score={s} />
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "repeat(11, minmax(0, 1fr))",
          borderRadius: 1.5,
          overflow: "hidden",
          border: "1px solid rgba(255,255,255,0.1)",
        }}
      >
        {Array.from({ length: 11 }, (_, n) => {
          const on = rating.rating === n;
          return (
            <Box
              key={n}
              component="button"
              type="button"
              onClick={(e: React.MouseEvent) => {
                e.stopPropagation();
                onFocus();
                onRate({ ...rating, note, rating: on ? null : n });
              }}
              data-testid={`rate-${output.folder}-${n}`}
              aria-pressed={on}
              sx={{
                all: "unset",
                cursor: "pointer",
                textAlign: "center",
                py: 0.5,
                fontSize: 12.5,
                fontWeight: on ? 700 : 500,
                fontVariantNumeric: "tabular-nums",
                color: on ? "#10151a" : "text.secondary",
                // From red at 0 to green at 10, so a page of ratings reads at a glance.
                background: on ? `hsl(${n * 12}, 62%, 60%)` : "transparent",
                borderLeft: n ? "1px solid rgba(255,255,255,0.06)" : undefined,
                "&:hover": on
                  ? {}
                  : { background: "rgba(255,255,255,0.07)", color: "text.primary" },
                "&:focus-visible": { outline: `2px solid ${FOCUS}`, outlineOffset: -2 },
              }}
            >
              {n}
            </Box>
          );
        })}
      </Box>
      <Box sx={{ display: "flex", gap: 1, alignItems: "flex-start" }}>
        {(["pass", "fail"] as const).map((v) => {
          const on = rating.verdict === v;
          const color = v === "pass" ? PASS : FAIL;
          return (
            <Button
              key={v}
              size="small"
              onClick={(e) => {
                e.stopPropagation();
                onFocus();
                onRate({ ...rating, note, verdict: on ? null : v });
              }}
              sx={{
                minWidth: 52,
                borderRadius: 1.5,
                color: on ? "#10151a" : color,
                background: on ? color : "transparent",
                border: `1px solid ${on ? color : `${color}55`}`,
                "&:hover": { background: on ? color : `${color}1f` },
              }}
            >
              {v}
            </Button>
          );
        })}
      </Box>
      <TextField
        size="small"
        fullWidth
        multiline
        minRows={3}
        maxRows={12}
        placeholder="Note (n). Shift+Enter starts a new line."
        value={note}
        inputRef={noteRef}
        onFocus={onFocus}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== rating.note && onRate({ ...rating, note })}
        onKeyDown={(e) => {
          if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
            // Ends the note; the page's own Enter (open full size) must not see it.
            e.preventDefault();
            e.stopPropagation();
            (e.target as HTMLElement).blur();
          }
        }}
        sx={{ "& .MuiInputBase-root": { py: 0.5, fontSize: 13 } }}
        inputProps={{ "data-testid": `note-${output.folder}` }}
      />
    </Box>
  );
};

/** The tool's parameters as "Label: value", with the codes in cases.json in the tooltip. */
export const ParamChips = ({ c }: { c: EvalCase }) => {
  const tool = TOOLS.find((t) => t.id === c.tool);
  return (
    <>
      {Object.entries(c.params ?? {}).map(([name, value]) => {
        const param = tool?.parameters.find((p) => p.name === name);
        if (param?.type === "textarea" || param?.type === "text") return null;
        return (
          <Tooltip key={name} title={`"${name}": "${value}"`}>
            <Box
              component="span"
              sx={{
                px: 1,
                borderRadius: 1,
                fontSize: 12,
                lineHeight: "22px",
                background: "rgba(255,255,255,0.06)",
                color: "text.secondary",
                whiteSpace: "nowrap",
              }}
            >
              {param?.label ?? name}:{" "}
              <Box component="span" sx={{ color: "text.primary" }}>
                {value || "(empty)"}
              </Box>
            </Box>
          </Tooltip>
        );
      })}
    </>
  );
};

/**
 * What a person would have typed into the tool for this case: each text field
 * the case fills, with the field's label, in the order the tool shows them.
 */
export const typedTexts = (c: EvalCase) => {
  const tool = TOOLS.find((t) => t.id === c.tool);
  return (tool?.parameters ?? [])
    .filter((p) => (p.type === "textarea" || p.type === "text") && c.params?.[p.name])
    .map((p) => ({ label: p.label, text: c.params![p.name] }));
};

/** The pictures the runs were given, laid out in a row above the results. */
export const InputStrip = ({ inputs, note }: { inputs: ViewerImage[]; note?: string }) => (
  <Box sx={{ flexShrink: 0 }}>
    <Box sx={{ display: "flex", gap: 1.5 }}>
      {inputs.map((input) => (
        <Tooltip key={input.url} title={input.path ?? ""} placement="bottom">
          <Box sx={{ width: 132 }}>
            <Typography
              variant="caption"
              color="text.secondary"
              noWrap
              sx={{ display: "block", fontWeight: 600, mb: 0.5 }}
            >
              {input.label}
            </Typography>
            <MagnifiedImage
              src={input.url}
              alt={input.label}
              sx={{
                ...checkerboard,
                width: 132,
                height: 132,
                objectFit: "contain",
                display: "block",
                borderRadius: 1.5,
                boxShadow: "0 6px 18px rgba(0,0,0,0.35)",
              }}
            />
          </Box>
        </Tooltip>
      ))}
    </Box>
    {note && (
      <Typography
        variant="caption"
        color="warning.main"
        sx={{ display: "block", mt: 0.75, maxWidth: inputs.length * 144 }}
      >
        {note}
      </Typography>
    )}
  </Box>
);
