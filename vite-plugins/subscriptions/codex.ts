/**
 * Makes images with the person's ChatGPT plan through OpenAI's Codex program (`codex app-server`).
 *
 * Codex has no request that runs its image tool directly: a text model must call
 * `image_gen.imagegen`. The instructions below tell that model to pass our prompt on unchanged,
 * and the turn is interrupted as soon as the image arrives, because otherwise the finished
 * image is sent back to the text model just so that it can say "done".
 *
 * Codex reads its own sign-in. This code never touches the credentials.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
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
import { type PlanProvider, ProviderError, writeInputImages } from "./provider.ts";

/** With one of these set, Codex could bill an API account instead of using the plan. */
const API_KEY_NAMES = ["OPENAI_API_KEY", "CODEX_API_KEY"];

/** How long Codex has to end by itself, and then how long to wait for it to be stopped. */
const CLOSE_TIMEOUT_MS = 5000;

/** Codex's image tool accepts at most this many input images. */
const MAX_INPUT_IMAGES = 5;

/** The text model that calls the image tool: a quick one, since it only passes the prompt on. */
const PREFERRED_TEXT_MODEL = "gpt-6-luna";

// Everything the user may have turned on in Codex that has nothing to do with making an image.
// These apply to this process only and leave the user's config.toml alone.
const UNNEEDED_FEATURES = [
  "apps",
  "browser_use",
  "computer_use",
  "goals",
  "hooks",
  "multi_agent",
  "plugins",
  "shell_snapshot",
  "shell_tool",
  "sleep_tool",
  "tool_suggest",
  "unified_exec",
  "view_image",
];

const BASE_INSTRUCTIONS =
  "You pass image requests to the image_gen.imagegen tool. Call it exactly once per request, " +
  "then stop. Never inspect files and never retry. Write a message only if the tool reports an " +
  "error: then reply with the text of that error and nothing else.";

const requestInstructions = (imagePaths: string[]) =>
  [
    "The user's message is the finished image prompt. Pass the whole message as the tool's " +
      "`prompt` argument, character for character: do not rewrite, extend, shorten or translate it.",
    "Set transparent_background to true if the message asks for a transparent background, and " +
      "to false if it does not.",
    imagePaths.length
      ? `Set referenced_image_paths to exactly this JSON array, in this order: ${JSON.stringify(imagePaths)}`
      : "Omit referenced_image_paths and num_last_images_to_include.",
  ].join("\n");

/**
 * Finds Codex. The npm install puts a .cmd file on the PATH, which Windows runs only through
 * a shell, so this reads which script that file starts and runs the script with Node.
 */
