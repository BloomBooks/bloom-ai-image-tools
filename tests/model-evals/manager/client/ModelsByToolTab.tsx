// Models by tool: for each tool the editor has, the models it offers and its
// default, beside how each model has done on that tool's cases in every eval
// run, so the developer can choose a default.

import { useEffect, useMemo, useState } from "react";
import { Alert, Box, Chip, Radio, Tooltip, Typography } from "@mui/material";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { LOCAL_DUMMY_MODEL_ID } from "../../../../lib/localModels";
import {
  getModelInfoById,
  getRecommendedModelIds,
  getToolModelOptions,
  resolveToolModelId,
} from "../../../../lib/modelsCatalog";
import { toolRunCallsOpenRouter } from "../../../../lib/toolHelpers";
import type { ToolDefinition } from "../../../../types";
import {
  cheapestNearBest,
  JUDGE_MARGIN,
  summarizeByTool,
  type ModelOnTool,
  type ReportRun,
} from "../shared/runModel";
import { api } from "./api";

const nameOf = (id: string) => getModelInfoById(id)?.name ?? id;
const num = (n: number | null, digits = 1) => (n === null ? "–" : n.toFixed(digits));
const usd = (n: number | null) => (n === null ? "–" : `$${n.toFixed(3)}`);

/** The models the editor offers for a tool, default first; the dummy model is for development only. */
const offeredModels = (tool: ToolDefinition) =>
  getToolModelOptions(tool, null)
    .map((m) => m.id)
    .filter((id) => id !== LOCAL_DUMMY_MODEL_ID);

const PICK_TIP = `Of the models that ran as many of this tool's cases as the most-tested one, passed every run that has a verdict, had no errors and have no run awaiting a score: the cheapest whose mean score is within ${JUDGE_MARGIN} point${JUDGE_MARGIN === 1 ? "" : "s"} of the best. The scorer's report recommends by the same rule.`;

