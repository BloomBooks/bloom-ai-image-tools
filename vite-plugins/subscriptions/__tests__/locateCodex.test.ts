import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locateCodex } from "../codex";

// What npm writes for a program of a package.
const NPM_CMD = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`.replaceAll("\n", "\r\n");

// Only on Windows does npm write such a file.
describe.runIf(process.platform === "win32")("locateCodex", () => {
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "locate codex-"));
    writeFileSync(path.join(folder, "codex.cmd"), NPM_CMD);
    vi.stubEnv("PATH", folder);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it("runs the script that npm's .cmd file names with Node, since a .cmd needs a shell", () => {
    const script = path.join(folder, "node_modules", "@openai", "codex", "bin", "codex.js");
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, "");
    expect(locateCodex()).toEqual({ file: process.execPath, args: [script] });
  });

  it("finds nothing when the script is gone", () => {
    expect(locateCodex()).toBeNull();
  });
});
