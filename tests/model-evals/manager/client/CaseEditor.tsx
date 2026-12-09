// The form for one case: what runs (tool, parameters, images) and what the
// scorer checks. Laid out in two columns so that a whole case fits on one
// large screen; each field's explanation is in the tooltip on its label.

import { useRef, useState, type ReactNode } from "react";
import {
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  IconButton,
  MenuItem,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import AddIcon from "@mui/icons-material/Add";
import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import ImageSearchOutlinedIcon from "@mui/icons-material/ImageSearchOutlined";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import EastIcon from "@mui/icons-material/East";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { getArtStylesByCategories } from "../../../../lib/artStyles";
import {
  EXPLICIT_ASPECT_RATIO_OPTIONS,
  MATCH_CONTAINER_ASPECT_RATIO,
  MATCH_IMAGE_ASPECT_RATIO,
} from "../../../../lib/aspectRatios";
import type { ToolParameter } from "../../../../types";
import {
  CATEGORIES,
  CATEGORY_TITLES,
  withoutReference,
  withReferenceName,
  type EvalCase,
  type Problem,
} from "../shared/caseModel";
import { fixtureUrl } from "./api";
import { categoryStyle, checkerboard } from "./categoryStyle";
import { FixturePicker } from "./FixturePicker";

// From the docstring of score_model_evals.py.
const HELP = {
  image: "The picture the tool edits. Tools that make a new picture take none.",
  references:
    "Reference images, attached in this order. The judge sees them after the image to edit.",
  referenceNames:
    "The name of the character in this reference. The model is sent it beside the picture, the way the app sends the name of a character in the Characters strip. Leave it empty for an unnamed reference.",
  textEdits:
    "OCR reads the source's text and the result's. Every new text must be present, every old text gone. A failed check fails the run whatever the judge says.",
  maxWordErrors:
    "With text edits: how many other words may differ between the source's text (with the edits made) and the result's. Catches a model that garbles text elsewhere. Default 0.",
  editRegion:
    "The box, in the source image's pixels, that the edit is meant to change. The scorer measures the mean change (0-255) outside it. Measured, not a pass/fail check. Drag on the image to draw it.",
  groundTruth:
    "The clean original that the damaged input was made from (Improve Quality). The scorer reports SSIM and PSNR of the result against it, beside a plain Lanczos enlargement of the input; scoring below the plain enlargement means the model moved or changed what was there. When set, the judge sees this and the result instead of the inputs.",
  expectedLongEdge:
    "Improve Quality: the result's long edge must be at least this many pixels, and its shape must match the input's within 1%.",
  expectText:
    "Phrases that must be readable (by OCR) in the result. A missing phrase fails the run.",
  expectedPieces: "For a tool that splits its result: how many pieces it must produce.",
  judge:
    "The rubric the judge model scores the result against, 0-10, naming what is wrong. Say which image is which (the order is: image to edit, references, result; or ground truth, result).",
  disabled: "A switched-off case stays in cases.json, and the spec and the scorer skip it.",
  id: "Names the run folders <id>--<model>--<repeat>: lowercase letters, digits and single hyphens.",
  category: "The scorer recommends one model per category.",
  about: "What this case tests, for the report.",
};

/** A field's name, with its explanation in a tooltip on the info icon. */
const Label = ({ text, help }: { text: string; help?: string }) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, mb: 0.75, minHeight: 18 }}>
    <Typography
      component="span"
      sx={{ fontSize: 12.5, fontWeight: 600, color: "text.secondary", letterSpacing: 0.1 }}
    >
      {text}
    </Typography>
    {help && (
      <Tooltip title={help} placement="top-start" enterDelay={150}>
        <InfoOutlinedIcon
          aria-label={help}
          sx={{ fontSize: 15, color: "text.secondary", opacity: 0.6, cursor: "help" }}
        />
      </Tooltip>
    )}
  </Box>
);

const Cell = ({
  label,
  help,
  span,
  children,
}: {
  label: string;
  help?: string;
  span?: boolean;
  children: ReactNode;
}) => (
  <Box sx={{ minWidth: 0, gridColumn: span ? "1 / -1" : undefined }}>
    <Label text={label} help={help} />
    {children}
  </Box>
);

