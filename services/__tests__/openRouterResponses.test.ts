import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editImage, generateText, type OpenRouterResponseRecord } from "../openRouterService";

// A model the catalog does not list goes to chat/completions with no fallback.
const MODEL = "test/uncatalogued-image-model";
const CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const imageReply = (cost: number) => ({
  model: MODEL,
  usage: { cost, prompt_tokens: 10 },
  choices: [
    {
      finish_reason: "stop",
      message: {
        content: "",
        images: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }],
      },
    },
  ],
});

const emptyReply = {
  model: MODEL,
  usage: { cost: 0.001 },
  choices: [{ finish_reason: "stop", message: { content: "" } }],
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { location: { origin: "http://localhost:3000", hostname: "localhost" } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("beforeRequest", () => {
  // One model for each of the two endpoints that editImage uses.
  for (const model of [MODEL, "openai/gpt-image-2.5-sunburst"]) {
    it(`is asked before each request for ${model}, and can stop the next one`, async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(jsonResponse({ ...emptyReply, data: [] })),
      );
      let asked = 0;
      const beforeRequest = () => {
        asked += 1;
        if (asked === 2) throw new Error("No money left.");
      };

      await expect(editImage([], "draw", "key", model, { beforeRequest })).rejects.toThrow(
        "No money left.",
      );

      expect(asked).toBe(2);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  }
});

describe("onResponse", () => {
  it("tells editImage's caller about every response, a retried empty one included", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(emptyReply));
    fetchMock.mockResolvedValueOnce(jsonResponse(imageReply(0.04)));
    const records: OpenRouterResponseRecord[] = [];

    const result = await editImage([], "draw", "key", MODEL, {
      onResponse: (record) => records.push(record),
    });

    expect(result.images).toHaveLength(1);
    expect(records).toEqual([
      {
        url: CHAT_URL,
        model: MODEL,
        status: 200,
        usage: { cost: 0.001 },
        imageCount: 0,
        request: expect.anything(),
      },
      {
        url: CHAT_URL,
        model: MODEL,
        status: 200,
        usage: { cost: 0.04, prompt_tokens: 10 },
        imageCount: 1,
        request: expect.anything(),
      },
    ]);
  });

  it("reports a failed response before the call throws", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { message: "bad request" } }, 400));
    const records: OpenRouterResponseRecord[] = [];

    await expect(
      editImage([], "draw", "key", MODEL, { onResponse: (record) => records.push(record) }),
    ).rejects.toThrow();
    expect(records).toEqual([
      {
        url: CHAT_URL,
        model: MODEL,
        status: 400,
        usage: null,
        imageCount: 0,
        request: expect.anything(),
      },
    ]);
  });

  it("tells generateText's caller about its response", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        model: MODEL,
        usage: { cost: 0.002 },
        choices: [{ message: { content: "hi" } }],
      }),
    );
    const records: OpenRouterResponseRecord[] = [];

    await generateText([], "say hi", "key", {
      modelId: MODEL,
      onResponse: (record) => records.push(record),
    });
    expect(records).toEqual([
      {
        url: CHAT_URL,
        model: MODEL,
        status: 200,
        usage: { cost: 0.002 },
        imageCount: 0,
        request: expect.anything(),
      },
    ]);
  });

  it("returns the image even when the observer throws", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(imageReply(0.04)));
    const result = await editImage([], "draw", "key", MODEL, {
      onResponse: () => {
        throw new Error("observer failed");
      },
    });
    expect(result.cost).toBe(0.04);
  });
});