export const locateCodex = (): Program | null => {
  if (process.platform !== "win32") {
    const file = findOnPath(["codex"]);
    return file ? { file, args: [] } : null;
  }
  const found = findOnPath(["codex.exe", "codex.cmd"]);
  if (!found || found.toLowerCase().endsWith(".exe")) {
    return found ? { file: found, args: [] } : null;
  }
  const script = /%~?dp0%?\\([^"%\r\n]+?codex\.js)/i.exec(readFileSync(found, "utf8"))?.[1];
  const scriptPath = script && path.join(path.dirname(found), script);
  return scriptPath && existsSync(scriptPath)
    ? { file: process.execPath, args: [scriptPath] }
    : null;
};

// The parts of the app-server protocol that are used here. `codex app-server generate-ts`
// writes all of it.
interface UsageWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}
interface RateLimitsAnswer {
  rateLimits?: { primary?: UsageWindow | null; secondary?: UsageWindow | null };
}
interface AccountAnswer {
  account: {
    type: string;
    email?: string | null;
    planType?: string;
    workspaceName?: string | null;
  } | null;
}
interface TurnError {
  message?: string;
  codexErrorInfo?: unknown;
}
interface ThreadItem {
  type: string;
  status?: string;
  text?: string;
  savedPath?: string;
  result?: string;
  failure?: { type?: string; resetsAt?: number };
}
interface NotificationParams {
  threadId?: string;
  turnId?: string;
  item?: ThreadItem;
  error?: TurnError;
  willRetry?: boolean;
  turn?: { error?: TurnError | null };
  loginId?: string | null;
  success?: boolean;
}
/** For "account/login/completed", whose `error` is text. */
type LoginCompletedParams = Omit<NotificationParams, "error"> & { error?: string | null };

/** Speaks app-server's newline-delimited JSON-RPC over the child process's stdin and stdout. */
class AppServer {
  /** Rejects when the process goes away or the signal fires. Never resolves. */
  readonly failed: Promise<never>;
  onNotification: (method: string, params: NotificationParams) => void = () => {};
  private readonly programs: RunningPrograms;
  private readonly signal: AbortSignal;
  private readonly child: ChildProcess;
  private readonly exited: Promise<number | null>;
  private readonly pending = new Map<
    number,
    { method: string; resolve: (value: never) => void; reject: (error: Error) => void }
  >();
  private nextId = 1;
  private stderr = "";

  constructor(
    programs: RunningPrograms,
    { file, args }: Program,
    options: { cwd?: string; signal: AbortSignal },
  ) {
    this.programs = programs;
    this.signal = options.signal;
    const disabled = UNNEEDED_FEATURES.flatMap((feature) => ["--disable", feature]);
    this.child = programs.start(
      { file, args: [...args, "app-server", ...disabled] },
      { cwd: options.cwd, env: environmentWithout(API_KEY_NAMES) },
    );
    this.exited = new Promise((resolve) => this.child.once("close", resolve));
    this.failed = new Promise((_, reject) => {
      this.child.once("error", (error) =>
        reject(new ProviderError("failed", "Codex could not be started.", { details: `${error}` })),
      );
      const stop = () => reject(new DOMException("Cancelled.", "AbortError"));
      options.signal.addEventListener("abort", stop);
      if (options.signal.aborted) stop();
      void this.exited.then((exitCode) =>
        reject(
          new ProviderError("failed", "Codex stopped before it answered.", {
            details: `Exit code ${exitCode}.\n${redact(this.stderr).slice(-2000)}`,
          }),
        ),
      );
    });
    this.failed.catch(() => {});
    this.child.stdin!.on("error", () => {}); // `failed` reports a process that went away.
    this.child.stderr!.on("data", (chunk) => (this.stderr += chunk));
    createInterface({ input: this.child.stdout! }).on("line", (line) => this.receive(line));
  }

  private receive(line: string) {
    let message: {
      id?: number;
      method?: string;
      params?: NotificationParams;
      result?: unknown;
      error?: { message: string };
    };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method && message.id !== undefined) {
      // Codex is asking the client to approve or supply something. This client never does.
      this.send({ id: message.id, error: { code: -32601, message: "Not supported" } });
    } else if (message.method) {
      this.onNotification(message.method, message.params ?? {});
    } else {
      const request = this.pending.get(message.id!);
      this.pending.delete(message.id!);
      if (!request) return;
      if (message.error) {
        request.reject(
          new ProviderError("failed", "Codex refused a request.", {
            details: redact(`${request.method}: ${message.error.message}`),
          }),
        );
      } else {
        request.resolve(message.result as never);
      }
    }
  }

  private send(message: object) {
    this.child.stdin!.write(`${JSON.stringify(message)}\n`);
  }

  request<T>(method: string, params: object = {}): Promise<T> {
    const id = this.nextId++;
    const answer = new Promise<T>((resolve, reject) =>
      this.pending.set(id, { method, resolve: resolve as (value: never) => void, reject }),
    );
    this.send({ method, id, params });
    return Promise.race([answer, this.failed]);
  }

  async initialize() {
    await this.request("initialize", {
      clientInfo: { name: "bloom_ai_image_tools", title: "Bloom AI Image Tools", version: "1" },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: "initialized" });
  }

  private async waitForExit() {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => (timer = setTimeout(resolve, CLOSE_TIMEOUT_MS)));
    await Promise.race([this.exited, waited]);
    clearTimeout(timer);
  }

  /** Resolves when the process is gone. After a cancel it gets no time to finish its work. */
  async close() {
    this.child.stdin!.end();
    if (!this.signal.aborted) await this.waitForExit();
    this.programs.stop(this.child);
    await this.waitForExit();
  }
}

const toUsage = ({ rateLimits }: RateLimitsAnswer): SubscriptionUsageLimit[] =>
  [rateLimits?.primary, rateLimits?.secondary]
    .filter((window) => !!window)
    .map((window) => ({
      usedPercent: window.usedPercent,
      ...(window.windowDurationMins ? { periodMinutes: window.windowDurationMins } : {}),
      ...(window.resetsAt ? { resetsAt: window.resetsAt * 1000 } : {}),
    }));