const ProblemText = ({ problems, field }: { problems: Problem[]; field: string }) => (
  <>
    {problems
      .filter(
        (p) =>
          p.field === field || p.field?.startsWith(`${field}[`) || p.field?.startsWith(`${field}.`),
      )
      .map((p, i) => (
        <Typography
          key={i}
          variant="caption"
          sx={{ display: "block", color: p.severity === "error" ? "error.main" : "warning.main" }}
        >
          {p.message}
        </Typography>
      ))}
  </>
);

const SectionHeading = ({ children }: { children: ReactNode }) => (
  <Typography sx={{ fontSize: 15, fontWeight: 600, color: "text.primary", mb: 1.5 }}>
    {children}
  </Typography>
);

const TARGET_RESOLUTION_OPTIONS = [
  { value: "container", label: "container (the app's stored default; runs as HD)" },
  { value: "hd", label: "HD" },
  { value: "2k", label: "2K" },
  { value: "4k", label: "4K" },
];

const optionsFor = (param: ToolParameter): { value: string; label: string }[] | null => {
  switch (param.type) {
    case "select":
      return (param.options ?? []).map((o) => ({ value: o, label: o }));
    case "art-style":
      return getArtStylesByCategories(param.artStyleCategories, {
        excludeNone: param.excludeNoneStyle,
        excludeIds: param.excludeArtStyleIds,
      }).map((s) => ({ value: s.id, label: s.name }));
    case "target-resolution":
      return TARGET_RESOLUTION_OPTIONS;
    case "aspect-ratio":
      return [
        { value: MATCH_IMAGE_ASPECT_RATIO, label: "Match the image" },
        { value: MATCH_CONTAINER_ASPECT_RATIO, label: "Match the container" },
        ...EXPLICIT_ASPECT_RATIO_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
      ];
    default:
      return null;
  }
};

