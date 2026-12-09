// The pieces of reviewing results that the Review tab and a case's Results
// share: the rating card, the full-size viewer, the rating keys, the inputs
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
import { checkerboard } from "./categoryStyle";
import { JUDGE_CHECK, type Output, type ViewerImage } from "./reviewInputs";
import { MagnifiedImage } from "./Magnifier";

export const EMPTY: Rating = { rating: null, verdict: null, note: "" };

export const modelName = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.name ?? id;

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
            {title} · {output.run ? modelName(output.run.model) : "?"} #{output.run?.repeat ?? "?"}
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

export const RatingCard = ({
  output,
  rating,
  focused,
  onFocus,
  onOpen,
  onRate,
  noteRef,
  checks,
}: {
  output: Output;
  /** What the scorer checks for this case (scorerChecks), for its badge. */
  checks: string[];
  rating: Rating;
  focused: boolean;
  onFocus: () => void;
  onOpen: () => void;
  onRate: (rating: Rating) => void;
  noteRef: (el: HTMLInputElement | null) => void;
}) => {
  const [note, setNote] = useState(rating.note);
  useEffect(() => setNote(rating.note), [rating.note]);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused]);
  const run = output.run;
  const s = output.score;
  const autoPassed = s?.passed;
  const findings = [
    ...(s?.failures ?? []),
    ...(s?.judgeProblems ? [`Judge: ${s.judgeProblems}`] : []),
  ];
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
          <Typography sx={{ fontSize: 14, fontWeight: 600, flex: 1, minWidth: 0 }} noWrap>
            {run ? modelName(run.model) : output.folder}
            <Box component="span" sx={{ color: "text.secondary", fontWeight: 400, ml: 0.75 }}>
              #{run?.repeat ?? "?"}
            </Box>
          </Typography>
        </Tooltip>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
        >
          {run?.costUsd !== undefined ? `$${run.costUsd.toFixed(3)}` : "$?"} ·{" "}
          {run?.seconds !== undefined ? `${run.seconds.toFixed(0)} s` : "? s"}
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
        {s && (
          <Box
            sx={{
              position: "absolute",
              left: 8,
              top: 8,
              display: "flex",
              gap: 0.5,
              pointerEvents: "none",
            }}
          >
            {/* With nothing to measure, a pass says only that a picture came
                back, so it is not shown; a failure still is. */}
            {(checks.length > 0 || !autoPassed) && (
              <Tooltip
                placement="bottom-start"
                title={
                  <Box>
                    <Box sx={{ fontWeight: 600, mb: 0.5 }}>The scorer checks that:</Box>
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
                  </Box>
                }
              >
                <Box
                  data-testid="scorer-badge"
                  sx={{
                    pointerEvents: "auto",
                    cursor: "help",
                    px: 0.75,
                    borderRadius: 1,
                    fontSize: 11.5,
                    fontWeight: 700,
                    lineHeight: "20px",
                    color: "#10151a",
                    background: autoPassed ? PASS : FAIL,
                    boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
                  }}
                >
                  {autoPassed ? "scorer pass" : "scorer fail"}
                </Box>
              </Tooltip>
            )}
            {s.judge !== undefined && (
              <Box
                sx={{
                  px: 0.75,
                  borderRadius: 1,
                  fontSize: 11.5,
                  fontWeight: 600,
                  lineHeight: "20px",
                  color: "#fff",
                  background: "rgba(10,14,18,0.78)",
                  fontVariantNumeric: "tabular-nums",
                  boxShadow: "0 2px 6px rgba(0,0,0,0.4)",
                }}
              >
                judge {s.judge}/10
              </Box>
            )}
          </Box>
        )}
      </Box>
      {run?.error && output.images.length > 0 && (
        <Typography variant="caption" sx={{ color: FAIL }}>
          {run.error}
        </Typography>
      )}
      {/* Always two lines tall, so the rating rows of a row of cards line up. */}
      <Box sx={{ height: "2.9em", fontSize: 12, lineHeight: 1.45 }}>
        {(findings.length > 0 || (s && scoreFacts(s))) && (
          <Tooltip
            placement="bottom-start"
            title={
              <Box>
                {findings.map((f, i) => (
                  <Box key={i}>{f}</Box>
                ))}
                {s && scoreFacts(s) && <Box sx={{ mt: 0.5, opacity: 0.8 }}>{scoreFacts(s)}</Box>}
              </Box>
            }
          >
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
                minHeight: 0,
              }}
            >
              {findings.length ? findings.join(" · ") : s && scoreFacts(s)}
            </Typography>
          </Tooltip>
        )}
      </Box>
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

/** The text a tool was given (its prompt or instructions), if the case sets one. */
export const promptOf = (c: EvalCase) => {
  const tool = TOOLS.find((t) => t.id === c.tool);
  const param = tool?.parameters.find(
    (p) => (p.type === "textarea" || p.type === "text") && c.params?.[p.name],
  );
  return param ? { label: param.label, text: c.params![param.name] } : null;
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