const limitReached = (resetsAtMs: number | undefined, details?: string) =>
  new ProviderError("limit-reached", "The ChatGPT plan's limit has been reached.", {
    resetsAt: resetsAtMs || undefined,
    details,
  });

/** Why this account cannot make images; null when it can. */
const findPlanProblem = (account: AccountAnswer["account"]): ProviderError | null => {
  if (account?.type !== "chatgpt") {
    return new ProviderError("not-signed-in", "Codex is not signed in with ChatGPT.");
  }
  if (account.planType === "free") {
    return new ProviderError(
      "not-included-in-plan",
      "The ChatGPT Free plan does not include making images in Codex.",
    );
  }
  return null;
};

/** What the page shows of the account. Codex names plans in lower case: "plus", "edu_pro". */
const describeAccount = ({
  email,
  planType,
  workspaceName,
}: NonNullable<AccountAnswer["account"]>): SubscriptionSignedInAccount => ({
  ...(email ? { email } : {}),
  ...(planType && planType !== "unknown"
    ? { plan: planType[0].toUpperCase() + planType.slice(1).replaceAll("_", " ") }
    : {}),
  ...(workspaceName ? { workspaceName } : {}),
});

interface TurnOutcome {
  image?: ThreadItem;
  failedImage?: ThreadItem;
  error?: TurnError;
  agentText: string;
}

/** Sends the prompt, and waits for the image or for the end of the turn. */
const runTurn = async (
  server: AppServer,
  threadId: string,
  prompt: string,
): Promise<TurnOutcome> => {
  const outcome: TurnOutcome = { agentText: "" };
  const finished = new Promise<void>((resolve) => {
    server.onNotification = (method, params) => {
      if (params.threadId !== threadId) return;
      const { item } = params;
      if (method === "item/completed" && item?.type === "imageGeneration") {
        if (item.status !== "completed") {
          outcome.failedImage = item;
        } else if (!outcome.image) {
          outcome.image = item;
          server.request("turn/interrupt", { threadId, turnId: params.turnId }).catch(() => {});
        }
      } else if (method === "item/completed" && item?.type === "agentMessage") {
        outcome.agentText = item.text ?? "";
      } else if (method === "error" && !params.willRetry) {
        outcome.error = params.error;
      } else if (method === "turn/completed") {
        outcome.error = params.turn?.error ?? outcome.error;
        resolve();
      }
    };
  });
  await server.request("turn/start", {
    threadId,
    input: [{ type: "text", text: prompt, text_elements: [] }],
  });
  await Promise.race([finished, server.failed]);
  return outcome;
};

/** The error for a turn that ended without an image, from what Codex reported about it. */
const explainMissingImage = async (
  server: AppServer,
  { failedImage, error, agentText }: TurnOutcome,
): Promise<ProviderError> => {
  const details = redact(
    [error?.message, agentText, failedImage?.failure && JSON.stringify(failedImage.failure)]
      .filter(Boolean)
      .join("\n"),
  );
  if (failedImage?.failure?.type === "usageLimitExceeded") {
    return limitReached((failedImage.failure.resetsAt ?? 0) * 1000, details);
  }
  if (error?.codexErrorInfo === "usageLimitExceeded") {
    const usage = toUsage(
      await server.request<RateLimitsAnswer>("account/rateLimits/read").catch(() => ({})),
    );
    const full = usage.filter((limit) => limit.usedPercent >= 100);
    return limitReached(Math.max(0, ...full.map((limit) => limit.resetsAt ?? 0)), details);
  }
  if (error?.codexErrorInfo === "unauthorized") {
    return new ProviderError("not-signed-in", "The ChatGPT sign-in is no longer valid.", {
      details,
    });
  }
  return new ProviderError("no-image", "Codex made no image.", {
    details: details || "Codex gave no reason.",
  });
};

/** The image's bytes. Removes the copy that Codex keeps in its own folder. */
const takeImage = async (image: ThreadItem): Promise<Buffer> => {
  if (image.savedPath) {
    const bytes = await readFile(image.savedPath);
    await unlink(image.savedPath).catch(() => {});
    await rmdir(path.dirname(image.savedPath)).catch(() => {});
    return bytes;
  }
  if (image.result) return Buffer.from(image.result, "base64");
  throw new ProviderError("no-image", "Codex reported an image but gave no file for it.");
};

/** Only this address may be opened for the person to sign in on. */
const isOpenAiSignInUrl = (url: string) => {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && /(^|\.)(openai|chatgpt)\.com$/.test(hostname);
  } catch {
    return false;
  }
};

