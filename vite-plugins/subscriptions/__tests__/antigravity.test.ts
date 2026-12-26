import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  chooseTextModel,
  createAntigravityProvider,
  explainFailure,
  parseUsage,
  RunTranscript,
} from "../antigravity";
import { redact } from "../processes";

const toolStep = (index: number, info: object, state = "DONE") =>
  JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: "c1",
      step_index: index,
      state,
      step_type: "tool",
      tool_name: "generate_image",
      tool_info: info,
    },
  });
const result = (fields: object) =>
  JSON.stringify({ event: "result", result: { conversation_id: "c1", ...fields } });
const transcriptOf = (...lines: string[]) => {
  const transcript = new RunTranscript();
  lines.forEach((line) => transcript.addLine(line));
  return transcript;
};

describe("chooseTextModel", () => {
  it("takes the small model that is there, whichever names Google uses now", () => {
    expect(
      chooseTextModel("gemini-4-neon-low  Neon\ngemini-4-hydrogen-low  H\ngemini-4-argon-high  A"),
    ).toBe("gemini-4-hydrogen-low");
    expect(chooseTextModel("gemini-5-xenon-low  Xenon\ngemini-5-krypton-low  Krypton")).toBe(
      "gemini-5-krypton-low",
    );
    expect(chooseTextModel("gemini-3.8-flash-high  Flash\ngemini-3.1-pro-high  Pro")).toBe(
      "gemini-3.8-flash-high",
    );
  });

  it("leaves the choice to Antigravity when the list has nothing suitable", () => {
    expect(chooseTextModel("")).toBeNull();
    expect(chooseTextModel("Error: could not list the models")).toBeNull();
    expect(chooseTextModel("gemini-pro-orchestrator-low  Orchestrator")).toBeNull();
  });
});

describe("parseUsage", () => {
  const answer = (groups: unknown) =>
    JSON.stringify({ command: { name: "usage", data: { groups } } });

  it("takes the Gemini limits, and leaves out those of other companies' models", () => {
    const usage = parseUsage(
      answer([
        {
          name: "Gemini Models",
          buckets: [
            { window: "weekly", remaining_fraction: 0.25, reset_time: "2027-01-01T15:55:02Z" },
            { window: "5h", remaining_fraction: 1 },
            { window: "weekly", name: "Counted, with no fraction" },
          ],
        },
        { name: "Claude and GPT models", buckets: [{ window: "weekly", remaining_fraction: 0 }] },
      ]),
    );
    expect(usage).toEqual([
      {
        name: "Gemini Models",
        usedPercent: 75,
        periodMinutes: 10080,
        resetsAt: Date.UTC(2027, 0, 1, 15, 55, 2),
      },
      { name: "Gemini Models", usedPercent: 0, periodMinutes: 300 },
    ]);
  });

  it("finds no limits in an answer of another shape", () => {
    expect(parseUsage("Error: not available")).toEqual([]);
    expect(parseUsage("{}")).toEqual([]);
    expect(parseUsage(answer("none"))).toEqual([]);
  });
});

describe("RunTranscript", () => {
  it("knows when the image is made, and passes over lines that are not JSON", () => {
    const transcript = transcriptOf("warning: something", toolStep(3, {}, "ACTIVE"));
    expect(transcript.imageIsMade).toBe(false);
    transcript.addLine(toolStep(3, { output: "ok" }));
    expect(transcript.imageIsMade).toBe(true);
    expect(transcript.imageSteps.size).toBe(1);
  });

  it("does not take a refused call for an image", () => {
    expect(transcriptOf(toolStep(3, { error: { message: "denied" } })).imageIsMade).toBe(false);
  });

  it("finds the files that the output names, as a path or as an address", () => {
    const file = path.resolve("/some folder/brain/c1/fox_1.jpg");
    const other = path.resolve("/x/fox_2.png");
    const transcript = transcriptOf(
      toolStep(3, { output: `Saved to ${file}` }),
      result({
        status: "SUCCESS",
        response: `See ![fox](file://${path.sep === "\\" ? "/" : ""}${other.replaceAll("\\", "/")})`,
      }),
    );
    expect(transcript.namedImageFiles).toEqual([file, other]);
  });
});

