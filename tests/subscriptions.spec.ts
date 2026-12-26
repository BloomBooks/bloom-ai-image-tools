import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { ENV_KEY_SKIP_FLAG } from "../lib/authFlags";
import {
  closeSettingsDialog,
  openSettingsDialog,
  resetImageToolsPersistence,
} from "./playwright_helpers";

// Making images with the person's own ChatGPT or Google plan, from setting it up to the
// picture. The whole path is the real one, dev server included, except the companies' programs:
// tests/plan-stand-ins plays those. The specs share one server and one stand-in computer, so
// they run one after the other.
//
// The server is this file's own, because the one in playwright.config.ts has plans turned off.
test.describe.configure({ mode: "serial" });

const BATCH_ROUTE = "/?mode=bloom-harness";
let server: ViteDevServer;
let baseUrl = "";
let computer = "";

const put = (name: string, content = "") => writeFileSync(path.join(computer, name), content);
const calls = (name: string) => {
  const file = path.join(computer, name);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};

test.beforeAll(async () => {
  test.setTimeout(60_000);
  computer = mkdtempSync(path.join(tmpdir(), "plan-stand-ins-"));
  delete process.env.BLOOM_AI_PLANS;
  process.env.BLOOM_AI_PLANS_STAND_INS = computer;
  server = await createServer({
    root: process.cwd(),
    cacheDir: path.join(computer, "vite-cache"),
    // Vite takes port 0 for its usual 5173, and goes on to the next one when that is taken. It sees
    // that only at the address that it listens on itself, which must be the one that the browser
    // tries first for "localhost".
    server: { host: "localhost", port: 0, open: false, watch: null },
    logLevel: "warn",
  });
  await server.listen();
  const { port } = server.httpServer!.address() as AddressInfo;
  baseUrl = `http://localhost:${port}`;
  await server.warmupRequest("/index.tsx");
});

