// Stands in for Google's installer in tests: `installer-fails` in the folder that plays the
// computer makes it fail, and otherwise it "installs" agy.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const computer = process.argv[2];
console.log("Downloading the stand-in for Antigravity");
await sleep(1200);
if (existsSync(path.join(computer, "installer-fails"))) {
  console.error("Fatal: Failed to download binary. Network or DNS issue? ya29.secret-token-value");
  process.exit(1);
}
writeFileSync(path.join(computer, "installed-agy"), "");
console.log("Installed");
