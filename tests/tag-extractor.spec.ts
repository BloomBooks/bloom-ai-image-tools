// The tag extractor decides which strings a Crowdin screenshot is linked to.
import { test, expect } from "@playwright/test";
import { extractTags } from "./screenshots/tagExtractor";

const table = {
  "Model.A.Description": "Good with small details.",
  "Model.B.Description": "Good for changing an image.",
  "Option.C.Description": "Makes the picture larger.",
  ContainerTooltip: "Image container on the page is {0} x {1}",
  Close: "Close",
};

test("a menu row's tooltip text is tagged only while its tooltip is open", async ({ page }) => {
  await page.setContent(`
    <ul role="menu">
      <li role="menuitem"><div aria-label="Good with small details.">Model A</div></li>
      <li role="menuitem"><div aria-label="Good for changing an image.">Model B</div></li>
    </ul>
    <ul role="listbox"><li role="option" title="Makes the picture larger.">Option C</li></ul>
    <button aria-label="Close" style="width: 24px; height: 24px"></button>
    <div role="tooltip">Good for changing an image.</div>`);

  const { tags } = await page.evaluate(extractTags, { table, hitTest: true });

  expect(tags.map((tag) => `${tag.id} via ${tag.via}`).sort()).toEqual([
    "Close via label",
    "Model.B.Description via text",
  ]);
});

test("a tooltip is tagged when the host adds a sentence to its string", async ({ page }) => {
  const text =
    "Image container on the page is 1063 x 1417. Upscale the existing 492 x 700 image to 1063 x 1417.";
  await page.setContent(`<p>${text}</p><div role="tooltip" id="tip">${text}</div>`);

  const { tags } = await page.evaluate(extractTags, { table, hitTest: true });

  expect(tags.map((tag) => tag.id)).toEqual(["ContainerTooltip"]);
  const tip = (await page.locator("#tip").boundingBox())!;
  expect(tags[0].y).toBe(Math.round(tip.y));
});