test.afterAll(async () => {
  await server?.close();
  rmSync(computer, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** The stand-in computer as a new person has it, with only these things done on it. */
const startWith = async (page: Page, files: string[], route = "/") => {
  for (const name of [
    "installed-agy",
    "signed-in",
    "installer-fails",
    "installed-codex",
    "codex-plan",
    "agy-behavior.json",
    "agy-calls.jsonl",
    "agy-quota-left",
    "agy-usage-reads",
    "codex-used-percent",
    "codex-behavior.json",
    "codex-calls.jsonl",
    "starts.jsonl",
  ]) {
    rmSync(path.join(computer, name), { force: true });
  }
  for (const name of files) put(name, name === "codex-plan" ? "plus" : "");
  await resetImageToolsPersistence(page, `${baseUrl}${route}`);
};

const openSettings = async (page: Page) => {
  await openSettingsDialog(page);
  // Looks again at the stand-in computer, which the test before this one may have left otherwise.
  await expect(page.getByRole("radiogroup")).toBeVisible();
};
const connectionCard = (page: Page, id: "chatgpt" | "google" | "openrouter") =>
  page.getByTestId(`plan-card-${id}`);
const radio = (page: Page, id: "chatgpt" | "google" | "openrouter") =>
  connectionCard(page, id).getByRole("radio");
const expectState = (page: Page, provider: "chatgpt" | "google", state: string) =>
  expect(connectionCard(page, provider)).toHaveAttribute("data-state", state, { timeout: 15_000 });

const describeImage = async (page: Page) => {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByText("Create an Image", { exact: true }).click();
  const card = page.locator('[data-tool-id="generate_image"]');
  await card.locator("textarea").first().fill("a red hen");
  return card.getByRole("button", { name: "Go", exact: true });
};
const resultImage = (page: Page) => page.getByTestId("result-panel").locator("img").first();
const shot = async (page: Page, name: string) => {
  const folder = process.env.PLAN_SCREENSHOTS;
  if (!folder) return;
  await page.waitForTimeout(400); // Menus and radio buttons fade.
  await page.screenshot({ path: path.join(folder, `${name}.png`) });
};

test("Google: from not installed, by the buttons, to a picture without OpenRouter", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await startWith(page, []);
  await openSettings(page);
  await expectState(page, "google", "not-installed");
  await expectState(page, "chatgpt", "not-installed");
  await expect(radio(page, "google")).toBeDisabled();
  await connectionCard(page, "google").scrollIntoViewIfNeeded();
  await shot(page, "01-not-installed");

  await page.getByTestId("plan-google-install").click();
  await expectState(page, "google", "installing");
  await expect(page.getByTestId("subscription-details")).toBeVisible();
  await connectionCard(page, "google").locator("summary").click();
  await shot(page, "02-installing");
  await expectState(page, "google", "signed-out");
  await shot(page, "03-installed-signed-out");

  await page.getByTestId("plan-google-sign-in").click();
  await expectState(page, "google", "signing-in");
  await shot(page, "04-signing-in");
  await expectState(page, "google", "ready");
  await connectionCard(page, "google").scrollIntoViewIfNeeded();
  // Setting it up was the person's own doing, so it is chosen now.
  await expect(radio(page, "google")).toBeChecked();
  await shot(page, "05-ready");
  await closeSettingsDialog(page);

  // With no OpenRouter key, the tool runs on the plan without being told to.
  const go = await describeImage(page);
  await expect(page.getByTestId("plan-in-use")).toBeVisible();
  await expect(go).toBeEnabled();
  await go.click();
  await expect(resultImage(page)).toBeVisible({ timeout: 20_000 });
  await shot(page, "06-google-result");
  expect(calls("agy-calls.jsonl")).toHaveLength(1);
});

test("Google: an install that fails says why, and can be tried again", async ({ page }) => {
  test.setTimeout(60_000);
  await startWith(page, ["installer-fails"]);
  await openSettings(page);
  await expectState(page, "google", "not-installed");
  await page.getByTestId("plan-google-install").click();
  await expectState(page, "google", "error");
  const card = connectionCard(page, "google");
  await card.locator("summary").click();
  await expect(card.getByTestId("subscription-details")).toContainText("Failed to download");
  await card.scrollIntoViewIfNeeded();
  await shot(page, "07-install-failed");

  rmSync(path.join(computer, "installer-fails"));
  await page.getByTestId("plan-google-try-again").click();
  await expectState(page, "google", "signed-out");
});

test("Google: a used-up limit is told once, and is not asked about again", async ({ page }) => {
  test.setTimeout(60_000);
  await startWith(page, ["installed-agy", "signed-in"]);
  put("agy-behavior.json", '{"image":"limit"}');
  await openSettings(page);
  await expectState(page, "google", "ready");
  await closeSettingsDialog(page);
  await (await describeImage(page)).click();
  await expect(page.getByTestId("error-banner")).toContainText("Google plan allows", {
    timeout: 20_000,
  });
  await shot(page, "08-limit-reached");
  await page.waitForTimeout(1500);
  expect(calls("agy-calls.jsonl")).toHaveLength(1);
});

test("Google: a batch makes one image at a time, and ends at the first failure", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await startWith(page, ["installed-agy", "signed-in"], BATCH_ROUTE);
  await openSettings(page);
  await expectState(page, "google", "ready");
  await closeSettingsDialog(page);

  await page.getByRole("button", { name: /Enhance/i }).click();
  await page.getByText("Custom Edit", { exact: true }).click();
  await page.getByTestId("tool-model-picker-custom").click();
  await expect(page.getByTestId("model-option-subscription/google")).toBeInViewport();
  await shot(page, "09-model-menu");
  await page.getByTestId("model-option-subscription/google").click();
  await page.getByTestId("input-prompt").fill("brighten it");

  const tick = (slot: number) => page.getByTestId(`batch-tick-book-image-${slot}`).click();
  await tick(1);
  await tick(2);
  await page.getByRole("button", { name: "Go (2 Images)" }).click();
  await expect(page.getByTestId("batch-run-status")).not.toBeEmpty();
  await expect(page.getByTestId("batch-run-status")).toBeEmpty({ timeout: 40_000 });
  const starts = calls("agy-calls.jsonl").map(
    (line) => (JSON.parse(line) as { startedAt: number }).startedAt,
  );
  expect(starts).toHaveLength(2);
  // The stand-in takes half a second for an image, so runs at the same time start closer.
  expect(starts[1] - starts[0]).toBeGreaterThan(500);

  put("agy-behavior.json", '{"image":"none"}');
  await tick(3);
  await tick(4);
  await page.getByRole("button", { name: "Go (2 Images)" }).click();
  await expect(page.getByTestId("error-banner")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("batch-run-status")).toBeEmpty();
  expect(calls("agy-calls.jsonl")).toHaveLength(3);
});

test("ChatGPT: signing in opens OpenAI's page, and the plan's limits show", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await context.route("https://auth.openai.com/**", (route) =>
    route.fulfill({ body: "The stand-in for OpenAI's page" }),
  );
  await startWith(page, ["installed-codex"]);
  await openSettings(page);
  await expectState(page, "chatgpt", "signed-out");
  await shot(page, "10-chatgpt-signed-out");
  const popup = context.waitForEvent("page", { timeout: 10_000 });
  await page.getByTestId("plan-chatgpt-sign-in").click();
  expect((await popup).url()).toBe("https://auth.openai.com/stand-in");
  await page.bringToFront();
  await expectState(page, "chatgpt", "ready");
  await expect(connectionCard(page, "chatgpt").getByRole("progressbar")).toHaveCount(2);
  await expect(page.getByTestId("plan-chatgpt-account")).toContainText("name@example.com, Plus");
  await shot(page, "11-chatgpt-ready");
});