export const createCodexProvider = (locate: () => Program | null = locateCodex): PlanProvider => {
  const programs = new RunningPrograms();
  const startServer = (options: { cwd?: string; signal: AbortSignal }) => {
    const program = locate();
    if (!program) throw new ProviderError("not-installed", "Codex is not installed.");
    return new AppServer(programs, program, options);
  };
  const withServer = async <T>(
    signal: AbortSignal,
    work: (server: AppServer) => Promise<T>,
  ): Promise<T> => {
    const server = startServer({ signal });
    try {
      await server.initialize();
      return await work(server);
    } finally {
      await server.close();
    }
  };

  return {
    id: "chatgpt",
    dispose: () => programs.dispose(),

    async check() {
      if (!locate()) return { state: "not-installed" };
      return withServer(AbortSignal.timeout(30_000), async (server) => {
        const { account } = await server.request<AccountAnswer>("account/read", {
          refreshToken: false,
        });
        if (account?.type !== "chatgpt") return { state: "signed-out" };
        const described = describeAccount(account);
        const problem = findPlanProblem(account);
        if (problem) {
          return {
            state: "error",
            account: described,
            error: { ...problem.failure, during: "check" },
          };
        }
        // The plan works without this, so a failure here only leaves the limits out.
        const limits = await server
          .request<RateLimitsAnswer>("account/rateLimits/read")
          .catch((): RateLimitsAnswer => ({}));
        return { state: "ready", account: described, usage: toUsage(limits) };
      });
    },

    signIn: (signal, report) =>
      withServer(signal, async (server) => {
        let loginId: string | undefined;
        const completed = new Promise<void>((resolve, reject) => {
          server.onNotification = (method, params) => {
            if (method !== "account/login/completed") return;
            if (params.loginId && loginId && params.loginId !== loginId) return;
            if (params.success) resolve();
            else
              reject(
                new ProviderError("failed", "The sign-in did not succeed.", {
                  details: redact((params as LoginCompletedParams).error ?? ""),
                }),
              );
          };
        });
        completed.catch(() => {});
        const login = await server.request<{ loginId: string; authUrl: string }>(
          "account/login/start",
          { type: "chatgpt" },
        );
        loginId = login.loginId;
        if (!isOpenAiSignInUrl(login.authUrl)) {
          throw new ProviderError("failed", "Codex gave an unexpected sign-in address.");
        }
        report({ signInUrl: login.authUrl });
        await Promise.race([completed, server.failed]);
      }),

    async makeImage({ prompt, images }, signal) {
      if (images.length > MAX_INPUT_IMAGES) {
        throw new ProviderError(
          "bad-input",
          `Codex accepts at most ${MAX_INPUT_IMAGES} input images.`,
        );
      }
      const cwd = await mkdtemp(path.join(tmpdir(), "bloom-codex-"));
      let server: AppServer | undefined;
      // The process works in the folder, which Windows removes only when the process is gone.
      const cleanUp = async () => {
        await server?.close();
        await rm(cwd, { recursive: true, force: true }).catch(() => {});
      };
      try {
        const imagePaths = await writeInputImages(cwd, images);
        signal.throwIfAborted();
        server = startServer({ cwd, signal });
        await server.initialize();
        const { account } = await server.request<AccountAnswer>("account/read", {
          refreshToken: false,
        });
        const problem = findPlanProblem(account);
        if (problem) throw problem;
        const models = await server
          .request<{ data?: { id: string }[] }>("model/list")
          .catch(() => ({ data: [] }));
        const hasPreferred = models.data?.some((model) => model.id === PREFERRED_TEXT_MODEL);
        const { thread } = await server.request<{ thread: { id: string } }>("thread/start", {
          // Without a name, Codex uses its default model.
          ...(hasPreferred ? { model: PREFERRED_TEXT_MODEL } : {}),
          cwd,
          ephemeral: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          baseInstructions: BASE_INSTRUCTIONS,
          developerInstructions: requestInstructions(imagePaths),
          config: { model_reasoning_effort: "low", web_search: "disabled" },
        });
        const outcome = await runTurn(server, thread.id, prompt);
        if (!outcome.image) throw await explainMissingImage(server, outcome);
        const bytes = await takeImage(outcome.image);
        // Nobody waits for this, because Codex can take seconds to end.
        void cleanUp();
        return bytes;
      } catch (error) {
        await cleanUp();
        throw error;
      }
    },
  };
};
