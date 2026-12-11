// Which Improve Quality cases have a picture that the app's pixel check calls
// a line drawing. On a line drawing, some How Much to Do options send the same
// prompt, so the runner (model-evals.spec.ts) runs such a case once per distinct
// prompt, and the page counts its runs the same way.
import { useEffect, useState } from "react";
import { TOOLS } from "../../../../components/tools/tools-registry";
import { detectImageKind, RESOLVED_IMAGE_KIND_PARAM } from "../../../../lib/imageKind";
import { IMPROVE_QUALITY_TOOL_ID, type EvalCase } from "../shared/caseModel";
import { IMPROVE_QUALITY_OPTION_PARAM, optionsWithDistinctPrompts } from "../shared/runModel";
import { fixtureUrl } from "./api";
import { improveQualityOptions } from "./resultSections";

const checked = new Map<string, Promise<boolean>>();

const isLineDrawing = (fixture: string) => {
  let result = checked.get(fixture);
  if (!result) {
    result = detectImageKind(fixtureUrl(fixture)).then(
      (kind) => kind === "line-art",
      () => false,
    );
    checked.set(fixture, result);
  }
  return result;
};

/** The ids of the Improve Quality cases whose picture the check calls a line drawing. */
export const useLineDrawings = (cases: readonly EvalCase[]): ReadonlySet<string> => {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  // The cases and their pictures, as one value, so that a new list of the same
  // cases does not check them again.
  const pictures = JSON.stringify(
    cases.filter((c) => c.tool === IMPROVE_QUALITY_TOOL_ID && c.image).map((c) => [c.id, c.image]),
  );
  useEffect(() => {
    let live = true;
    const iq = JSON.parse(pictures) as [string, string][];
    void Promise.all(iq.map(([, image]) => isLineDrawing(image))).then((found) => {
      if (live) setIds(new Set(iq.filter((_, i) => found[i]).map(([id]) => id)));
    });
    return () => {
      live = false;
    };
  }, [pictures]);
  return ids;
};

/** The How Much to Do options whose prompts for a line drawing differ, in the menu's order. */
export const lineDrawingOptions = () => {
  const tool = TOOLS.find((t) => t.id === IMPROVE_QUALITY_TOOL_ID);
  return optionsWithDistinctPrompts(
    improveQualityOptions(),
    (option) =>
      tool?.promptTemplate?.({
        [RESOLVED_IMAGE_KIND_PARAM]: "line-art",
        [IMPROVE_QUALITY_OPTION_PARAM]: option,
      }) ?? option,
  );
};

/** The How Much to Do options a case runs with. */
export const optionsToRun = (caseId: string, lineDrawings: ReadonlySet<string>) =>
  lineDrawings.has(caseId) ? lineDrawingOptions() : improveQualityOptions();