/** Plays OpenRouter, and counts what it is asked. No spec here may reach the real one. */
const playOpenRouter = async (context: BrowserContext, account = { credits: 20, used: 15 }) => {
  const asked: string[] = [];
  await context.route("https://openrouter.ai/**", (route) => {
    const url = route.request().url();
    asked.push(url);
    // The answer to the code with which OpenRouter sends the person back.
    if (url.endsWith("/auth/keys")) return route.fulfill({ json: { key: "sk-or-stand-in" } });
    return route.fulfill({
      json: {
        data: url.endsWith("/credits")
          ? { total_credits: account.credits, total_usage: account.used }
          : { label: "k", limit: 5, limit_remaining: 3, usage: 2 },
      },
    });
  });
  return asked;
};
/** Of what OpenRouter was asked, all but the looks at the credits, which are free. */
const askedForWork = (asked: string[]) => asked.filter((url) => !/\/(key|credits)$/.test(url));
const provideOpenRouterKey = async (page: Page) => {
  const input = page.getByTestId("openrouter-api-key-input").locator("input");
  await input.fill("sk-or-stand-in");
  await input.blur();
};

test("one connection is chosen for every tool, and no other is spent from", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const askedOpenRouter = await playOpenRouter(context);
  await startWith(page, ["installed-agy", "signed-in", "installed-codex", "codex-plan"]);
  await openSettings(page);
  await expectState(page, "google", "ready");
  await expectState(page, "chatgpt", "ready");

  // Connecting to OpenRouter is the person's own doing too.
  const howToConnect = connectionCard(page, "openrouter").getByText("paste in an API key below");
  await expect(howToConnect).toBeVisible();
  await provideOpenRouterKey(page);
  await expect(radio(page, "openrouter")).toBeChecked();
  await expect(howToConnect).toHaveCount(0);
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(1);
  await connectionCard(page, "openrouter").scrollIntoViewIfNeeded();
  await shot(page, "12-openrouter-chosen");
  await closeSettingsDialog(page);
  const credits = page.getByRole("link", { name: /left/ });
  await credits.hover();
  await expect(credits.locator("[data-role='credits-tooltip']")).toHaveCSS("opacity", "1");
  await shot(page, "21-header-openrouter");

  const go = await describeImage(page);
  const engineMenu = page.getByTestId("tool-model-picker-generate_image");
  const engines = page.locator('[data-testid^="model-option-"]');
  await engineMenu.click();
  expect(await engines.count()).toBeGreaterThan(2);
  await expect(page.locator('[data-testid^="model-option-subscription/"]')).toHaveCount(0);
  await page.getByTestId("model-option-google/gemini-nano-banana-3").click();

  await openSettings(page);
  await radio(page, "google").check();
  await connectionCard(page, "chatgpt").scrollIntoViewIfNeeded();
  await shot(page, "13-google-chosen");
  await closeSettingsDialog(page);
  await expect(page.getByTestId("plan-in-use")).toContainText("Using your Google plan");
  await expect(page.getByText("OpenRouter Credits", { exact: true })).toHaveCount(0);
  askedOpenRouter.length = 0;

  await engineMenu.click();
  await expect(engines).toHaveCount(1);
  await expect(page.getByTestId("model-option-subscription/google")).toBeVisible();
  await page.getByTestId("model-option-subscription/google").click();
  await go.click();
  await expect(resultImage(page)).toBeVisible({ timeout: 20_000 });
  expect(calls("agy-calls.jsonl")).toHaveLength(1);

  // Google does this tool's job poorly, which it says, and OpenRouter must not stand in for it.
  await page.getByRole("button", { name: /Enhance/i }).click();
  await page.getByText("Improve Quality", { exact: true }).click();
  const improveQuality = page.locator('[data-tool-id="improve_quality"]');
  await expect(improveQuality.getByTestId("weak-plan-warning")).toBeVisible();
  await expect(improveQuality.getByTestId("connection-problem")).toHaveCount(0);
  await shot(page, "14-weak-on-google");
  // With the settings closed, not even the credits are looked at.
  expect(askedOpenRouter).toEqual([]);
  await openSettings(page);
  // The settings show the credits though a plan is in use.
  const openRouterCard = connectionCard(page, "openrouter");
  const keyBar = openRouterCard.getByRole("progressbar", { name: "This key's limit" });
  const accountBar = openRouterCard.getByRole("progressbar", { name: /whole OpenRouter account/ });
  await expect(keyBar).toHaveAttribute("aria-valuenow", "60");
  await expect(accountBar).toHaveAttribute("aria-valuenow", "25");
  await connectionCard(page, "openrouter").scrollIntoViewIfNeeded();
  await shot(page, "22-credits-in-settings");
  await radio(page, "chatgpt").check();
  await shot(page, "15-chatgpt-chosen");
  await closeSettingsDialog(page);
  await expect(improveQuality.getByTestId("weak-plan-warning")).toHaveCount(0);
  await expect(page.getByTestId("plan-in-use")).toContainText("Using your ChatGPT plan");

  // ChatGPT cannot do this tool's job at all, so there is nothing to press but the way out.
  await page.getByRole("button", { name: "Games", exact: true }).click();
  await page.getByText("Make GIF", { exact: true }).click();
  const makeGif = page.locator('[data-tool-id="make_gif"]');
  await expect(makeGif.getByTestId("connection-problem")).toBeVisible();
  await expect(makeGif.getByRole("button", { name: "Go", exact: true })).toHaveCount(0);
  await makeGif.getByRole("button", { name: "Open settings" }).click();
  await closeSettingsDialog(page);

  // The choice is there after a reload, and still nothing has gone to OpenRouter.
  expect(askedForWork(askedOpenRouter)).toEqual([]);
  askedOpenRouter.length = 0;
  await page.waitForTimeout(3000); // The editor saves its state after a pause.
  await page.reload();
  await expect(page.getByTestId("plan-in-use")).toContainText("Using your ChatGPT plan");
  expect(askedOpenRouter).toEqual([]);

  await openSettings(page);
  await radio(page, "openrouter").check();
  await closeSettingsDialog(page);
  await expect(page.getByText("OpenRouter Credits", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click(); // Closed by the reload.
  await page.getByText("Create an Image", { exact: true }).click();
  await engineMenu.click();
  await expect(page.getByTestId("model-option-google/gemini-nano-banana-3")).toHaveClass(
    /Mui-selected/,
  );
});

test("a chosen plan that stops being ready stops the tools, and nothing takes its place", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const askedOpenRouter = await playOpenRouter(context);
  await startWith(page, ["installed-agy", "signed-in", "installed-codex", "codex-plan"]);
  await openSettings(page);
  await expectState(page, "google", "ready");
  await provideOpenRouterKey(page);
  await radio(page, "google").check();
  await closeSettingsDialog(page);
  await expect(page.getByTestId("plan-in-use")).toContainText("Using your Google plan");
  askedOpenRouter.length = 0;

  rmSync(path.join(computer, "signed-in"));
  await openSettings(page);
  // A plan that is ready is asked again without a sign of it, so ask until it has noticed.
  await expect(async () => {
    await closeSettingsDialog(page);
    await openSettings(page);
    await expect(connectionCard(page, "google")).toHaveAttribute("data-state", "signed-out", {
      timeout: 2000,
    });
  }).toPass({ timeout: 20_000 });
  await expect(radio(page, "google")).toBeChecked();
  await closeSettingsDialog(page);

  await expect(page.getByTestId("plan-in-use")).toHaveText("Your Google plan is not ready");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByText("Create an Image", { exact: true }).click();
  await expect(page.getByTestId("connection-problem")).toBeVisible();
  await shot(page, "16-chosen-plan-not-ready");
  expect(askedForWork(askedOpenRouter)).toEqual([]);
  expect(calls("agy-calls.jsonl")).toHaveLength(0);
  expect(calls("codex-calls.jsonl")).toHaveLength(0);
});

