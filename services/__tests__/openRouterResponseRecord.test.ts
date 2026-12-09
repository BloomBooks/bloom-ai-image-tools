import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The images API path measures the returned picture for its log, which needs
// a browser; the size does not matter to these tests.
vi.mock("../../lib/imageUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/imageUtils")>()),
  getImageDimensions: () => Promise.resolve({ width: 928, height: 928 }),
}));

const { editImage, summarizeRequestBody } = await import("../openRouterService");

describe("summarizeRequestBody", () => {
  it("keeps the prompt and settings and replaces each inline image with its type and size", () => {
    const image = `data:image/png;base64,${"A".repeat(4096)}`;
    expect(
      summarizeRequestBody({
        model: "m",
        size: "1024x1024",
        messages: [
          {
            content: [
              { type: "text", text: "Edit the first image." },
              { type: "image_url", image_url: { url: image } },
            ],
          },
        ],
      }),
    ).toEqual({
      model: "m",
      size: "1024x1024",
      messages: [
        {
          content: [
            { type: "text", text: "Edit the first image." },
            { type: "image_url", image_url: { url: "<image/png image, 3 KB>" } },
          ],
        },
      ],
    });
  });
});

describe("the response record", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            usage: { cost: 0.09 },
            data: [{ b64_json: "R0lGODlh", media_type: "image/png" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:3000", hostname: "localhost" },
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("carries the request as sent, without the image data", async () => {
    const records: { request: unknown }[] = [];
    await editImage(
      ["data:image/png;base64,iVBORw0KGgo="],
      "make it red",
      "key",
      "openai/gpt-image-2.6-sunburst",
      { onResponse: (r) => records.push(r) },
    );
    expect(records).toHaveLength(1);
    const sent = JSON.stringify(records[0].request);
    expect(sent).toContain("make it red");
    expect(sent).not.toContain("iVBORw0KGgo");
  });
});