const ToolCard = ({ tool, stats }: { tool: ToolDefinition; stats: ModelOnTool[] }) => {
  const offered = offeredModels(tool);
  // The recommendedModelIds this page saved, until the changed registry reaches the page.
  const [saved, setSaved] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const defaultId = saved?.[0] ?? resolveToolModelId(tool, {}, null);
  const makeDefault = (model: string) => {
    setSaving(true);
    setSaveError(null);
    api
      .setToolDefault({
        tool: tool.id,
        model,
        recommended: (saved ?? getRecommendedModelIds(tool, null)).filter((id) =>
          offered.includes(id),
        ),
      })
      .then((r) => setSaved(r.recommendedModelIds))
      .catch((e: Error) => setSaveError(e.message))
      .finally(() => setSaving(false));
  };
  const usesModel = offered.some((id) => toolRunCallsOpenRouter(tool, id));
  const pick = cheapestNearBest(stats);
  // Offered models first, in the editor's order, then models that ran but are not offered.
  const rows: (ModelOnTool | { model: string; runs: 0 })[] = [
    ...offered.map((id) => stats.find((s) => s.model === id) ?? { model: id, runs: 0 as const }),
    ...stats.filter((s) => !offered.includes(s.model)),
  ];
  return (
    <Box
      data-testid={`tool-report-${tool.id}`}
      sx={{
        mb: 2.5,
        p: 2,
        borderRadius: 2,
        background: "rgba(255,255,255,0.025)",
        border: "1px solid rgba(255,255,255,0.07)",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "baseline", gap: 1.5, flexWrap: "wrap" }}>
        <Typography sx={{ fontSize: 17, fontWeight: 600 }}>{tool.title}</Typography>
        <Typography variant="caption" color="text.secondary" sx={{ fontFamily: "monospace" }}>
          {tool.id}
        </Typography>
      </Box>
      {!usesModel && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          Runs in the browser and calls no model.
        </Typography>
      )}
      {saveError && (
        <Alert severity="error" sx={{ mt: 1, py: 0 }}>
          Could not change the default: {saveError}
        </Alert>
      )}
      {pick && !offered.includes(pick) && usesModel && (
        <Alert severity="warning" sx={{ mt: 1, py: 0 }} data-testid="pick-not-offered">
          {nameOf(pick)} has the best evals, but the editor does not offer it for this tool.
        </Alert>
      )}
      {usesModel && (
        <Box
          component="table"
          sx={{
            mt: 1.5,
            width: "100%",
            borderCollapse: "collapse",
            fontSize: 13,
            "& th": {
              textAlign: "left",
              fontWeight: 600,
              color: "text.secondary",
              pb: 0.5,
              pr: 2,
              whiteSpace: "nowrap",
              borderBottom: "1px solid rgba(255,255,255,0.1)",
            },
            "& td": {
              py: 0.5,
              pr: 2,
              borderBottom: "1px solid rgba(255,255,255,0.05)",
              fontVariantNumeric: "tabular-nums",
              whiteSpace: "nowrap",
            },
          }}
        >
          <thead>
            <tr>
              <th>Model</th>
              <th>In the editor</th>
              <th>Runs</th>
              <th>Cases</th>
              <th>Passed</th>
              <Tooltip title="Runs that the scorer has not scored, or that wait for the judge's score or your rating. A model with any of these is not picked.">
                <th>Awaiting a score</th>
              </Tooltip>
              <Tooltip title="Your rating where you gave one, else the judge's, out of 10.">
                <th>Score</th>
              </Tooltip>
              <th>Your rating</th>
              <th>Judge</th>
              <th>Cost a run</th>
              <th>Time a run</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const s = row.runs ? (row as ModelOnTool) : null;
              const inEditor = offered.includes(row.model);
              const isDefault = row.model === defaultId;
              const favoredNotDefault = row.model === pick && !isDefault;
              return (
                <Box
                  component="tr"
                  key={row.model}
                  data-testid={`tool-row-${row.model}`}
                  data-favored-not-default={favoredNotDefault ? "true" : undefined}
                  sx={favoredNotDefault ? { background: "rgba(237,170,60,0.12)" } : undefined}
                >
                  <td>
                    <Box component="span" sx={{ fontWeight: 600 }}>
                      {nameOf(row.model)}
                    </Box>
                    {row.model === pick && (
                      <Tooltip title={PICK_TIP}>
                        <Chip
                          size="small"
                          // Bright only where something may need changing.
                          color={isDefault ? "default" : "warning"}
                          variant={isDefault ? "outlined" : "filled"}
                          label={isDefault ? "✓ best evals" : "best evals, not the default"}
                          sx={{
                            ml: 1,
                            height: 20,
                            ...(isDefault && {
                              color: "primary.main",
                              borderColor: "primary.main",
                            }),
                          }}
                          data-testid="tool-pick"
                        />
                      </Tooltip>
                    )}
                  </td>
                  {inEditor ? (
                    <Box
                      component="td"
                      sx={{ color: "text.primary" }}
                      data-testid={isDefault ? "tool-default" : undefined}
                    >
                      <Tooltip
                        title={
                          isDefault
                            ? "The model this tool runs on when the user has not chosen one."
                            : "Make this the tool's default. This changes recommendedModelIds in components/tools/tools-registry.ts."
                        }
                      >
                        <Box
                          component="label"
                          sx={{ display: "inline-flex", alignItems: "center", cursor: "pointer" }}
                        >
                          <Radio
                            size="small"
                            checked={isDefault}
                            disabled={saving}
                            onChange={() => makeDefault(row.model)}
                            inputProps={{ "aria-label": `Make ${nameOf(row.model)} the default` }}
                            sx={{ p: 0.25, mr: 0.5, "&.Mui-checked": { color: "text.primary" } }}
                            data-testid={`default-radio-${row.model}`}
                          />
                          <Box component="span" sx={{ fontWeight: isDefault ? 600 : 400 }}>
                            {isDefault ? "Default" : "Offered"}
                          </Box>
                        </Box>
                      </Tooltip>
                    </Box>
                  ) : (
                    <Box component="td" sx={{ color: "text.secondary" }}>
                      {getModelInfoById(row.model) ? "Not offered" : "No longer in the editor"}
                    </Box>
                  )}
                  {s ? (
                    <>
                      <td>{s.runs}</td>
                      <td>{s.cases}</td>
                      <td>
                        {s.checked ? `${s.passed} of ${s.checked}` : "–"}
                        {s.errors ? (
                          <Box component="span" sx={{ color: "error.main", ml: 1 }}>
                            {s.errors} error{s.errors > 1 ? "s" : ""}
                          </Box>
                        ) : null}
                      </td>
                      <td data-testid="awaiting-score">{s.awaitingScore || "–"}</td>
                      <td>
                        <Box component="span" sx={{ fontWeight: 600 }}>
                          {num(s.meanScore)}
                        </Box>
                      </td>
                      <td>
                        {num(s.meanRating)}
                        {s.rated ? (
                          <Box component="span" sx={{ color: "text.secondary" }}>
                            {" "}
                            ({s.rated})
                          </Box>
                        ) : null}
                      </td>
                      <td>{num(s.meanJudge)}</td>
                      <td>{usd(s.meanCostUsd)}</td>
                      <td>{s.meanSeconds === null ? "–" : `${Math.round(s.meanSeconds)} s`}</td>
                    </>
                  ) : (
                    <Box component="td" colSpan={9} sx={{ color: "text.secondary" }}>
                      No eval runs on this tool yet.
                    </Box>
                  )}
                </Box>
              );
            })}
          </tbody>
        </Box>
      )}
    </Box>
  );
};