test("coming back from OpenRouter's own sign-in page chooses OpenRouter", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  await playOpenRouter(context);
  await startWith(page, ["installed-agy", "signed-in"]);
  await page.evaluate(() => {
    localStorage.setItem("bloom-ai-image-tools:connection", "google");
    localStorage.setItem("openrouter_code_verifier", "a-verifier");
  });
  await page.goto(`${baseUrl}/?code=a-code`);
  await expect(page.getByText("OpenRouter Credits", { exact: true })).toBeVisible();
  await openSettings(page);
  await expect(radio(page, "openrouter")).toBeChecked();
});

for (const [what, account, percent] of [
  ["the key's limit", { credits: 20, used: 15 }, "60"], // $3 of $5, and $5 of $20.
  ["the account's credits", { credits: 20, used: 18 }, "10"], // $3 of $5, and $2 of $20.
] as const) {
  test(`the header's OpenRouter bar follows ${what} when less is left of it`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    await playOpenRouter(context, account);
    await startWith(page, []);
    await openSettings(page);
    await provideOpenRouterKey(page);
    await closeSettingsDialog(page);
    const bar = page.getByRole("link", { name: /left of/ }).locator("[role='progressbar']");
    await expect(bar).toHaveAttribute("aria-valuenow", percent);
  });
}

