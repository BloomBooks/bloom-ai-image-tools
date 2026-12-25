/**
 * Makes images with the person's Google plan through Google's Antigravity program (`agy`).
 *
 * This runs the program exactly as Google ships it. Nothing here reads or passes on its
 * sign-in, and one call of makeImage is one request to Google: there is no second try.
 *
 * Written from Google's documentation (https://antigravity.google/docs/cli/headless.md and
 * https://antigravity.google/docs/hooks.md). Installing, signing in, making an image from text and
 * editing one with a reference image work with the real program (1.6.4, on Google's free plan).
 * These parts have been tried only against a stand-in:
 *
 *  - that oneImageHook.mjs refuses a second image
 *  - the words with which Google reports a used-up limit
 */
import type { ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  SubscriptionSignedInAccount,
  SubscriptionUsageLimit,
} from "../../lib/subscriptionHost.ts";
import {
  environmentWithout,
  findOnPath,
  type Program,
  redact,
  RunningPrograms,
} from "./processes.ts";
import {
  type PlanProvider,
  ProviderError,
  type SetupWork,
  webImageType,
  writeInputImages,
} from "./provider.ts";

/** Google's documented way to install on Windows. Runs as it is; nothing is ever added to it. */
const INSTALL_COMMAND = "irm https://antigravity.google/cli/install.ps1 | iex";

const INSTALL_TIMEOUT_MS = 20 * 60_000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_POLL_MS = 3000;
const SHORT_COMMAND_TIMEOUT_MS = 30_000;
/**
 * How long the quota is taken as read. Every `agy usage` makes Google work it out anew, and
 * Google asks programs not to repeat that unattended
 * (https://github.com/google-antigravity/antigravity-cli/issues/2053). So it is asked for only
 * when somebody looks or an image was made, and not twice in this time.
 */
const USAGE_STAYS_FRESH_MS = 5 * 60_000;
/** Windows refuses a longer command line than 32,767 characters. */
const MAX_PROMPT_LENGTH = 28_000;

/** Tools that an image request has no use for. generate_image is here so that the hook sees it. */
const HOOKED_TOOLS = [
  "generate_image",
  "run_command",
  "write_file",
  "edit_file",
  "search_web",
  "call_mcp_tool",
  "mcp_.*",
  "browser_.*",
  "schedule",
].join("|");

const officialFolder = () =>
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "agy", "bin") : null;

/**
 * Finds agy. The folder that the installer uses comes first, because a server that was running
 * during the install does not see the PATH that the installer changed.
 */
export const locateAntigravity = (): Program | null => {
  const name = process.platform === "win32" ? "agy.exe" : "agy";
  const folder = officialFolder();
  const installed = folder && path.join(folder, name);
  const file = installed && existsSync(installed) ? installed : findOnPath([name]);
  return file ? { file, args: [] } : null;
};

const windowsPowerShell = () =>
  path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );

/** With one of these set, a run could be billed to a key instead of using the plan. */
const API_KEY_NAMES = ["GEMINI_API_KEY", "GOOGLE_API_KEY"];

/**
 * The environment for Windows PowerShell. PowerShell 7 sets PSModulePath for the programs that
 * it starts, and that makes Windows PowerShell load the wrong modules, so that Google's
 * installer has no Get-FileHash.
 */
const windowsPowerShellEnv = () => environmentWithout(["PSModulePath", ...API_KEY_NAMES]);

export const googleInstaller = (): Program => ({
  file: windowsPowerShell(),
  args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", INSTALL_COMMAND],
});

/** What a program is started with to have a console window of its own, ending when it ends. */
export interface WindowedProgram extends Program {
  /** Variables to add to its environment. */
  extraEnv: NodeJS.ProcessEnv;
}

/**
 * Node cannot open a console window for a program (one that it starts "detached" has no console
 * at all), and Start-Process can. The program and its arguments travel as environment
 * variables, so that PowerShell never reads them as commands.
 */
