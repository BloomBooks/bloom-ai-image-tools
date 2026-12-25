import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

/** A program with the arguments that always come first. It is started without a shell. */
export interface Program {
  file: string;
  args: string[];
}

/** Stop a process and everything that it started. */
export const killTree = (child: ChildProcess) => {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    child.kill();
  }
};

/** Remove what must not be shown or logged from a program's output: emails, tokens, URL queries. */
export const redact = (text: string): string =>
  text
    // Terminal colors and the like.
    // oxlint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/g, "$1?[removed]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]")
    .replace(/\b(Bearer\s+)\S+/gi, "$1[removed]")
    .replace(/(?:\bya29\.|\beyJ|\bsk-|\bAIza|\b1\/\/)[\w./+-]{8,}/g, "[removed]");

/** A file of this name in a folder of the PATH, or null. Never looks in the current folder. */
export const findOnPath = (names: string[]): string | null => {
  const folders = (process.env.PATH ?? "").split(path.delimiter).filter((f) => path.isAbsolute(f));
  for (const folder of folders) {
    for (const name of names) {
      const file = path.join(folder, name);
      if (existsSync(file)) return file;
    }
  }
  return null;
};

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Run a program to its end. `onLine` gets each line of its output, both kinds, as it comes. */
export const run = (
  program: Program,
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeoutMs: number;
    signal?: AbortSignal;
    onLine?: (line: string, from: "stdout" | "stderr") => void;
  },
): Promise<RunResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(program.file, program.args, {
      env: options.env,
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const result: RunResult = { exitCode: null, stdout: "", stderr: "", timedOut: false };
    const stop = () => killTree(child);
    const timer = setTimeout(() => {
      result.timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", stop);
    if (options.signal?.aborted) stop();
    for (const from of ["stdout", "stderr"] as const) {
      createInterface({ input: child[from] }).on("line", (line) => {
        result[from] += `${line}\n`;
        options.onLine?.(line, from);
      });
    }
    const finish = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
    };
    child.once("error", (error) => {
      finish();
      reject(error);
    });
    child.once("close", (exitCode) => {
      finish();
      resolve({ ...result, exitCode });
    });
  });