/** One tool parameter, edited with a control like the app's. Unset means the app's default. */
const ParamField = ({
  param,
  value,
  onChange,
}: {
  param: ToolParameter;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) => {
  const options = optionsFor(param);
  const defaultLabel =
    param.defaultValue !== undefined
      ? `App default: ${options?.find((o) => o.value === param.defaultValue)?.label ?? (param.defaultValue || "(empty)")}`
      : "Not set: the app's default";
  const wide = !options && param.type !== "checkbox";
  let control: ReactNode;
  if (param.type === "checkbox") {
    control = (
      <FormControlLabel
        control={
          <Checkbox
            checked={value === "true"}
            onChange={(e) => onChange(e.target.checked ? "true" : "false")}
          />
        }
        label={value === undefined ? "(not set)" : value}
      />
    );
  } else if (options) {
    const known = value === undefined || options.some((o) => o.value === value);
    control = (
      <TextField
        select
        size="small"
        fullWidth
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
        SelectProps={{ displayEmpty: true }}
        inputProps={{ "data-testid": `param-${param.name}` }}
        sx={
          value === undefined ? { "& .MuiSelect-select": { color: "text.secondary" } } : undefined
        }
      >
        <MenuItem value="">
          <em>{defaultLabel}</em>
        </MenuItem>
        {!known && <MenuItem value={value}>{value} (not an option)</MenuItem>}
        {options.map((o) => (
          <MenuItem key={o.value} value={o.value}>
            {o.label}
          </MenuItem>
        ))}
      </TextField>
    );
  } else {
    control = (
      <TextField
        size="small"
        fullWidth
        multiline={param.type === "textarea"}
        minRows={param.type === "textarea" ? 2 : undefined}
        maxRows={6}
        value={value ?? ""}
        placeholder={param.placeholder ?? (param.defaultValue ? defaultLabel : undefined)}
        onChange={(e) => onChange(e.target.value)}
        inputProps={{ "data-testid": `param-${param.name}` }}
      />
    );
  }
  return (
    <Cell
      label={param.label}
      span={wide}
      help={[`"${param.name}" (${param.type})`, param.defaultValue !== undefined && defaultLabel]
        .filter(Boolean)
        .join(". ")}
    >
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.5 }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>{control}</Box>
        {value !== undefined && (
          <Tooltip title="Remove from the case, so the app's default applies">
            <IconButton size="small" onClick={() => onChange(undefined)} sx={{ mt: 0.5 }}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Box>
    </Cell>
  );
};

const IMAGE_HEIGHT = 380;
const TILE = 170;

/** A picture's file name under fixtures/, with buttons to choose another and to remove it. */
const ImageFooter = ({
  path,
  onPick,
  onRemove,
}: {
  path: string;
  onPick: () => void;
  onRemove: () => void;
}) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, mt: 0.5, minWidth: 0 }}>
    <Typography
      variant="caption"
      color="text.secondary"
      noWrap
      sx={{ flex: 1, minWidth: 0 }}
      title={path}
    >
      {path.replace(/^fixtures\//, "")}
    </Typography>
    <Tooltip title="Choose another image">
      <IconButton size="small" onClick={onPick}>
        <ImageSearchOutlinedIcon sx={{ fontSize: 18 }} />
      </IconButton>
    </Tooltip>
    <Tooltip title="Remove">
      <IconButton size="small" onClick={onRemove}>
        <DeleteOutlineIcon sx={{ fontSize: 18 }} />
      </IconButton>
    </Tooltip>
  </Box>
);

const pictureSx = (missing: boolean) => ({
  ...checkerboard,
  borderRadius: 1.5,
  overflow: "hidden",
  outline: missing ? "2px solid #d65649" : undefined,
  boxShadow: "0 6px 18px rgba(0,0,0,0.35)",
});

/**
 * The image to edit, shown large, with the edit region drawn over it. Drag on
 * the image to draw the region; the numbers are in the image's own pixels.
 */
const ImageToEdit = ({
  image,
  missing,
  region,
  onRegionChange,
  onPick,
  onRemove,
}: {
  image: string;
  missing: boolean;
  region: [number, number, number, number] | undefined;
  onRegionChange: (region: [number, number, number, number] | undefined) => void;
  onPick: () => void;
  onRemove: () => void;
}) => {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const toImage = (event: React.PointerEvent) => {
    const rect = box.current!.getBoundingClientRect();
    const sx = natural!.w / rect.width;
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));
    return {
      x: clamp((event.clientX - rect.left) * sx, natural!.w),
      y: clamp((event.clientY - rect.top) * sx, natural!.h),
    };
  };
  const shown = drag
    ? ([
        Math.min(drag.x0, drag.x1),
        Math.min(drag.y0, drag.y1),
        Math.max(drag.x0, drag.x1),
        Math.max(drag.y0, drag.y1),
      ] as const)
    : region;
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <Box
      data-testid="case-image"
      sx={{ minWidth: 0, width: "fit-content", maxWidth: 600, flex: "0 1 auto" }}
    >
      <Label text="Image to edit" help={HELP.image} />
      <Box sx={{ ...pictureSx(missing), display: "inline-block", maxWidth: "100%" }}>
        <Box
          ref={box}
          data-testid="region-canvas"
          sx={{
            position: "relative",
            cursor: natural && !missing ? "crosshair" : "default",
            userSelect: "none",
            touchAction: "none",
          }}
          onPointerDown={(e) => {
            if (!natural || missing) return;
            (e.target as Element).setPointerCapture(e.pointerId);
            const p = toImage(e);
            setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
          }}
          onPointerMove={(e) => {
            if (!drag) return;
            const p = toImage(e);
            setDrag({ ...drag, x1: p.x, y1: p.y });
          }}
          onPointerUp={() => {
            if (!drag) return;
            const r: [number, number, number, number] = [
              Math.min(drag.x0, drag.x1),
              Math.min(drag.y0, drag.y1),
              Math.max(drag.x0, drag.x1),
              Math.max(drag.y0, drag.y1),
            ];
            setDrag(null);
            if (r[2] - r[0] > 2 && r[3] - r[1] > 2) onRegionChange(r);
          }}
        >
          <img
            src={fixtureUrl(image)}
            draggable={false}
            onLoad={(e) =>
              setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
            }
            style={{ display: "block", maxWidth: "100%", maxHeight: IMAGE_HEIGHT }}
          />
          {shown && natural && (
            <Box
              sx={{
                position: "absolute",
                left: pct(shown[0], natural.w),
                top: pct(shown[1], natural.h),
                width: pct(shown[2] - shown[0], natural.w),
                height: pct(shown[3] - shown[1], natural.h),
                boxShadow: "0 0 0 9999px rgba(0,0,0,0.5)",
                outline: "2px dashed #f3aa18",
                pointerEvents: "none",
              }}
            />
          )}
        </Box>
      </Box>
      <ImageFooter path={image} onPick={onPick} onRemove={onRemove} />
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mt: 1, flexWrap: "wrap" }}>
        <Label text="Edit region" help={HELP.editRegion} />
        {(["left", "top", "right", "bottom"] as const).map((name, i) => (
          <TextField
            key={name}
            placeholder={name}
            size="small"
            type="number"
            inputProps={{ "aria-label": `Edit region ${name}` }}
            sx={{ width: 86, "& input": { py: 0.6, fontVariantNumeric: "tabular-nums" } }}
            value={region?.[i] ?? ""}
            onChange={(e) => {
              const next = [...(region ?? [0, 0, natural?.w ?? 1, natural?.h ?? 1])] as [
                number,
                number,
                number,
                number,
              ];
              next[i] = Math.round(Number(e.target.value));
              onRegionChange(next);
            }}
          />
        ))}
        {region ? (
          <Tooltip title="Remove the edit region">
            <IconButton size="small" onClick={() => onRegionChange(undefined)}>
              <DeleteOutlineIcon sx={{ fontSize: 18 }} />
            </IconButton>
          </Tooltip>
        ) : (
          natural && (
            <Typography variant="caption" color="text.secondary">
              {natural.w}×{natural.h}
            </Typography>
          )
        )}
      </Box>
    </Box>
  );
};

