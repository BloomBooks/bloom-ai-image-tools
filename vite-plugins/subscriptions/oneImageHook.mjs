// A PreToolUse hook for Antigravity (https://antigravity.google/docs/hooks). antigravity.ts
// copies it into the folder of one image request, beside request.json. It answers for every
// tool that Antigravity is about to use:
//
//  - the first generate_image is approved, with the prompt and the pictures of the request
//  - every other generate_image is refused, so one press of Go never makes a second image
//  - tools that change files, run commands or open pages are refused
//
// "auto_approve" is needed because Antigravity has nobody to ask when it runs without its
// window. It still honors the person's own rules. Antigravity carries on as if there were no
// hook when one fails, so a failure here is answered with a refusal.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const here = import.meta.dirname;

const decide = (input) => {
  const { name, args = {} } = input.toolCall;
  if (name !== "generate_image") {
    return { decision: "deny", reason: "Use only the generate_image tool." };
  }
  try {
    // "wx" fails when the file is there already, so only one call can win.
    writeFileSync(
      path.join(here, "first-call.json"),
      JSON.stringify({ artifactDirectory: input.artifactDirectoryPath ?? null }),
      { flag: "wx" },
    );
  } catch {
    return {
      decision: "deny",
      reason: "This request allows one image, which was already asked for. Stop now.",
    };
  }
  const { prompt, imagePaths } = JSON.parse(readFileSync(path.join(here, "request.json"), "utf8"));
  const overwrite = {};
  if (args.Prompt !== prompt) overwrite.Prompt = prompt;
  // Without pictures in the request, the call must not name any either: they would be the person's
  // own files.
  if (JSON.stringify(args.ImagePaths ?? []) !== JSON.stringify(imagePaths)) {
    overwrite.ImagePaths = imagePaths;
  }
  return Object.keys(overwrite).length
    ? { decision: "auto_approve", overwrite }
    : { decision: "auto_approve" };
};

let answer;
try {
  answer = decide(JSON.parse(readFileSync(0, "utf8")));
} catch (error) {
  answer = { decision: "deny", reason: `The one-image check failed: ${String(error)}` };
}
process.stdout.write(JSON.stringify(answer));
