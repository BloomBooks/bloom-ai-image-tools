import { expect, type Page, test } from "@playwright/test";
import type { IBloomHostInitPayload } from "../services/host/BloomHostBridge";

// The editor as Bloom loads it, with this file playing Bloom: it answers the HTTP calls and sends
// the init message. What Bloom says there about plans decides whether the editor offers any.

const HTTP_BASE = "http://localhost:8089/bloom/api/aiImageEditor";
const PLANS = `${HTTP_BASE}/plans`;

interface Call {
  route: string;
  session: string | undefined;
}

/** Opens the settings with this in Bloom's init message, and gives the calls about plans. */
const openInBloom = async (page: Page, more: Partial<IBloomHostInitPayload>) => {
  const calls: Call[] = [];
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
  await page.route("http://localhost:8089/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 200, headers });
    if (!request.url().startsWith(`${PLANS}/`)) {
      return route.fulfill({ status: request.method() === "GET" ? 404 : 200, headers, json: {} });
    }
    calls.push({
      route: request.url().slice(PLANS.length + 1),
      session: request.headers()["x-bloom-session"],
    });
    return route.fulfill({
      headers,
      json: {
        statuses: [
          { providerId: "chatgpt", state: "not-installed", canInstall: false },
          { providerId: "google", state: "signed-out", canInstall: true },
        ],
      },
    });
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
    (init) => window.postMessage({ channel: "bloom-ai-image-tools", type: "init", payload: init }),
    payload,
  );
  // Nothing is connected yet, so the editor offers to do that.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Connect to AI Image Generators" })
    .click();
  return calls;
};

test("offers the plans that Bloom has, and proves its session on each call", async ({ page }) => {
  const calls = await openInBloom(page, { subscriptionsUrl: PLANS });
  await expect(page.getByTestId("plan-card-google")).toHaveAttribute("data-state", "signed-out");
  await expect(page.getByTestId("plan-card-chatgpt")).toHaveAttribute(
    "data-state",
    "not-installed",
  );
  expect(calls.length).toBeGreaterThan(0);
  expect(new Set(calls.map(({ session }) => session))).toEqual(new Set(["the-session"]));
});

test("offers only OpenRouter in a Bloom that says nothing about plans", async ({ page }) => {
  const calls = await openInBloom(page, {});
  await expect(page.getByRole("dialog").getByText("OpenRouter").first()).toBeVisible();
  await expect(page.getByTestId("plan-card-google")).toHaveCount(0);
  await expect(page.getByTestId("plan-card-chatgpt")).toHaveCount(0);
  expect(calls).toEqual([]);
});