test("while an image is being made, the connection stays, and then a finished setup takes over", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.route("https://auth.openai.com/**", (route) => route.fulfill({ body: "" }));
  await startWith(page, ["installed-agy", "signed-in", "installed-codex"]);
  put("agy-behavior.json", '{"delayMs":8000}');
  await openSettings(page);
  await expectState(page, "google", "ready");
  await radio(page, "google").check();
  await closeSettingsDialog(page);
  await (await describeImage(page)).click();

  await openSettings(page);
  await expect(radio(page, "google")).toBeDisabled();
  await expect(radio(page, "openrouter")).toBeDisabled();
  await expect(page.getByText("when the image that is being made is done")).toBeVisible();
  await page.getByTestId("plan-chatgpt-sign-in").click();
  await expectState(page, "chatgpt", "ready");
  await expect(radio(page, "chatgpt")).toBeDisabled();
  await expect(radio(page, "google")).toBeChecked();
  expect(calls("agy-calls.jsonl")).toHaveLength(0); // The image is still to come.

  await expect(radio(page, "chatgpt")).toBeChecked({ timeout: 20_000 });
  await expect(radio(page, "google")).toBeEnabled();
  expect(calls("agy-calls.jsonl")).toHaveLength(1);
  await closeSettingsDialog(page);
  await expect(resultImage(page)).toBeVisible();
});

