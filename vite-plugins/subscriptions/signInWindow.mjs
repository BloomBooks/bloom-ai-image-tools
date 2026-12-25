// Runs in the small console window that antigravity.ts opens for signing in, because
// `agy login` may ask something and the person should see what it says. When it fails, the
// window stays until Enter is pressed, so that the reason can be read.
//
//   node signInWindow.mjs <program> [arguments...]
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

const [file, ...args] = process.argv.slice(2);
// The settings page tells the person to look for a window of this name.
process.title = "Antigravity sign-in";
console.log(
  "Signing in to Google Antigravity.\n\n" +
    "1. Choose your Google account in your browser.\n" +
    "2. Come back here, type the number of your plan and press Enter.\n",
);
const { status, error } = spawnSync(file, args, { stdio: "inherit" });
if (status !== 0) {
  console.log(`\nThe sign-in did not finish. ${error ?? `(Exit code ${status}.)`}`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  await terminal.question("Press Enter to close this window. ");
  terminal.close();
}
process.exitCode = status ?? 1;