export const inVisibleWindow = (program: Program): WindowedProgram => ({
  file: windowsPowerShell(),
  args: [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$p = Start-Process -FilePath $env:BLOOM_FILE -ArgumentList $env:BLOOM_ARGS -PassThru -Wait; exit $p.ExitCode",
  ],
  extraEnv: {
    BLOOM_FILE: program.file,
    // A path on Windows cannot hold a quote.
    BLOOM_ARGS: program.args.map((arg) => `"${arg}"`).join(" "),
  },
});

/**
 * Which of the models that `agy models` lists passes the prompt on. It does not draw, so the
 * smallest one will do. Null leaves the choice to Antigravity.
 */
export const chooseTextModel = (modelsOutput: string): string | null => {
  const slugs = modelsOutput
    .split("\n")
    .map((line) => /^\s*([a-z0-9][\w.-]*-[\w.-]+)(?:\s|$)/.exec(line)?.[1])
    .filter((slug) => slug?.startsWith("gemini-") && !slug.includes("orchestrator")) as string[];
  const low = slugs.filter((slug) => slug.endsWith("-low"));
  return (
    low.find((slug) => slug.includes("hydrogen")) ??
    low.at(-1) ??
    slugs.find((slug) => slug.includes("flash")) ??
    null
  );
};

/**
 * The limits in the answer of `agy usage --json`. They are for the Gemini models that pass the
 * prompt on: Antigravity says nothing about its allowance of images. The limits of the other
 * companies' models are left out, since they stop no image.
 */
export const parseUsage = (output: string): SubscriptionUsageLimit[] => {
  interface Bucket {
    window?: string;
    remaining_fraction?: number;
    reset_time?: string;
  }
  let groups: { name?: string; buckets?: Bucket[] }[] | undefined;
  try {
    const answer = JSON.parse(output) as { command?: { data?: { groups?: typeof groups } } };
    groups = answer.command?.data?.groups;
  } catch {
    return [];
  }
  if (!Array.isArray(groups)) return [];
  return groups
    .filter(({ name }) => /gemini/i.test(name ?? ""))
    .flatMap(({ name, buckets }) =>
      (buckets ?? []).flatMap(({ window = "", remaining_fraction, reset_time }) => {
        if (typeof remaining_fraction !== "number") return [];
        const resetsAt = Date.parse(reset_time ?? "");
        const periodMinutes = /week/i.test(window)
          ? 7 * 24 * 60
          : /5|five/i.test(window)
            ? 5 * 60
            : undefined;
        return [
          {
            name,
            usedPercent: (1 - remaining_fraction) * 100,
            ...(periodMinutes ? { periodMinutes } : {}),
            ...(resetsAt ? { resetsAt } : {}),
          },
        ];
      }),
    );
};

/**
 * Asks for one image. The agent that reads this has no generate_image tool of its own: only
 * Antigravity's built-in image-generator subagent has it. That subagent would normally write its
 * own prompt and try up to three times. oneImageHook.mjs holds it to our prompt and one image.
 */
export const buildInstructions = ({
  prompt,
  imagePaths,
  aspectRatio,
}: {
  prompt: string;
  imagePaths: string[];
  aspectRatio?: string;
}): string =>
  [
    "Start the built-in image-generator subagent once, and give it everything below, word for " +
      "word. It must call the generate_image tool exactly once, with these arguments, then stop.",
    "- Prompt: the text between BEGIN PROMPT and END PROMPT below, character for character. Do " +
      "not rewrite, extend, shorten or translate it.",
    "- ImageName: bloom_image",
    imagePaths.length
      ? `- ImagePaths: exactly this JSON array, in this order: ${JSON.stringify(imagePaths)}`
      : "- ImagePaths: leave it out.",
    ...(aspectRatio
      ? [`- AspectRatio: "${aspectRatio}", if the tool has such an argument.`]
      : ["- AspectRatio: leave it out."]),
    "Start no other subagent, and start this one only once. Neither of you may use another tool " +
      "to make, change or check the image, or call generate_image again, " +
      "even if it fails: then answer with the text of its error and nothing else.",
    "",
    "BEGIN PROMPT",
    prompt,
    "END PROMPT",
  ].join("\n");

interface ToolStep {
  done: boolean;
  failed: boolean;
  text: string;
}