test("after an image, only the plan that made it is looked at again", async ({ page }) => {
  test.setTimeout(60_000);
  const starts = (program: string) =>
    calls("starts.jsonl").filter((line) => line.includes(`"program":"${program}"`)).length;
  await startWith(page, ["installed-agy", "signed-in", "installed-codex", "codex-plan"]);
  await openSettings(page);
  await expectState(page, "google", "ready");
  await expectState(page, "chatgpt", "ready");
  await radio(page, "chatgpt").check();
  put("codex-used-percent", "60");
  await closeSettingsDialog(page);
  const agyStarts = starts("agy");
  await (await describeImage(page)).click();
  await expect(resultImage(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("plan-in-use")).toContainText("40% left", { timeout: 15_000 });
  expect(starts("agy")).toBe(agyStarts);
});

test("ChatGPT: a batch goes on after an ordinary failure, and ends at a used-up limit", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await startWith(page, ["installed-codex", "codex-plan"], BATCH_ROUTE);
  await openSettings(page);
  await expectState(page, "chatgpt", "ready");
  await closeSettingsDialog(page);
  await page.getByRole("button", { name: /Enhance/i }).click();
  await page.getByText("Custom Edit", { exact: true }).click();
  await page.getByTestId("input-prompt").fill("brighten it");
  for (const slot of [1, 2]) await page.getByTestId(`batch-tick-book-image-${slot}`).click();
  const go = page.getByRole("button", { name: "Go (2 Images)" });

  put("codex-behavior.json", '{"image":"no-image"}');
  await go.click();
  await expect(page.getByTestId("error-banner")).toContainText("2 failed", { timeout: 30_000 });
  expect(calls("codex-calls.jsonl")).toHaveLength(2);

  put("codex-behavior.json", '{"image":"limit"}');
  await go.click();
  await expect(page.getByTestId("error-banner")).toContainText("ChatGPT plan allows", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("batch-run-status")).toBeEmpty();
  expect(calls("codex-calls.jsonl")).toHaveLength(3);
});

test("in look-around mode the host's plans are neither offered nor asked about", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/__subscriptions/")) asked.push(request.url());
  });
  // The same page does ask where the tools can be used.
  await startWith(page, ["installed-agy", "signed-in"], BATCH_ROUTE);
  await expect(page.getByTestId("plan-in-use")).toBeVisible({ timeout: 8000 });
  expect(asked.length).toBeGreaterThan(0);

  await page.goto("about:blank");
  asked.length = 0;
  await page.goto(`${baseUrl}${BATCH_ROUTE}&playground=on`);
  await page.getByTestId("playground-notice-dismiss").click();
  await openSettingsDialog(page);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("without a host for plans, the settings hold only OpenRouter", async ({ page }) => {
  // The server of playwright.config.ts, where plans are off.
  await page.addInitScript(() => localStorage.setItem("bloom-ai-image-tools:connection", "google"));
  await resetImageToolsPersistence(page);
  await page.getByRole("button", { name: /^Settings\s+•/i }).click();
  await expect(page.getByTestId("openrouter-api-key-input")).toBeVisible();
  await expect(page.getByRole("radiogroup")).toHaveCount(0);
  await closeSettingsDialog(page);
  await expect(page.getByTestId("openrouter-connect-cta")).toBeVisible();
  await expect(page.getByTestId("plan-in-use")).toHaveCount(0);
});

