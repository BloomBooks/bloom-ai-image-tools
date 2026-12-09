import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The images API path measures the returned picture for its log, which needs
// a browser; the size does not matter to these tests.
vi.mock("../../lib/imageUtils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/imageUtils")>()),
  getImageDimensions: () => Promise.resolve({ width: 928, height: 928 }),
}));

const { editImage } = await import("../openRouterService");

const SUNBURST_2_6 = "openai/gpt-image-2.6-sunburst";
const SOURCE = "data:image/png;base64,iVBORw0KGgo=";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        model: SUNBURST_2_6,
        usage: { cost: 0.09 },
        data: [{ b64_json: "R0lGODlh", media_type: "image/gif" }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { location: { origin: "http://localhost:3000", hostname: "localhost" } });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

describe("editImage on the images API", () => {
  it("asks for a GIF when told to, and returns it as a GIF", async () => {
    const result = await editImage([SOURCE], "animate", "key", SUNBURST_2_6, {
      outputFormat: "gif",
      imageConfig: { aspectRatio: "auto" },
    });
    expect(sentBody()).toMatchObject({ output_format: "gif", aspect_ratio: "auto" });
    expect(sentBody()).not.toHaveProperty("size");
    expect(result.imageData).toBe("data:image/gif;base64,R0lGODlh");
  });

  it("sends no output format otherwise", async () => {
    await editImage([SOURCE], "edit", "key", SUNBURST_2_6, {});
    expect(sentBody()).not.toHaveProperty("output_format");
  });
});

describe("editImage on the chat path", () => {
  const NANO_BANANA_3 = "google/gemini-nano-banana-3";
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          model: NANO_BANANA_3,
          usage: { cost: 0.04 },
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: "",
                images: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  });

  it("sends no aspect ratio when the shape is left to the model", async () => {
    await editImage([SOURCE], "edit", "key", NANO_BANANA_3, {
      imageConfig: { aspectRatio: "auto" },
    });
    expect(sentBody().image_config).not.toHaveProperty("aspect_ratio");
  });

  it("sends a named aspect ratio as it is", async () => {
    await editImage([SOURCE], "edit", "key", NANO_BANANA_3, {
      imageConfig: { aspectRatio: "16:9" },
    });
    expect(sentBody().image_config.aspect_ratio).toBe("16:9");
  });
});
