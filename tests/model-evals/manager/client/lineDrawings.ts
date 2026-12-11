// Which Improve Quality cases have a picture that the app's pixel check calls
// a line drawing. The app sends such a picture the line-drawing prompt whatever
// the How Much to Do option says, so the runner (model-evals.spec.ts) runs
// those cases once, with no option, and the page counts their runs the same way.
import { useEffect, useState } from "react";
import { detectImageKind } from "../../../../lib/imageKind";
import { IMPROVE_QUALITY_TOOL_ID, type EvalCase } from "../shared/caseModel";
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

/** The How Much to Do options a case runs with: none for a line drawing. */
export const optionsToRun = (caseId: string, lineDrawings: ReadonlySet<string>) =>
  lineDrawings.has(caseId) ? [] : improveQualityOptions();
