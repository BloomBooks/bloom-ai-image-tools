// Stands in for Google's `agy` in tests. The first argument is the folder that plays the
// computer; files in it say how things stand, and what to do:
//
//   signed-in          the person is signed in, with the email in it, if any. `login` makes it.
//   agy-behavior.json  { "image": "ok" | "limit" | "none" | "twice", "delayMs": 500 }
//   agy-quota-left     the part of the weekly quota that is left, such as 0.8. Without it, the
//                      program reports no quota.
//   agy-usage-reads    written here: one character for each time that the quota was read
//   agy-usage-delay-ms how long the program thinks after it has read the quota; 0 without it
//   agy-calls.jsonl    written here: one line for each run that asked for an image
//   starts.jsonl       written here: one line for each start of the program (see starts.mjs)
//
// Like the real program, it obeys the PreToolUse hook of the folder it runs in. It is written
// from Google's documentation, so it shows that our side fits the documentation and no more.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PNG_1X1, solidPng } from "./images.mjs";
import { noteStart } from "./starts.mjs";

const [computer, ...args] = process.argv.slice(2);
const at = (name) => path.join(computer, name);
const valueOf = (flag) => args[args.indexOf(flag) + 1];
noteStart(computer, "agy", args[0]);

if (args[0] === "login" && args[1] === "--status") {
  const isSignedIn = existsSync(at("signed-in"));
  const email = (isSignedIn && readFileSync(at("signed-in"), "utf8")) || "someone@example.com";
  console.log(isSignedIn ? `Signed in as ${email} (Google OAuth).` : "Not signed in");
  process.exit(isSignedIn ? 0 : 1);
}
if (args[0] === "login") {
  await sleep(1000);
  if (existsSync(at("sign-in-fails"))) process.exit(3);
  writeFileSync(at("signed-in"), "");
  process.exit(0);
}
if (args[0] === "usage") {
  appendFileSync(at("agy-usage-reads"), "x");
  const buckets = existsSync(at("agy-quota-left"))
    ? [
        {
          id: "gemini-weekly",
          name: "Weekly Limit Remaining",
          window: "weekly",
          remaining_fraction: Number(readFileSync(at("agy-quota-left"), "utf8")),
          reset_time: new Date(Date.now() + 5 * 24 * 60 * 60_000).toISOString(),
        },
      ]
    : [];
  const data = { groups: [{ name: "Gemini Models", buckets }] };
  if (existsSync(at("agy-usage-delay-ms"))) {
    await sleep(Number(readFileSync(at("agy-usage-delay-ms"), "utf8")));
  }
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data } }));
  process.exit(0);
}
if (args[0] === "models") {
  console.log("gemini-4-neon-high     Gemini Neon (High)");
  console.log("gemini-4-hydrogen-low  Gemini Hydrogen (Low)");
  process.exit(0);
}

const behavior = {
  image: "ok",
  delayMs: 500,
  ...(existsSync(at("agy-behavior.json"))
    ? JSON.parse(readFileSync(at("agy-behavior.json"), "utf8"))
    : {}),
};
const conversationId = `conversation-${process.pid}`;
const artifactDirectory = at(path.join("antigravity-cli", "brain", conversationId));
const print = (event) => console.log(JSON.stringify(event));
const finish = (status, extra = {}) => {
  print({ event: "result", result: { conversation_id: conversationId, status, ...extra } });
  process.exit(status === "SUCCESS" ? 0 : 1);
};

const instructions = valueOf("-p");
const paths = /ImagePaths: exactly .*?: (\[.*\])/.exec(instructions)?.[1];
const call = {
  startedAt: Date.now(),
  model: valueOf("--model"),
  prompt: /BEGIN PROMPT\n([\s\S]*)\nEND PROMPT/.exec(instructions)[1],
  imagePaths: paths ? JSON.parse(paths) : [],
  aspectRatio: /AspectRatio: "(.+?)"/.exec(instructions)?.[1] ?? null,
  imagesMade: 0,
  skipsPermissions: args.includes("--dangerously-skip-permissions"),
};

const askHook = () => {
  const { command } = JSON.parse(readFileSync(".agents/hooks.json", "utf8"))["one-image"]
    .PreToolUse[0].hooks[0];
  const { stdout } = spawnSync(command, {
    shell: true,
    encoding: "utf8",
    input: JSON.stringify({
      // The real agent may well have changed the prompt; the hook must put it right.
      toolCall: { name: "generate_image", args: { Prompt: "changed", ImageName: "x" } },
      artifactDirectoryPath: artifactDirectory,
    }),
  });
  return JSON.parse(stdout);
};

print({ event: "init", conversation_id: conversationId, init: { cwd: process.cwd() } });
await sleep(behavior.delayMs);

if (behavior.image === "limit") {
  appendFileSync(at("agy-calls.jsonl"), `${JSON.stringify(call)}\n`);
  finish("ERROR", {
    error: "RESOURCE_EXHAUSTED: someone@example.com has reached the image quota.",
  });
}

const attempts = behavior.image === "none" ? 0 : behavior.image === "twice" ? 2 : 1;
for (let index = 0; index < attempts; index++) {
  const step = { conversation_id: conversationId, step_index: index, step_type: "tool" };
  const answer = askHook();
  const isAllowed = answer.decision === "auto_approve";
  if (isAllowed) {
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(
      path.join(artifactDirectory, `x_${index}.png`),
      call.imagePaths.length ? PNG_1X1 : solidPng(320, 180, [66, 133, 244]),
    );
    call.imagesMade++;
    call.prompt = answer.overwrite?.Prompt ?? call.prompt;
  }
  if (index === attempts - 1) appendFileSync(at("agy-calls.jsonl"), `${JSON.stringify(call)}\n`);
  // The second attempt comes while the first image is not reported yet.
  if (behavior.image !== "twice" || index > 0) {
    print({
      event: "step_update",
      step_update: {
        ...step,
        state: "DONE",
        tool_name: "generate_image",
        tool_info: isAllowed ? { output: "Image saved." } : { error: { message: answer.reason } },
      },
    });
  }
}
if (!attempts) appendFileSync(at("agy-calls.jsonl"), `${JSON.stringify(call)}\n`);
await sleep(200);
finish("SUCCESS", { response: "Done." });
