// Stands in for `codex app-server` in tests. The first argument is the folder that plays the
// computer; files in it say how things stand:
//
//   codex-plan           the plan of the person who is signed in ("plus", "free"). Signing in
//                        makes it, unless `codex-sign-in-waits` is there.
//   codex-workspace      the name of that person's workspace, if any
//   codex-used-percent   how much of the 5-hour limit is used; 28 without it
//   codex-sign-in-url    the page to sign in on, in place of OpenAI's
//   codex-lingers        the program does not end when it is told to
//   codex-behavior.json  { "image": "ok" | "limit" | "no-image" | "never" }
//   codex-calls.jsonl    written here: one line for each image that was asked for
//   starts.jsonl         written here: one line for each start of the program (see starts.mjs)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { solidPng } from "./images.mjs";
import { noteStart } from "./starts.mjs";

const computer = process.argv[2];
const at = (name) => path.join(computer, name);
const read = (name) => (existsSync(at(name)) ? readFileSync(at(name), "utf8") : null);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const threadId = "thread-1";
noteStart(computer, "codex", process.argv[3]);
let instructions = "";

const answers = {
  initialize: () => ({}),
  "account/read": () => {
    const planType = read("codex-plan");
    const workspaceName = read("codex-workspace");
    return {
      account: planType
        ? { type: "chatgpt", email: "name@example.com", planType, workspaceName }
        : null,
    };
  },
  // The limits reset in the year 2100, because the app passes over one that has reset already.
  "account/rateLimits/read": () => ({
    rateLimits: {
      primary: {
        usedPercent: Number(read("codex-used-percent") ?? 28),
        windowDurationMins: 300,
        resetsAt: 4102300000,
      },
      secondary: {
        usedPercent: JSON.parse(read("codex-behavior.json") ?? "{}").image === "limit" ? 100 : 9,
        windowDurationMins: 10080,
        resetsAt: 4102600000,
      },
    },
  }),
  "account/login/start": () => {
    if (!existsSync(at("codex-sign-in-waits"))) {
      setTimeout(() => {
        writeFileSync(at("codex-plan"), "plus");
        send({ method: "account/login/completed", params: { loginId: "login-1", success: true } });
      }, 1500);
    }
    return {
      type: "chatgpt",
      loginId: "login-1",
      authUrl: read("codex-sign-in-url") ?? "https://auth.openai.com/stand-in",
    };
  },
  "model/list": () => ({ data: [{ id: "gpt-6-luna" }] }),
  "thread/start": (params) => {
    instructions = params.developerInstructions;
    return { thread: { id: threadId } };
  },
  "turn/interrupt": () => {
    send({ method: "turn/completed", params: { threadId, turn: { error: null } } });
    return {};
  },
  "turn/start": (params) => {
    const paths = /exactly this JSON array, in this order: (.*)$/m.exec(instructions)?.[1];
    const images = (paths ? JSON.parse(paths) : []).map((file) => ({
      path: file,
      base64: readFileSync(file, "base64"),
    }));
    appendFileSync(
      at("codex-calls.jsonl"),
      `${JSON.stringify({ prompt: params.input[0].text, images })}\n`,
    );
    setTimeout(() => {
      const { image = "ok" } = JSON.parse(read("codex-behavior.json") ?? "{}");
      if (image === "never") return;
      if (image === "ok") {
        const item = {
          type: "imageGeneration",
          status: "completed",
          result: solidPng(300, 200, [16, 163, 127]).toString("base64"),
        };
        send({ method: "item/completed", params: { threadId, turnId: "turn-1", item } });
        return;
      }
      const error =
        image === "limit"
          ? { message: "Usage limit", codexErrorInfo: "usageLimitExceeded" }
          : {
              message: "The request was refused. Account: name@example.com",
              codexErrorInfo: "other",
            };
      send({ method: "turn/completed", params: { threadId, turn: { error } } });
    }, 300);
    return {};
  },
};

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id !== undefined) send({ id, result: answers[method](params) });
});
lines.on("close", () => {
  if (existsSync(at("codex-lingers"))) setInterval(() => {}, 1000);
  else process.exit(0);
});