// A typed key is taken when the field loses the focus, so while the mouse goes down on a button.
// Nothing may move the button away before the mouse comes up. A pasted key is taken at once.
for (const withPlans of [true, false]) {
  test(`a button works at the first click after a key is pasted, ${withPlans ? "with" : "without"} plans`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    await playOpenRouter(context);
    // Without plans, it is the server of playwright.config.ts.
    if (withPlans) await startWith(page, []);
    else await resetImageToolsPersistence(page);
    await openSettingsDialog(page);
    const dialog = page.getByRole("dialog");
    const howToConnect = dialog.getByText("paste in an API key below");
    const heldClick = (name: string) =>
      dialog.getByRole("button", { name, exact: true }).click({ delay: 100 });

    // Without the real clipboard, which belongs to the person at the computer.
    const paste = async (key: string) => {
      const input = dialog.getByLabel("Connect with OpenRouter API key");
      await input.focus();
      await input.evaluate((element, text) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text", text);
        element.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      }, key);
      await expect(dialog.getByLabel("Connected with OpenRouter API key")).toHaveValue(key);
    };

    await paste("sk-or-stand-in");
    await heldClick("Test the Key");
    await expect(dialog.getByRole("status")).toHaveText("Key verified, $3.00 available");
    await expect(howToConnect).toHaveCount(0);

    await heldClick("Forget Key");
    await expect(howToConnect).toBeVisible();
    await context.route("https://openrouter.ai/api/v1/key", (route) =>
      route.fulfill({ status: 401, json: { error: { message: "User not found." } } }),
    );
    await paste("sk-or-wrong");
    await heldClick("Test the Key");
    await expect(dialog.getByRole("status")).toContainText("User not found.");

    await heldClick("Forget Key");
    await dialog.getByLabel("Connect with OpenRouter API key").fill("sk-or-typed");
    await heldClick("Close");
    await expect(dialog).toHaveCount(0);
    await openSettingsDialog(page);
    await expect(dialog.getByLabel("Connected with OpenRouter API key")).toHaveValue("sk-or-typed");
  });
}

test("forgetting a key that was only typed leaves the plan in use", async ({ page, context }) => {
  const asked = await playOpenRouter(context);
  await startWith(page, ["installed-agy", "signed-in"]);
  await openSettings(page);
  await expectState(page, "google", "ready");
  await radio(page, "google").check();
  const input = page.getByLabel("Connect with OpenRouter API key");
  await input.fill("sk-or-stand-in");
  await page.getByRole("button", { name: "Forget Key" }).click({ delay: 100 });
  await expect(input).toHaveValue("");
  await closeSettingsDialog(page);
  await expect(page.getByTestId("plan-in-use")).toContainText("Google");
  await openSettings(page);
  await expect(radio(page, "google")).toBeChecked();
  expect(asked.filter((url) => /\/(key|credits)$/.test(url))).toEqual([]);
});

test('without plans, "Test the Key" works at the first click after a key is typed', async ({
  page,
  context,
}) => {
  await playOpenRouter(context);
  await resetImageToolsPersistence(page);
  await openSettingsDialog(page);
  await page.getByLabel("Connect with OpenRouter API key").fill("sk-or-stand-in");
  await page.getByRole("button", { name: "Test the Key" }).click({ delay: 100 });
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("Key verified");
});

test("a picture of a kind that a plan does not take is sent as a PNG", async ({ page }) => {
  test.setTimeout(60_000);
  await startWith(page, ["installed-codex", "codex-plan"]);
  await openSettings(page);
  await expectState(page, "chatgpt", "ready");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
  const error = await page.evaluate(
    async (dataUrl) =>
      (
        await window.__bloomModelEvalRun!({
          toolId: "custom",
          params: { prompt: "brighter" },
          targetImage: { dataUrl },
          modelId: "subscription/chatgpt",
        })
      ).error,
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  );
  expect(error).toBeNull();
  expect(calls("codex-calls.jsonl")).toHaveLength(1);
  expect(calls("codex-calls.jsonl")[0]).toContain("input-1.png");
});

