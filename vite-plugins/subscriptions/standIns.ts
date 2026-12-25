import { existsSync } from "node:fs";
import path from "node:path";
import { createAntigravityProvider } from "./antigravity.ts";
import { createCodexProvider } from "./codex.ts";
import type { Program } from "./processes.ts";
import type { PlanProvider } from "./provider.ts";

/**
 * The real providers, run against stand-ins for the companies' programs. The folder is the
 * stand-in computer: `installed-agy` in it means that Antigravity is installed, and so on (see
 * tests/plan-stand-ins). For tests only.
 */
export const createStandInProviders = (folder: string, scriptsFolder: string): PlanProvider[] => {
  const program = (name: string): Program => ({
    file: process.execPath,
    args: [path.resolve("tests/plan-stand-ins", name), folder],
  });
  const ifInstalled = (marker: string, name: string) => () =>
    existsSync(path.join(folder, marker)) ? program(name) : null;
  return [
    createCodexProvider(ifInstalled("installed-codex", "codex.mjs")),
    createAntigravityProvider({
      locate: ifInstalled("installed-agy", "agy.mjs"),
      installer: () => program("installer.mjs"),
      signInWindow: (window) => ({ ...window, env: process.env }),
      dataFolder: path.join(folder, "antigravity-cli"),
      scriptsFolder,
      signInPollMs: 200,
      platform: "win32",
    }),
  ];
};
