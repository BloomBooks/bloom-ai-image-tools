// Sets a tool's default model by rewriting its recommendedModelIds in
// components/tools/tools-registry.ts. The first id in that list is the model a
// tool runs on when the user has not chosen one (resolveToolModelId in
// lib/modelsCatalog.ts), and the editor's model picker marks every id in it as
// recommended.
//
// The edit is to the text of the file, which the formatter keeps in one shape:
// each tool is an object whose opening "{" and closing "}," sit on lines of
// their own, indented 4 spaces, with its fields indented 6.

import fs from "fs";
import path from "path";
import { HttpError, writeFileAtomic } from "./files.ts";

export const TOOLS_REGISTRY_PATH = path.join("components", "tools", "tools-registry.ts");

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The source with the tool's recommendedModelIds set to `ids`, added when the tool has none. */
export const setRecommendedModelIds = (source: string, toolId: string, ids: string[]) => {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  // A tool's id is a string, or a constant that the file defines as that string.
  const names = [`"${toolId}"`];
  const constant = new RegExp(`^export const (\\w+) = "${escapeRegExp(toolId)}";`);
  for (const line of lines) {
    const match = constant.exec(line);
    if (match) names.push(match[1]);
  }
  const idLine = lines.findIndex((line) => names.some((name) => line === `      id: ${name},`));
  if (idLine < 0) throw new HttpError(400, `${TOOLS_REGISTRY_PATH} has no tool ${toolId}.`);
  let start = idLine;
  while (start > 0 && lines[start] !== "    {") start--;
  let end = idLine;
  while (end < lines.length && lines[end] !== "    },") end++;
  if (lines[start] !== "    {" || end >= lines.length)
    throw new HttpError(500, `Could not find where tool ${toolId} starts and ends.`);

  const field = `      recommendedModelIds: [${ids.map((id) => JSON.stringify(id)).join(", ")}],`;
  const existing = lines.findIndex(
    (line, i) => i > start && i < end && line.startsWith("      recommendedModelIds:"),
  );
  if (existing >= 0) {
    if (!lines[existing].trimEnd().endsWith("],"))
      throw new HttpError(500, `Tool ${toolId}'s recommendedModelIds is not on one line.`);
    lines[existing] = field;
  } else {
    // Beside modelIds when the tool lists them, else last.
    const modelIds = lines.findIndex(
      (line, i) => i > start && i < end && line.startsWith("      modelIds:"),
    );
    lines.splice(modelIds >= 0 && lines[modelIds].endsWith("],") ? modelIds + 1 : end, 0, field);
  }
  return lines.join(eol);
};

/** Makes `modelId` the tool's default, keeping the rest of `recommended` after it. */
export const saveToolDefault = (
  repoRoot: string,
  toolId: string,
  modelId: string,
  recommended: string[],
) => {
  const file = path.join(repoRoot, TOOLS_REGISTRY_PATH);
  const ids = [modelId, ...recommended.filter((id) => id !== modelId)];
  const source = fs.readFileSync(file, "utf8");
  writeFileAtomic(file, setRecommendedModelIds(source, toolId, ids));
  return ids;
};