/** What the lines that `agy --output-format stream-json` prints say about an image request. */
export class RunTranscript {
  readonly conversationIds = new Set<string>();
  readonly imageSteps = new Map<string, ToolStep>();
  status: string | null = null;
  error = "";
  response = "";

  addLine(line: string) {
    let event: {
      event?: string;
      conversation_id?: string;
      step_update?: {
        conversation_id?: string;
        step_index?: number;
        state?: string;
        tool_name?: string;
        tool_info?: { name?: string; error?: unknown };
        subagent_info?: { subagents?: { conversation_id?: string }[] };
      };
      result?: { conversation_id?: string; status?: string; response?: string; error?: string };
    };
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const step = event.step_update;
    for (const id of [
      event.conversation_id,
      step?.conversation_id,
      event.result?.conversation_id,
      ...(step?.subagent_info?.subagents ?? []).map((subagent) => subagent.conversation_id),
    ]) {
      if (id) this.conversationIds.add(id);
    }
    if (step && (step.tool_name ?? step.tool_info?.name) === "generate_image") {
      this.imageSteps.set(`${step.conversation_id}:${step.step_index}`, {
        done: step.state === "DONE",
        failed: Boolean(step.tool_info?.error),
        text: JSON.stringify(step.tool_info ?? {}),
      });
    }
    if (event.event === "result" && event.result) {
      this.status = event.result.status ?? null;
      this.error = event.result.error ?? "";
      this.response = event.result.response ?? "";
    }
  }

  get imageIsMade() {
    return [...this.imageSteps.values()].some((step) => step.done && !step.failed);
  }

