import { expect, type Page, test } from "@playwright/test";
import type { SubscriptionImageJob } from "../lib/httpSubscriptionHost";
import type { SubscriptionImageRequest, SubscriptionState } from "../lib/subscriptionHost";
import type { IBloomHostInitPayload } from "../services/host/BloomHostBridge";
import { solidPng } from "./plan-stand-ins/images.mjs";
import { closeSettingsDialog } from "./playwright_helpers";

// The editor as Bloom loads it, with this file playing Bloom: it answers the HTTP calls and sends
// the init message. What Bloom says there about plans decides whether the editor offers any.

const HTTP_BASE = "http://localhost:8089/bloom/api/aiImageEditor";
const PLANS = `${HTTP_BASE}/plans`;
const RED_IMAGE = `data:image/png;base64,${solidPng(300, 200, [200, 30, 30]).toString("base64")}`;

interface Call {
  method: string;
  url: string;
  session: string | undefined;
  body: Record<string, unknown>;
}

/** Bloom's side of the calls about plans. The test says how things stand. */
class FakeBloom {
  readonly calls: Call[] = [];
  google: SubscriptionState = "not-installed";
  job: SubscriptionImageJob = { state: "running" };
  private jobCount = 0;

  private answer(route: string): object | null {
    switch (route) {
      case "status":
        return {
          statuses: [
            { providerId: "chatgpt", state: "not-installed", canInstall: false },
            { providerId: "google", state: this.google, canInstall: true },
          ],
        };
      case "install":
        this.google = "installing";
        return {};
      case "sign-in":
        this.google = "signing-in";
        return {};
      case "cancel-setup":
        this.google = "not-installed";
        return {};
      case "images":
        return { jobId: `job-${++this.jobCount}` };
      case "images/status":
        return this.job;
      case "images/cancel":
        return {};
      default:
        return null;
    }
  }

  callsTo = (route: string) => this.calls.filter(({ url }) => url === `${PLANS}/${route}`);

  /** Opens the editor with this in Bloom's init message. */
  async open(page: Page, more: Partial<IBloomHostInitPayload>) {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    await page.route("http://localhost:8089/**", async (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS") return route.fulfill({ status: 200, headers });
      if (!request.url().startsWith(PLANS)) {
        return route.fulfill({ status: request.method() === "GET" ? 404 : 200, headers, json: {} });
      }
      this.calls.push({
        method: request.method(),
        url: request.url(),
        session: request.headers()["x-bloom-session"],
        body: request.postDataJSON() as Record<string, unknown>,
      });
      const answer = this.answer(request.url().slice(PLANS.length + 1));
      return answer
        ? route.fulfill({ headers, json: answer })
        : route.fulfill({ status: 404, headers, json: {} });
    });
    await page.goto("/?mode=bloom-iframe");
    await expect(page.getByTestId("bloom-host-status")).toBeVisible();
    const payload: IBloomHostInitPayload = {
      book: { id: "book", title: "A Book" },
      bookImages: [],
      references: [],
      httpBase: HTTP_BASE,
      sessionToken: "the-session",
      ...more,
    };
    await page.evaluate(
      (init) =>
        window.postMessage({ channel: "bloom-ai-image-tools", type: "init", payload: init }),
      payload,
    );
    // Nothing is connected yet, so the editor offers to do that.
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Connect to AI Image Generators" })
      .click();
  }
}

test("sets up a plan that Bloom has, and makes and cancels images with it", async ({ page }) => {
  test.setTimeout(60_000);
  const bloom = new FakeBloom();
  await bloom.open(page, { subscriptionsUrl: PLANS });
  const card = page.getByTestId("plan-card-google");
  const expectState = (state: SubscriptionState) =>
    expect(card).toHaveAttribute("data-state", state, { timeout: 10_000 });
  await expect(page.getByTestId("plan-card-chatgpt")).toHaveAttribute(
    "data-state",
    "not-installed",
  );

  await expectState("not-installed");
  await page.getByTestId("plan-google-install").click();
  await expectState("installing");
  await card.getByRole("button", { name: "Cancel" }).click();
  await expectState("not-installed");
  await page.getByTestId("plan-google-install").click();
  await expectState("installing");
  bloom.google = "signed-out";
  await expectState("signed-out");
  await page.getByTestId("plan-google-sign-in").click();
  await expectState("signing-in");
  bloom.google = "ready";
  await expectState("ready");
  for (const route of ["install", "sign-in", "cancel-setup"]) {
    expect(bloom.callsTo(route).map(({ body }) => body)).toEqual(
      Array(route === "install" ? 2 : 1).fill({ providerId: "google" }),
    );
  }
  await closeSettingsDialog(page);

  // An image, about which the editor asks until it is there.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByText("Create an Image", { exact: true }).click();
  const tool = page.locator('[data-tool-id="generate_image"]');
  await tool.locator("textarea").first().fill("a red hen");
  await tool.getByRole("button", { name: "Go", exact: true }).click();
  await expect.poll(() => bloom.callsTo("images/status").length).toBeGreaterThan(1);
  const result = page.getByTestId("result-panel").locator("img").first();
  await expect(result).toHaveCount(0);
  bloom.job = { state: "done", image: RED_IMAGE };
  await expect(result).toBeVisible({ timeout: 10_000 });
  const request = bloom.callsTo("images")[0].body as unknown as SubscriptionImageRequest;
  expect(request).toMatchObject({ providerId: "google", images: [] });
  expect(request.prompt).toContain("a red hen");
  expect(bloom.callsTo("images/cancel")).toHaveLength(0);

  // One that the person cancels.
  bloom.job = { state: "running" };
  await tool.getByRole("button", { name: "Go", exact: true }).click();
  await expect.poll(() => bloom.callsTo("images").length).toBe(2);
  await page.getByRole("button", { name: /Click to Cancel/i }).click();
  await expect.poll(() => bloom.callsTo("images/cancel").length).toBe(1);

  expect(bloom.callsTo("images/cancel")[0].body).toEqual({ jobId: "job-2" });
  expect(new Set(bloom.callsTo("images/status").map(({ body }) => body.jobId))).toEqual(
    new Set(["job-1", "job-2"]),
  );
  // Every call went to a place that Bloom has, and proved the session.
  const places = ["status", "install", "sign-in", "cancel-setup", "images"]
    .concat("images/status", "images/cancel")
    .map((route) => `${PLANS}/${route}`);
  expect([...new Set(bloom.calls.map(({ url }) => url))].sort()).toEqual(places.sort());
  for (const { method, session, url } of bloom.calls) {
    expect({ method, session }, url).toEqual({ method: "POST", session: "the-session" });
  }
});

test("offers only OpenRouter in a Bloom that says nothing about plans", async ({ page }) => {
  const bloom = new FakeBloom();
  await bloom.open(page, {});
  await expect(page.getByRole("dialog").getByText("OpenRouter").first()).toBeVisible();
  await expect(page.getByTestId("plan-card-google")).toHaveCount(0);
  await expect(page.getByTestId("plan-card-chatgpt")).toHaveCount(0);
  expect(bloom.calls).toEqual([]);
});