export const ModelsByToolTab = () => {
  const [runs, setRuns] = useState<ReportRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .getReportRuns()
      .then((data) => setRuns(data.runs.filter((r) => r.model !== LOCAL_DUMMY_MODEL_ID)))
      .catch((e: Error) => setError(e.message));
  }, []);
  const byTool = useMemo(() => (runs ? summarizeByTool(runs) : null), [runs]);
  const tested = TOOLS.filter((t) => byTool?.has(t.id));
  const untested = TOOLS.filter((t) => byTool && !byTool.has(t.id));

  return (
    <Box sx={{ height: "100%", overflowY: "auto", px: 4, py: 3 }}>
      <Box sx={{ maxWidth: 1100 }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: "90ch" }}>
          Every eval run, from every run folder, added up by the tool it ran. A run's score is your
          rating where you gave one, else the judge's. Passed counts your pass or fail where you
          gave one, else the scorer's verdict; runs that were never scored have no verdict.
        </Typography>
        {error && <Alert severity="error">{error}</Alert>}
        {!byTool && !error && <Typography color="text.secondary">Reading the runs…</Typography>}
        {tested.map((tool) => (
          <ToolCard key={tool.id} tool={tool} stats={byTool!.get(tool.id)!} />
        ))}
        {untested.length > 0 && (
          <>
            <Typography sx={{ fontSize: 15, fontWeight: 600, mt: 3, mb: 1 }}>
              Tools with no eval runs
            </Typography>
            <Box
              component="table"
              sx={{
                fontSize: 13,
                borderCollapse: "collapse",
                "& td": { py: 0.4, pr: 3, borderBottom: "1px solid rgba(255,255,255,0.05)" },
              }}
              data-testid="untested-tools"
            >
              <tbody>
                {untested.map((tool) => {
                  const offered = offeredModels(tool);
                  const defaultId = resolveToolModelId(tool, {}, null);
                  const usesModel = offered.some((id) => toolRunCallsOpenRouter(tool, id));
                  return (
                    <tr key={tool.id}>
                      <td>{tool.title}</td>
                      <Box component="td" sx={{ color: "text.secondary" }}>
                        {!usesModel
                          ? "Runs in the browser and calls no model."
                          : offered
                              .map((id) =>
                                id === defaultId ? `${nameOf(id)} (default)` : nameOf(id),
                              )
                              .join(", ")}
                      </Box>
                    </tr>
                  );
                })}
              </tbody>
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
};
