import { appendFileSync } from "node:fs";
import path from "node:path";

const API_KEYS = ["OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"];

/** Writes to `starts.jsonl` that a stand-in was started, and which API keys it was given. */
export const noteStart = (computer, program, command) =>
  appendFileSync(
    path.join(computer, "starts.jsonl"),
    `${JSON.stringify({
      program,
      command,
      pid: process.pid,
      apiKeys: API_KEYS.filter((name) => process.env[name]),
    })}\n`,
  );