const ImageTile = ({
  label,
  help,
  path,
  onPick,
  onRemove,
  missing,
  testId,
}: {
  label: string;
  help?: string;
  path: string;
  onPick: () => void;
  onRemove: () => void;
  missing: boolean;
  testId: string;
}) => (
  <Box sx={{ width: TILE }} data-testid={testId}>
    <Label text={label} help={help} />
    <Box
      component="img"
      src={fixtureUrl(path)}
      loading="lazy"
      onClick={onPick}
      title="Click to choose another image"
      sx={{
        ...pictureSx(missing),
        display: "block",
        width: TILE,
        height: TILE,
        objectFit: "contain",
        cursor: "pointer",
        transition: "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
        "&:hover": { transform: "translateY(-2px)" },
      }}
    />
    <ImageFooter path={path} onPick={onPick} onRemove={onRemove} />
  </Box>
);

const AddSlot = ({
  onClick,
  label,
  help,
  testId,
  size = TILE,
}: {
  onClick: () => void;
  label: string;
  help?: string;
  testId: string;
  size?: number;
}) => (
  <Box sx={{ width: size }}>
    <Label text={label} help={help} />
    <Button
      onClick={onClick}
      data-testid={testId}
      sx={{
        width: size,
        height: size,
        // The theme rounds every button into a pill, which turns a square drop
        // slot into a circle.
        borderRadius: 1.5,
        border: "1.5px dashed rgba(255,255,255,0.18)",
        flexDirection: "column",
        gap: 0.5,
        color: "text.secondary",
        "&:hover": { borderColor: "primary.main", color: "primary.main" },
      }}
    >
      <AddPhotoAlternateOutlinedIcon />
      <Typography variant="caption">Choose</Typography>
    </Button>
  </Box>
);

/** A list of text rows, each with a remove button, and an add button. */
const ListEditor = <T,>({
  items,
  render,
  onChange,
  blank,
  addLabel,
}: {
  items: T[] | undefined;
  render: (item: T, set: (item: T) => void) => ReactNode;
  onChange: (items: T[] | undefined) => void;
  blank: T;
  addLabel: string;
}) => (
  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
    {(items ?? []).map((item, i) => (
      <Box key={i} sx={{ display: "flex", gap: 1, alignItems: "center" }}>
        {render(item, (next) => onChange((items ?? []).map((x, j) => (j === i ? next : x))))}
        <IconButton
          size="small"
          onClick={() => {
            const next = (items ?? []).filter((_, j) => j !== i);
            onChange(next.length ? next : undefined);
          }}
        >
          <DeleteOutlineIcon fontSize="small" />
        </IconButton>
      </Box>
    ))}
    <Box>
      <Button
        size="small"
        startIcon={<AddIcon />}
        onClick={() => onChange([...(items ?? []), blank])}
        sx={{ ml: -0.5 }}
      >
        {addLabel}
      </Button>
    </Box>
  </Box>
);

const numberOrUndefined = (text: string) => (text.trim() === "" ? undefined : Number(text));

const NumberCell = ({
  label,
  help,
  value,
  onChange,
  problems,
  field,
}: {
  label: string;
  help: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  problems: Problem[];
  field: string;
}) => (
  <Cell label={label} help={help}>
    <TextField
      size="small"
      type="number"
      fullWidth
      placeholder="—"
      value={value ?? ""}
      onChange={(e) => onChange(numberOrUndefined(e.target.value))}
      sx={{ "& input": { fontVariantNumeric: "tabular-nums" } }}
    />
    <ProblemText problems={problems} field={field} />
  </Cell>
);