describe("explainFailure", () => {
  const ended = { stderr: "", exitCode: 0, ruleWasUsed: true };
  const codeOf = (transcript: RunTranscript, more = {}) =>
    explainFailure(transcript, { ...ended, ...more }).failure.code;

  it("tells a used-up limit and a missing sign-in from other failures", () => {
    expect(codeOf(transcriptOf(result({ status: "ERROR", error: "RESOURCE_EXHAUSTED" })))).toBe(
      "limit-reached",
    );
    expect(
      codeOf(transcriptOf(toolStep(1, { error: { message: "You exceeded your quota" } }))),
    ).toBe("limit-reached");
    expect(codeOf(transcriptOf(), { stderr: "authentication required", exitCode: 1 })).toBe(
      "not-signed-in",
    );
  });

  it("is not taken in by a SUCCESS without an image", () => {
    const transcript = transcriptOf(result({ status: "SUCCESS", response: "Here is your fox!" }));
    expect(codeOf(transcript)).toBe("no-image");
  });
});

describe("redact", () => {
  it("removes emails, tokens and the queries of addresses", () => {
    const text = redact(
      "\u001b[32mHi\u001b[0m me.too@example.com https://accounts.google.com/auth?code=4/abc&state=9 " +
        "ya29.a0AfH6SMBx_1234567 Authorization: Bearer abc.def-ghi",
    );
    expect(text).toBe(
      "Hi [email] https://accounts.google.com/auth?[removed] [removed] Authorization: Bearer [removed]",
    );
  });
});

describe("oneImageHook.mjs", () => {
  let folder = "";
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const ask = (toolCall: object) =>
    JSON.parse(
      spawnSync(process.execPath, [path.join(folder, "oneImageHook.mjs")], {
        input: JSON.stringify({ toolCall, artifactDirectoryPath: "/brain/c1" }),
        encoding: "utf8",
      }).stdout,
    );
  const prepare = (request?: object) => {
    folder = mkdtempSync(path.join(tmpdir(), "one-image-hook-"));
    copyFileSync(
      "vite-plugins/subscriptions/oneImageHook.mjs",
      path.join(folder, "oneImageHook.mjs"),
    );
    if (request) writeFileSync(path.join(folder, "request.json"), JSON.stringify(request));
  };

  it("approves one image with the request's own prompt and pictures, and refuses the next", () => {
    prepare({ prompt: "a fox", imagePaths: ["/in.png"] });
    const args = { Prompt: "a better fox", ImageName: "fox" };
    expect(ask({ name: "generate_image", args })).toEqual({
      decision: "auto_approve",
      overwrite: { Prompt: "a fox", ImagePaths: ["/in.png"] },
    });
    expect(ask({ name: "generate_image", args }).decision).toBe("deny");
  });

  it("takes out pictures that the request does not have", () => {
    prepare({ prompt: "a fox", imagePaths: [] });
    const args = { Prompt: "a fox", ImagePaths: ["/home/me/private.png"] };
    expect(ask({ name: "generate_image", args })).toEqual({
      decision: "auto_approve",
      overwrite: { ImagePaths: [] },
    });
  });

  it("changes nothing in a call that names no pictures, when there are none", () => {
    prepare({ prompt: "a fox", imagePaths: [] });
    expect(ask({ name: "generate_image", args: { Prompt: "a fox", ImagePaths: [] } })).toEqual({
      decision: "auto_approve",
    });
  });

  it("refuses every other tool, without using up the image", () => {
    prepare({ prompt: "a fox", imagePaths: [] });
    expect(ask({ name: "run_command", args: { CommandLine: "dir" } }).decision).toBe("deny");
    expect(ask({ name: "generate_image", args: { Prompt: "a fox" } })).toEqual({
      decision: "auto_approve",
    });
  });

  it("refuses when it fails, since Antigravity would carry on without an answer", () => {
    prepare();
    expect(ask({ name: "generate_image", args: {} }).decision).toBe("deny");
  });
});

it("signs in from a terminal where it can open no window, and finds that sign-in", async () => {
  const computer = mkdtempSync(path.join(tmpdir(), "plan-stand-ins-"));
  const provider = createAntigravityProvider({
    locate: () => ({
      file: process.execPath,
      args: [path.resolve("tests/plan-stand-ins/agy.mjs"), computer],
    }),
    scriptsFolder: path.resolve("vite-plugins/subscriptions"),
    platform: "linux",
  });
  const signIn = () => provider.signIn(new AbortController().signal, () => {});
  try {
    await expect(signIn()).rejects.toThrow(/agy login/);
    writeFileSync(path.join(computer, "signed-in"), "");
    await expect(signIn()).resolves.toBeUndefined();
  } finally {
    provider.dispose();
    rmSync(computer, { recursive: true, force: true });
  }
}, 20_000);
