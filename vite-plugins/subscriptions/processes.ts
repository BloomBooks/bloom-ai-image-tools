import { type ChildProcess, spawn, type SpawnOptions, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

/** A program with the arguments that always come first. It is started without a shell. */
export interface Program {
  file: string;
  args: string[];
}

/** This process's environment without the variables of these names, however they are cased. */
export const environmentWithout = (names: readonly string[]): NodeJS.ProcessEnv => {
  const removed = names.map((name) => name.toLowerCase());
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !removed.includes(name.toLowerCase())),
  );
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

/** The programs that one provider has running, so that none of them outlives it. */
export class RunningPrograms {
  private readonly children = new Set<ChildProcess>();
  private isDisposed = false;

  start(program: Program, options: SpawnOptions): ChildProcess {
    if (this.isDisposed) throw new Error("The server is stopping.");
    const child = spawn(program.file, program.args, { ...options, windowsHide: true });
    // A program that could not be started has no process id, and nothing to stop.
    if (child.pid) {
      this.children.add(child);
      child.once("exit", () => this.children.delete(child));
    }
    return child;
  }

  /** Start to stop a program and everything that it started. Its "close" event tells the end. */
  stop(child: ChildProcess) {
    if (!this.children.has(child)) return;
    if (process.platform === "win32") {
      spawn("taskkill", taskkillArgs(child), { windowsHide: true, stdio: "ignore" }).on(
        "error",
        () => child.kill(),
      );
    } else {
      child.kill();
    }
  }

  /** Stop all of them before returning, because this process may end right after. */
  dispose() {
    this.isDisposed = true;
    for (const child of this.children) {
      if (process.platform === "win32") {
        spawnSync("taskkill", taskkillArgs(child), { windowsHide: true });
      } else {
        child.kill();
      }
    }
    this.children.clear();
  }

  /** Run a program to its end. `onLine` gets each line of its output, both kinds, as it comes. */
  run(
    program: Program,
    options: {
      env: NodeJS.ProcessEnv;
      cwd?: string;
      timeoutMs: number;
      signal?: AbortSignal;
      onLine?: (line: string, from: "stdout" | "stderr") => void;
    },
  ): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const child = this.start(program, {
        env: options.env,
        cwd: options.cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const result: RunResult = { exitCode: null, stdout: "", stderr: "", timedOut: false };
      const stop = () => this.stop(child);
      const timer = setTimeout(() => {
        result.timedOut = true;
        stop();
      }, options.timeoutMs);
      options.signal?.addEventListener("abort", stop);
      if (options.signal?.aborted) stop();
      for (const from of ["stdout", "stderr"] as const) {
        createInterface({ input: child[from]! }).on("line", (line) => {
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
  }
}

const taskkillArgs = (child: ChildProcess) => ["/pid", String(child.pid), "/T", "/F"];
