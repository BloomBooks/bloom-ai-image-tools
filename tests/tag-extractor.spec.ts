// The tag extractor decides which strings a Crowdin screenshot is linked to.
import { test, expect } from "@playwright/test";
import { extractTags } from "./screenshots/tagExtractor";

const table = {
  "Model.A.Description": "Good with small details.",
  "Model.B.Description": "Good for changing an image.",
  "Option.C.Description": "Makes the picture larger.",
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
