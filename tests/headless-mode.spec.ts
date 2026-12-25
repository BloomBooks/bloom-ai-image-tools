import { test, expect, type Page } from "@playwright/test";
import * as fs from "fs";
import type { HeadlessRequest, HeadlessRunReply } from "../lib/headlessRuns";
import type { HeadlessStatus } from "../components/HeadlessHost";

/**
 * `?mode=bloom-headless`, driven as Bloom drives it: through window.bloomAiImageToolsHeadless, with
 * the book's files behind HTTP. The pictures come from the free Local Dummy model.
 */

const kHost = "/fake-bloom";
const kSamplePng = fs.readFileSync("sample.png");

/** Stands in for Bloom's server. Returns the files that the editor saved, by name. */
const serveFakeBloom = async (page: Page) => {
  const saved = new Map<string, Buffer>();
  await page.route(`**${kHost}/picture-*.png`, (route) =>
    route.fulfill({ contentType: "image/png", body: kSamplePng }),
  );
  await page.route(`**${kHost}/api/file?*`, async (route) => {
    const name = new URL(route.request().url()).searchParams.get("name")!;
    switch (route.request().method()) {
      case "POST":
        saved.set(name, route.request().postDataBuffer()!);
        return route.fulfill({ status: 200 });
      case "GET":
        return route.fulfill({ status: 404 });
      default:
        return route.fulfill({ status: 200 });
    }
  });
  return saved;
};

const makeRequest = (overrides: Partial<HeadlessRequest>): HeadlessRequest => ({
  action: "run",
  toolId: "change_style",
  params: { styleId: "print-black-and-white" },
  modelId: "debug/local-dummy-extract-cast",
  imageIds: ["p1:0", "p2:0"],
  init: {
    book: { id: "b", title: "A Book" },
    bookImages: ["p1:0", "p2:0"].map((id, index) => ({
      id,
      src: `${kHost}/picture-${index}.png`,
      pageLabel: `Page ${index + 1}`,
      credits: { creator: "Ann" },
      suggestedTarget: { width: 400, height: 300 },
    })),
    references: [],
    httpBase: `${kHost}/api`,
    sessionToken: "t",
    showDeveloperTools: true,
  },
  ...overrides,
});

const getStatus = async (page: Page): Promise<HeadlessStatus> =>
  JSON.parse(await page.evaluate(() => window.bloomAiImageToolsHeadless!.statusJson()));

/** Give the page a request and wait for its last status. */
const ask = async (page: Page, request: HeadlessRequest): Promise<HeadlessStatus> => {
  await page.evaluate((r) => window.bloomAiImageToolsHeadless!.start(r), request);
  await expect(async () => {
    expect((await getStatus(page)).state).not.toBe("running");
  }).toPass();
  return getStatus(page);
};

test.describe("without a window", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/?mode=bloom-headless");
    await page.waitForFunction(() => !!window.bloomAiImageToolsHeadless);
  });

  test("shows nothing, makes the pictures, and saves them in the book's history", async ({
    page,
  }) => {
    const saved = await serveFakeBloom(page);
    await expect(page.locator("#root")).toBeEmpty();

    const status = await ask(page, makeRequest({}));
    expect(status).toMatchObject({ state: "done" });
    const reply = (status as { reply: HeadlessRunReply }).reply;
    expect(reply.failures).toEqual([]);
    expect(reply.results.map((result) => result.imageId)).toEqual(["p1:0", "p2:0"]);
    for (const { resultId, imageId, size } of reply.results) {
      expect(size.width).toBeGreaterThan(0);
      const bytes = saved.get(`history/${resultId}.png`)!;
      expect(bytes.subarray(1, 4).toString()).toBe("PNG");
      expect(JSON.parse(saved.get(`history/${resultId}.json`)!.toString())).toMatchObject({
        incomingSlotId: imageId,
        credits: { creator: "Ann" },
      });
    }
  });

  test("says why it refuses, and can then take another request", async ({ page }) => {
    await serveFakeBloom(page);
    expect(await ask(page, makeRequest({ params: {} }))).toMatchObject({
      state: "failed",
      error: expect.stringContaining("styleId"),
    });
    expect(await ask(page, makeRequest({ modelId: undefined, maxCostUsd: 1 }))).toMatchObject({
      state: "failed",
      reason: "not-connected",
    });
    expect(await ask(page, makeRequest({ action: "tools" }))).toMatchObject({ state: "done" });
  });
});