  /** Files that the output names, best guess first. */
  get namedImageFiles(): string[] {
    const texts = [...this.imageSteps.values()].map((step) => step.text);
    // JSON text has each backslash twice.
    const text = [...texts, this.response].join("\n").replaceAll("\\\\", "\\");
    const found = [
      ...text.matchAll(
        /(?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\/)[^"'<>|*?\r\n()[\]]+?\.(?:png|jpe?g|webp)/gi,
      ),
    ].map(([match]) => {
      if (!match.toLowerCase().startsWith("file:")) return path.normalize(match);
      try {
        return fileURLToPath(match);
      } catch {
        return "";
      }
    });
    return [...new Set(found.filter(Boolean))];
  }
}

const isWholeImage = (bytes: Buffer) => {
  const type = webImageType(bytes);
  if (type === "png") return bytes.includes("IEND", Math.max(0, bytes.length - 64), "latin1");
  if (type === "jpeg") return bytes.lastIndexOf(Buffer.from([0xff, 0xd9])) > bytes.length - 4096;
  return type === "webp";
};

/** The bytes of this file when it is a whole image that was written since `since`; else null. */
const readNewImage = async (file: string, since: number): Promise<Buffer | null> => {
  try {
    if ((await stat(file)).mtimeMs < since) return null;
    const bytes = await readFile(file);
    return isWholeImage(bytes) ? bytes : null;
  } catch {
    return null;
  }
};

const listImages = async (folder: string): Promise<string[]> => {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
  const dated = await Promise.all(
    files.map(async (file) => ({ file, at: (await stat(file).catch(() => null))?.mtimeMs ?? 0 })),
  );
  return dated.sort((a, b) => b.at - a.at).map(({ file }) => file);
};

/** The error for a run that gave no image, from everything that it said. */
export const explainFailure = (
  transcript: RunTranscript,
  {
    stderr,
    exitCode,
    ruleWasUsed,
  }: { stderr: string; exitCode: number | null; ruleWasUsed: boolean },
): ProviderError => {
  const steps = [...transcript.imageSteps.values()].map((step) => step.text);
  const said = [transcript.error, transcript.response, ...steps, stderr].filter(Boolean).join("\n");
  const details = redact(
    [
      `Antigravity ended with exit code ${exitCode}, status ${transcript.status ?? "unknown"}.`,
      ruleWasUsed
        ? "It asked for one image."
        : "It never asked for an image, or did not read the hooks.json that allows one.",
      said,
    ].join("\n"),
  ).slice(0, 4000);
  if (/authentication required|not signed in|unauthenticated|please (?:sign|log) in/i.test(said)) {
    return new ProviderError("not-signed-in", "Antigravity is not signed in.", { details });
  }
  if (
    /quota|rate.?limit|resource.?exhausted|too many requests|\b429\b|usage limit|limit reached/i.test(
      said,
    )
  ) {
    return new ProviderError("limit-reached", "The Google plan's limit has been reached.", {
      details,
    });
  }
  return new ProviderError("no-image", "Antigravity made no image.", { details });
};

export interface AntigravityOptions {
  locate?: () => Program | null;
  installer?: () => Program;
  /** Wraps the sign-in program so that the person sees it. */
  signInWindow?: (program: Program) => WindowedProgram;
  /** Where Antigravity keeps the files of its conversations. */
  dataFolder?: string;
  /** Where oneImageHook.mjs and signInWindow.mjs are. */
  scriptsFolder: string;
  signInPollMs?: number;
  platform?: NodeJS.Platform;
}

export const createAntigravityProvider = ({
  locate = locateAntigravity,
  installer = googleInstaller,
  signInWindow = inVisibleWindow,
  dataFolder = path.join(homedir(), ".gemini", "antigravity-cli"),
  scriptsFolder,
  signInPollMs = SIGN_IN_POLL_MS,
  platform = process.platform,
}: AntigravityOptions): PlanProvider => {
  const programs = new RunningPrograms();
  let textModel: Promise<string | null> | undefined;
  let lastUsage: { email?: string; readAt: number; limits: SubscriptionUsageLimit[] } | null = null;
  /** Counts the images, because a quota that began to be read before one ended tells nothing. */
  let imagesEnded = 0;

  const requireProgram = () => {
    const program = locate();
    if (!program) throw new ProviderError("not-installed", "Antigravity is not installed.");
    return program;
  };
  const runAgy = (args: string[], signal?: AbortSignal) => {
    const program = requireProgram();
    return programs.run(
      { file: program.file, args: [...program.args, ...args] },
      { env: environmentWithout(API_KEY_NAMES), timeoutMs: SHORT_COMMAND_TIMEOUT_MS, signal },
    );
  };

  /**
   * The account that is signed in, or null. The command is documented to exit with 0 when signed
   * in, and with 1 when not. It prints the email, and nothing about the plan; no other command
   * that runs without a conversation tells the plan.
   */
  const readAccount = async (signal?: AbortSignal): Promise<SubscriptionSignedInAccount | null> => {
    const { exitCode, stdout, stderr, timedOut } = await runAgy(["login", "--status"], signal);
    if (signal?.aborted) return null;
    if (exitCode === 0) {
      const email = /Signed in as (\S+@[^\s()]+)/.exec(stdout)?.[1];
      return email ? { email } : {};
    }
    if (exitCode === 1) return null;
    throw new ProviderError(
      timedOut ? "timeout" : "failed",
      "Antigravity did not say whether it is signed in.",
      { details: redact(`Exit code ${exitCode}.\n${stdout}${stderr}`).slice(0, 4000) },
    );
  };

  /** The quota that is left. The plan works without this, so a failure only leaves it out. */
  const readUsage = async (email: string | undefined): Promise<SubscriptionUsageLimit[]> => {
    const now = Date.now();
    if (
      lastUsage &&
      lastUsage.email === email &&
      now - lastUsage.readAt < USAGE_STAYS_FRESH_MS &&
      !lastUsage.limits.some(({ resetsAt }) => resetsAt !== undefined && resetsAt <= now)
    ) {
      return lastUsage.limits;
    }
    const imagesEndedBefore = imagesEnded;
    const answer = await runAgy(["usage", "--json"]).catch(() => null);
    const limits = answer?.exitCode === 0 ? parseUsage(answer.stdout) : [];
    if (imagesEnded === imagesEndedBefore) lastUsage = { email, readAt: now, limits };
    return limits;
  };

  const install: SetupWork = async (signal, report) => {
    // The installer says nothing while it downloads, so the size of the file it is writing
    // shows that something happens.
    const download = path.join(process.env.LOCALAPPDATA ?? "", "antigravity", "staging", "agy.exe");
    const watch = setInterval(() => {
      void stat(download)
        .then(({ size }) => report({ downloadedBytes: size }))
        .catch(() => {});
    }, 500);
    const output: string[] = [];
    try {
      const { exitCode, timedOut } = await programs.run(installer(), {
        env: windowsPowerShellEnv(),
        signal,
        timeoutMs: INSTALL_TIMEOUT_MS,
        onLine: (line) => {
          const logLine = redact(line).trimEnd();
          if (!logLine) return;
          output.push(logLine);
          report({ logLine });
        },
      });
      signal.throwIfAborted();
      if (exitCode === 0 && locate()) return;
      const details = `Exit code ${exitCode}.\n${output.join("\n")}`.slice(-4000);
      if (timedOut) throw new ProviderError("timeout", "The install took too long.", { details });
      throw new ProviderError(
        "failed",
        exitCode === 0
          ? "Google's installer ended without an error, but Antigravity is not there."
          : "Google's installer could not install Antigravity.",
        { details },
      );
    } finally {
      clearInterval(watch);
    }
  };

  const signIn: SetupWork = async (signal) => {
    const program = requireProgram();
    if (platform !== "win32") {
      // `agy login` asks which plan to use, and this knows no way to open a terminal for that
      // here. So the person runs it, and "Try again" then finds the sign-in.
      if (await readAccount(signal)) return;
      throw new ProviderError(
        "failed",
        "On this computer, sign in from a terminal: run `agy login`, then try again here.",
      );
    }
    const window = signInWindow({
      file: process.execPath,
      args: [path.join(scriptsFolder, "signInWindow.mjs"), program.file, ...program.args, "login"],
    });
    let child: ChildProcess | undefined;
    let hasClosed = false;
    let hasSucceeded = false;
    try {
      // This hides PowerShell's own window. The one that it opens does show.
      child = programs.start(window, {
        env: { ...windowsPowerShellEnv(), ...window.extraEnv },
        stdio: "ignore",
      });
      const failure = new Promise<never>((_, reject) => child!.once("error", reject));
      failure.catch(() => {});
      const closed = new Promise<void>((resolve) =>
        child!.once("close", () => {
          hasClosed = true;
          resolve();
        }),
      );
      const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
      for (;;) {
        // Read before asking, so that the last answer is from after the window closed.
        const isLastLook = hasClosed;
        if (await readAccount(signal)) {
          hasSucceeded = true;
          return;
        }
        signal.throwIfAborted();
        if (isLastLook) {
          throw new ProviderError("failed", "The sign-in window closed before you were signed in.");
        }
        if (Date.now() > deadline) {
          throw new ProviderError("timeout", "The sign-in took too long.");
        }
        await Promise.race([
          closed,
          failure,
          new Promise((resolve) => setTimeout(resolve, signInPollMs)),
        ]);
      }
    } finally {
      // After a success the window closes by itself, when Antigravity has finished in it.
      if (child && !hasSucceeded) programs.stop(child);
    }
  };

  const getTextModel = () =>
    (textModel ??= runAgy(["models"])
      .then(({ exitCode, stdout }) => (exitCode === 0 ? chooseTextModel(stdout) : null))
      .catch(() => null));

  return {
    id: "google",

    async check() {
      if (!locate()) return { state: "not-installed" };
      const account = await readAccount();
      if (!account) return { state: "signed-out" };
      return { state: "ready", account, usage: await readUsage(account.email) };
    },
    ...(platform === "win32" ? { install } : {}),
    signIn,
    dispose: () => programs.dispose(),

    async makeImage({ prompt, images, aspectRatio }, signal) {
      const program = requireProgram();
      if (prompt.length > MAX_PROMPT_LENGTH) {
        throw new ProviderError("bad-input", "The text of this request is too long.");
      }
      const model = await getTextModel();
      signal.throwIfAborted();
      // In its long form, for Antigravity to recognize the folder in its settings.
      const folder = realpathSync.native(await mkdtemp(path.join(tmpdir(), "bloom-agy-")));
      try {
        const hookFolder = path.join(folder, ".agents");
        await mkdir(hookFolder);
        const imagePaths = await writeInputImages(folder, images);
        const hookScript = path.join(hookFolder, "oneImageHook.mjs");
        const firstCall = path.join(hookFolder, "first-call.json");
        await copyFile(path.join(scriptsFolder, "oneImageHook.mjs"), hookScript);
        await writeFile(
          path.join(hookFolder, "request.json"),
          JSON.stringify({ prompt, imagePaths }),
        );
        // Antigravity runs the command through cmd.exe, which mishandles a command that starts
        // with a quote. So Node is found by its name, on the PATH that is set below.
        const quoted = hookScript.includes(" ") ? `"${hookScript}"` : hookScript;
        await writeFile(
          path.join(hookFolder, "hooks.json"),
          JSON.stringify({
            "one-image": {
              PreToolUse: [
                {
                  matcher: HOOKED_TOOLS,
                  hooks: [{ type: "command", command: `node ${quoted}`, timeout: 20 }],
                },
              ],
            },
          }),
        );
        // For this run only: trust the folder that was just made, so that its hook is used.
        const settings = path.join(folder, "session-settings.json");
        await writeFile(settings, JSON.stringify({ trustedWorkspaces: [folder] }));

        const startedAt = Date.now() - 2000;
        const transcript = new RunTranscript();
        let stderr = "";
        const env = environmentWithout(API_KEY_NAMES);
        const pathName = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
        env[pathName] = `${path.dirname(process.execPath)}${path.delimiter}${env[pathName] ?? ""}`;

        const findImage = async (): Promise<Buffer | null> => {
          const artifactFolder = await readFile(firstCall, "utf8")
            .then(
              (text) =>
                (JSON.parse(text) as { artifactDirectory: string | null }).artifactDirectory,
            )
            .catch(() => null);
          const folders = [
            ...(artifactFolder ? [artifactFolder] : []),
            ...[...transcript.conversationIds]
              .filter((id) => /^[\w-]+$/.test(id))
              .map((id) => path.join(dataFolder, "brain", id)),
          ];
          const inFolders = (await Promise.all(folders.map(listImages))).flat();
          const inWorkspace = await listImages(folder);
          for (const file of [...transcript.namedImageFiles, ...inFolders, ...inWorkspace]) {
            if (imagePaths.includes(file)) continue;
            const bytes = await readNewImage(file, startedAt);
            if (bytes) return bytes;
          }
          return null;
        };

        const agyRun = new AbortController();
        const stop = () => agyRun.abort();
        // Whoever cancelled while the files were being written must not have an image made.
        signal.throwIfAborted();
        signal.addEventListener("abort", stop);
        let image: Buffer | null = null;
        let search: Promise<void> | undefined;
        try {
          const { exitCode, timedOut } = await programs.run(
            {
              file: program.file,
              args: [
                ...program.args,
                "-p",
                buildInstructions({ prompt, imagePaths, aspectRatio }),
                "--output-format",
                "stream-json",
                "--print-timeout",
                "5m",
                "--add-dir",
                folder,
                "--settings",
                settings,
                "--disable-slash-commands",
                ...(model ? ["--model", model] : []),
              ],
            },
            {
              cwd: folder,
              env,
              signal: agyRun.signal,
              timeoutMs: 6 * 60_000,
              onLine: (line, from) => {
                if (from === "stderr") {
                  stderr += `${line}\n`;
                  return;
                }
                transcript.addLine(line);
                // Without the hook nothing holds Antigravity to one image, so hold it here.
                if (transcript.imageSteps.size > 1 && !existsSync(firstCall)) stop();
                // The rest of the run would only have the text model say "done".
                if (transcript.imageIsMade) {
                  search ??= findImage().then((found) => {
                    image = found;
                    if (found) stop();
                  });
                }
              },
            },
          );
          signal.throwIfAborted();
          await search;
          image ??= await findImage();
          if (image) return image;
          if (timedOut) {
            throw new ProviderError("timeout", "Antigravity took too long.", {
              details: redact(stderr).slice(-4000),
            });
          }
          throw explainFailure(transcript, {
            stderr,
            exitCode,
            ruleWasUsed: existsSync(firstCall),
          });
        } finally {
          signal.removeEventListener("abort", stop);
        }
      } finally {
        imagesEnded++;
        lastUsage = null;
        await rm(folder, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
};