test("the welcome explains OpenRouter with or without plans, and plans only where there are any", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await startWith(page, []);
  // The server remembers a plan that the test before had ready, until somebody looks again.
  await openSettings(page);
  await expectState(page, "google", "not-installed");
  await expectState(page, "chatgpt", "not-installed");
  await page.addInitScript((envKeyFlag) => {
    localStorage.clear();
    sessionStorage.clear();
    sessionStorage.setItem(envKeyFlag, "1");
  }, ENV_KEY_SKIP_FLAG);
  for (const [address, offersPlans] of [
    [baseUrl, true],
    ["/", false], // The server of playwright.config.ts, where plans are off.
  ] as const) {
    await page.goto(address);
    const welcome = page.getByRole("dialog");
    await expect(welcome).toContainText("a service that lets you pre-load credits");
    await expect(welcome.getByText(/ChatGPT or Google plan/)).toHaveCount(offersPlans ? 1 : 0);
  }
});

test("a free ChatGPT account is named, but cannot be chosen", async ({ page }) => {
  test.setTimeout(60_000);
  await startWith(page, ["installed-codex", "installed-agy", "signed-in"]);
  put("codex-plan", "free");
  put("agy-quota-left", "0.8");
  await openSettings(page);
  await expectState(page, "chatgpt", "error");
  await expect(page.getByTestId("plan-chatgpt-account")).toContainText("name@example.com, Free");
  await expect(radio(page, "chatgpt")).toBeDisabled();
  await expect(page.getByTestId("plan-google-account")).toContainText("someone@example.com");
  await shot(page, "17-free-account-and-google-account");
});

test("the header shows what is left of the plan in use, and reads it again after an image", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const header = page.getByTestId("plan-in-use");
  const bar = header.getByRole("progressbar", { includeHidden: true });
  const tooltip = header.locator("[data-role='credits-tooltip']");
  await startWith(page, ["installed-codex", "codex-plan", "installed-agy", "signed-in"]);
  put("codex-used-percent", "49");
  // Another account than in the tests before, whose quota the server may still remember.
  put("signed-in", "header@example.com");
  put("agy-quota-left", "0.8");
  await openSettings(page);
  await expectState(page, "chatgpt", "ready");
  // The settings page looks again when it opens, so the figures may still be the last test's.
  await expect(connectionCard(page, "chatgpt")).toContainText("51% left");
  await radio(page, "chatgpt").check();
  await closeSettingsDialog(page);

  // The 5-hour limit has less left than the weekly one, with its 91%.
  await expect(bar).toHaveAttribute("aria-valuenow", "51");
  await header.hover();
  await expect(tooltip).toHaveCSS("opacity", "1");
  await expect(tooltip).toContainText("7-day limit: 91% left");
  await expect(tooltip).toContainText("name@example.com, Plus");
  await shot(page, "18-header-chatgpt");

  const go = await describeImage(page);
  put("codex-used-percent", "100");
  await go.click();
  await expect(resultImage(page)).toBeVisible({ timeout: 20_000 });
  await expect(header).toContainText("Used up until", { timeout: 15_000 });
  await shot(page, "19-header-used-up");

  await openSettings(page);
  await expect(connectionCard(page, "google")).toContainText("80% left");
  await radio(page, "google").check();
  await closeSettingsDialog(page);
  await expect(header).toContainText("Antigravity quota: 80% left");
  await header.hover();
  await shot(page, "20-header-google");
});

test("the header has no bar for a plan that reports no limits", async ({ page }) => {
  test.setTimeout(60_000);
  await startWith(page, ["installed-agy"]);
  put("signed-in", "no-limits@example.com");
  await openSettings(page);
  await expect(page.getByTestId("plan-google-account")).toContainText("no-limits@example.com");
  await closeSettingsDialog(page);
  await expect(page.getByTestId("plan-in-use")).toHaveText("Using your Google plan");
  await expect(page.getByTestId("plan-in-use").getByRole("progressbar")).toHaveCount(0);
});

test("another site cannot use the plans", async ({ page, request }) => {
  await startWith(page, []);
  const headers = { "X-Bloom-Subscriptions": "1", Origin: "http://localhost:1" };
  const answer = await request.post(`${baseUrl}/__subscriptions/install`, {
    headers,
    data: { providerId: "google" },
  });
  expect(answer.status()).toBe(403);
  expect(existsSync(path.join(computer, "installed-agy"))).toBe(false);
});
