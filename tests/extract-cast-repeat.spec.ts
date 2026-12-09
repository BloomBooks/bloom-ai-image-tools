import { test, expect } from "@playwright/test";

// Extract Cast of Characters splits a sheet in the browser: rembg-webgpu removes
// the background, then lib/imageSegmentation.ts cuts out the pieces. rembg keeps
// its model loaded between calls in one page, so this checks that a second and
// third split of the same sheet in one page give the same pieces as the first.
//
// The sheet is drawn here, the same each time, rather than made by the Local
// Dummy model: that model paints its label in a random color on every call, so
// two of its sheets are never the same pixels and may split differently.
test("Extract Cast splits the same sheet into the same pieces three times in one page", async ({
  page,
}) => {
  // The first split downloads rembg's model (about 44 MB) unless the browser
  // has it cached.
  test.setTimeout(180_000);
  await page.goto("/");

  const runs = await page.evaluate(async () => {
    // The dev server serves the module at this path; the type comes from the
    // same file as seen from this spec.
    const modulePath = "/lib/toolDerivedResults.ts";
    const { extractDerivedImageItems } = (await import(
      /* @vite-ignore */ modulePath
    )) as typeof import("../lib/toolDerivedResults");

    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 768;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas context unavailable.");
    }
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    // Each character is one connected shape, with no white inside it for the
    // splitter to cut along.
    const drawCharacter = (centerX: number, shirt: string, trousers: string) => {
      context.fillStyle = "#8d5a3b";
      context.beginPath();
      context.arc(centerX, 200, 70, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = shirt;
      context.fillRect(centerX - 90, 260, 180, 240);
      context.fillStyle = trousers;
      context.fillRect(centerX - 80, 500, 160, 200);
    };
    drawCharacter(280, "#e6b80f", "#7e5637");
    drawCharacter(744, "#8e5bc7", "#63baa8");
    const sheet = canvas.toDataURL("image/png");

    const digest = async (text: string) => {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
      );
    };

    const pieceDigests: string[][] = [];
    for (let run = 0; run < 3; run++) {
      const result = await extractDerivedImageItems(sheet, { preferSeparatedSubjects: true });
      pieceDigests.push(await Promise.all(result.imageDataItems.map(digest)));
    }
    return pieceDigests;
  });

  expect(runs[0]).toHaveLength(2);
  expect(runs[1]).toEqual(runs[0]);
  expect(runs[2]).toEqual(runs[0]);
});