type Picking =
  | { kind: "image" }
  | { kind: "groundTruth" }
  | { kind: "reference"; index: number | null };

export const CaseEditor = ({
  value,
  onChange,
  problems,
  fileExists,
  onFixturesChanged,
}: {
  value: EvalCase;
  onChange: (next: EvalCase) => void;
  problems: Problem[];
  fileExists: (path: string) => boolean;
  onFixturesChanged: () => void;
}) => {
  const [picking, setPicking] = useState<Picking | null>(null);
  const tool = TOOLS.find((t) => t.id === value.tool);
  /** Sets a field, or removes it when the value is undefined, keeping every other field where it was. */
  const set = <K extends string>(key: K, next: unknown) => {
    const copy: EvalCase = { ...value };
    if (next === undefined) delete copy[key];
    else (copy as Record<string, unknown>)[key] = next;
    onChange(copy);
  };
  const setParam = (name: string, next: string | undefined) => {
    const params = { ...value.params };
    if (next === undefined) delete params[name];
    else params[name] = next;
    set("params", params);
  };
  const editsImage = tool ? tool.editImage !== false : true;
  const refsAllowed = tool ? tool.referenceImages !== "0" : true;
  const references = value.references ?? [];
  const unknownParams = Object.keys(value.params ?? {}).filter(
    (name) => !tool?.parameters.some((p) => p.name === name),
  );
  const accent = categoryStyle(value.category).color;
  const referencesHelp = `${HELP.references}${tool ? ` This tool takes ${{ "0": "none", "0+": "any number", "1": "exactly one", "1+": "one or more" }[tool.referenceImages]}.` : ""}`;

  const picked = (path: string) => {
    if (!picking) return;
    if (picking.kind === "image") set("image", path);
    else if (picking.kind === "groundTruth") set("groundTruth", path);
    else if (picking.index === null) set("references", [...references, path]);
    else
      set(
        "references",
        references.map((r, i) => (i === picking.index ? path : r)),
      );
    setPicking(null);
    onFixturesChanged();
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "minmax(260px, 1.4fr) minmax(170px, 0.7fr) minmax(240px, 1fr) auto",
          gap: 2,
          alignItems: "start",
        }}
      >
        <Cell label="Id" help={HELP.id}>
          <TextField
            size="small"
            fullWidth
            value={value.id}
            onChange={(e) => set("id", e.target.value)}
            inputProps={{ "data-testid": "case-id" }}
            sx={{
              "& input": { fontSize: 18, fontWeight: 600, letterSpacing: 0.1 },
              "& .MuiOutlinedInput-notchedOutline": { borderColor: `${accent}55` },
            }}
          />
          <ProblemText problems={problems} field="id" />
        </Cell>
        <Cell label="Category" help={HELP.category}>
          <TextField
            select
            size="small"
            fullWidth
            value={value.category}
            onChange={(e) => set("category", e.target.value)}
          >
            {CATEGORIES.map((c) => {
              const { color, Icon } = categoryStyle(c);
              return (
                <MenuItem key={c} value={c}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <Icon sx={{ fontSize: 18, color }} />
                    {CATEGORY_TITLES[c]}
                  </Box>
                </MenuItem>
              );
            })}
          </TextField>
          <ProblemText problems={problems} field="category" />
        </Cell>
        <Cell label="Tool" help={tool ? `In cases.json: "tool": "${tool.id}"` : undefined}>
          <TextField
            select
            size="small"
            fullWidth
            value={tool ? value.tool : ""}
            SelectProps={{
              renderValue: (id) => TOOLS.find((t) => t.id === id)?.title ?? String(id),
            }}
            onChange={(e) => set("tool", e.target.value)}
            inputProps={{ "data-testid": "case-tool" }}
          >
            {TOOLS.map((t) => (
              <MenuItem key={t.id} value={t.id} sx={{ gap: 1.5 }}>
                {t.title}
                <Box
                  component="span"
                  sx={{
                    ml: "auto",
                    fontFamily: "ui-monospace, Consolas, monospace",
                    fontSize: 11.5,
                    color: "text.secondary",
                  }}
                >
                  {t.id}
                </Box>
              </MenuItem>
            ))}
          </TextField>
          {!tool && (
            <Typography variant="caption" color="error.main" sx={{ display: "block" }}>
              The app offers no tool "{value.tool}".
            </Typography>
          )}
          <ProblemText problems={problems} field="tool" />
        </Cell>
        <Cell label="Enabled" help={HELP.disabled}>
          <Switch
            checked={value.disabled !== true}
            onChange={(e) => set("disabled", e.target.checked ? undefined : true)}
            inputProps={{ "aria-label": "Enabled" }}
            data-testid="case-enabled"
          />
        </Cell>
        <Cell label="About" help={HELP.about} span>
          <TextField
            size="small"
            fullWidth
            multiline
            maxRows={3}
            value={value.about ?? ""}
            placeholder="What this case tests"
            onChange={(e) => set("about", e.target.value || undefined)}
            inputProps={{ "data-testid": "case-about" }}
          />
        </Cell>
      </Box>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1.15fr) minmax(0, 1fr)",
          gap: 4,
          alignItems: "start",
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <SectionHeading>What runs</SectionHeading>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
              gap: 2,
              mb: 3,
            }}
          >
            {tool?.parameters.map((param) => (
              <ParamField
                key={param.name}
                param={param}
                value={value.params?.[param.name]}
                onChange={(v) => setParam(param.name, v)}
              />
            ))}
            {unknownParams.map((name) => (
              <Cell
                key={name}
                label={name}
                help="Not a parameter of this tool; the spec will fail to set it."
              >
                <Box sx={{ display: "flex", gap: 0.5 }}>
                  <TextField
                    size="small"
                    fullWidth
                    color="warning"
                    focused
                    value={value.params?.[name] ?? ""}
                    onChange={(e) => setParam(name, e.target.value)}
                  />
                  <IconButton size="small" onClick={() => setParam(name, undefined)}>
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Box>
              </Cell>
            ))}
          </Box>

          <Box
            sx={{
              display: "flex",
              gap: 3,
              flexWrap: value.image ? "nowrap" : "wrap",
              alignItems: "flex-start",
            }}
          >
            {value.image ? (
              <ImageToEdit
                image={value.image}
                missing={!fileExists(value.image)}
                region={value.editRegion}
                onRegionChange={(r) => set("editRegion", r)}
                onPick={() => setPicking({ kind: "image" })}
                onRemove={() => set("image", undefined)}
              />
            ) : (
              editsImage && (
                <AddSlot
                  label="Image to edit"
                  help={HELP.image}
                  testId="add-image"
                  size={200}
                  onClick={() => setPicking({ kind: "image" })}
                />
              )
            )}
            {(refsAllowed || references.length > 0) && (
              <Box
                sx={{
                  display: "flex",
                  flexDirection: value.image ? "column" : "row",
                  flexShrink: 0,
                  gap: 2,
                  flexWrap: "wrap",
                  alignItems: "flex-start",
                }}
              >
                {references.map((ref, i) => (
                  <Box
                    key={`${i}-${ref}`}
                    sx={{ display: "flex", flexDirection: "column", gap: 1 }}
                  >
                    <ImageTile
                      label={`Reference ${i + 1}`}
                      help={i === 0 ? referencesHelp : undefined}
                      path={ref}
                      testId={`case-reference-${i}`}
                      missing={!fileExists(ref)}
                      onPick={() => setPicking({ kind: "reference", index: i })}
                      onRemove={() => onChange(withoutReference(value, i))}
                    />
                    <TextField
                      size="small"
                      value={value.referenceNames?.[i] ?? ""}
                      placeholder="Character name"
                      title={HELP.referenceNames}
                      onChange={(e) => onChange(withReferenceName(value, i, e.target.value))}
                      inputProps={{ "data-testid": `case-reference-name-${i}` }}
                    />
                  </Box>
                ))}
                {references.length ? (
                  <Button
                    size="small"
                    startIcon={<AddPhotoAlternateOutlinedIcon />}
                    data-testid="add-reference"
                    onClick={() => setPicking({ kind: "reference", index: null })}
                    sx={{ ml: -0.5, alignSelf: value.image ? "flex-start" : "flex-end" }}
                  >
                    Add a reference
                  </Button>
                ) : (
                  <AddSlot
                    label="Reference images"
                    help={referencesHelp}
                    testId="add-reference"
                    onClick={() => setPicking({ kind: "reference", index: null })}
                  />
                )}
              </Box>
            )}
          </Box>
          {!editsImage && !value.image && (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
              This tool makes a new picture, so it takes no image to edit.
            </Typography>
          )}
          <ProblemText problems={problems} field="image" />
          <ProblemText problems={problems} field="references" />
          <ProblemText problems={problems} field="referenceNames" />
          <ProblemText problems={problems} field="editRegion" />
        </Box>

        <Box
          sx={{
            minWidth: 0,
            pl: 4,
            borderLeft: "1px solid rgba(255,255,255,0.07)",
            display: "flex",
            flexDirection: "column",
            gap: 2.5,
          }}
        >
          <SectionHeading>What the scorer checks</SectionHeading>
          <Box sx={{ mt: -1.5 }}>
            <Cell label="Judge rubric" help={HELP.judge}>
              <TextField
                size="small"
                fullWidth
                multiline
                minRows={3}
                maxRows={8}
                value={value.judge ?? ""}
                onChange={(e) => set("judge", e.target.value === "" ? undefined : e.target.value)}
                inputProps={{ "data-testid": "case-judge" }}
              />
              <ProblemText problems={problems} field="judge" />
            </Cell>
          </Box>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
              gap: 2,
            }}
          >
            <Cell label="Text edits" help={HELP.textEdits} span={!!value.textEdits?.length}>
              <ListEditor<[string, string]>
                items={value.textEdits}
                blank={["", ""]}
                addLabel="Add a text edit"
                onChange={(items) => set("textEdits", items)}
                render={(pair, setPair) => (
                  <>
                    <TextField
                      size="small"
                      placeholder="old text"
                      value={pair[0]}
                      onChange={(e) => setPair([e.target.value, pair[1]])}
                      sx={{ flex: 1 }}
                    />
                    <EastIcon sx={{ fontSize: 18, color: "text.secondary" }} />
                    <TextField
                      size="small"
                      placeholder="new text"
                      value={pair[1]}
                      onChange={(e) => setPair([pair[0], e.target.value])}
                      sx={{ flex: 1 }}
                    />
                  </>
                )}
              />
              <ProblemText problems={problems} field="textEdits" />
            </Cell>
            <Cell label="Expected text" help={HELP.expectText}>
              <ListEditor<string>
                items={value.expectText}
                blank=""
                addLabel="Add a phrase"
                onChange={(items) => set("expectText", items)}
                render={(phrase, setPhrase) => (
                  <TextField
                    size="small"
                    value={phrase}
                    onChange={(e) => setPhrase(e.target.value)}
                    sx={{ flex: 1 }}
                  />
                )}
              />
              <ProblemText problems={problems} field="expectText" />
            </Cell>
          </Box>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              gap: 2,
            }}
          >
            <NumberCell
              label="Max word errors"
              help={HELP.maxWordErrors}
              value={value.maxWordErrors}
              onChange={(v) => set("maxWordErrors", v)}
              problems={problems}
              field="maxWordErrors"
            />
            <NumberCell
              label="Expected long edge"
              help={HELP.expectedLongEdge}
              value={value.expectedLongEdge}
              onChange={(v) => set("expectedLongEdge", v)}
              problems={problems}
              field="expectedLongEdge"
            />
            <NumberCell
              label="Expected pieces"
              help={HELP.expectedPieces}
              value={value.expectedPieces}
              onChange={(v) => set("expectedPieces", v)}
              problems={problems}
              field="expectedPieces"
            />
          </Box>
          <Box>
            {value.groundTruth ? (
              <ImageTile
                label="Ground truth"
                help={HELP.groundTruth}
                path={value.groundTruth}
                testId="case-ground-truth"
                missing={!fileExists(value.groundTruth)}
                onPick={() => setPicking({ kind: "groundTruth" })}
                onRemove={() => set("groundTruth", undefined)}
              />
            ) : (
              <AddSlot
                label="Ground truth"
                help={HELP.groundTruth}
                testId="add-ground-truth"
                size={110}
                onClick={() => setPicking({ kind: "groundTruth" })}
              />
            )}
            <ProblemText problems={problems} field="groundTruth" />
          </Box>
        </Box>
      </Box>

      <FixturePicker
        open={picking !== null}
        title={
          picking?.kind === "image"
            ? "Image to edit"
            : picking?.kind === "groundTruth"
              ? "Ground truth"
              : "Reference image"
        }
        onClose={() => setPicking(null)}
        onPick={picked}
      />
    </Box>
  );
};
