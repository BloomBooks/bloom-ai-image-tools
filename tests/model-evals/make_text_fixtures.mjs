// Renders the pictures that the text cases in cases.json edit. The hand-washing
// posters have the same layout in English, Hindi, and two made-up languages
// that no model can have seen (one in Latin script with the letters and tone
// marks of many African orthographies, one in Devanagari). The book cover has
// a curved, outlined title in a display font over a full-bleed illustration,
// so that a model replacing the title has to copy its style and repaint the
// picture behind it. Run after changing a text:
//
//   node tests/model-evals/make_text_fixtures.mjs
//
// Chromium shapes Devanagari and stacks combining tone marks correctly,
// which Pillow on this machine cannot (it has no raqm), so the posters are
// rendered as HTML pages. Fonts: Andika for Latin script and Nirmala UI for
// Devanagari, both installed with Windows or by SIL. The illustration,
// fixtures/text/handwashing.jpg, was made with Nano Banana 3 on 2026-12-09.

import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "fixtures", "text");

// Exported texts are what cases.json quotes; keep the two in step.
export const POSTERS = {
  en: {
    font: "Andika",
    title: "Clean Hands, Healthy Children",
    lines: [
      "1. Wet your hands with clean water.",
      "2. Rub them with soap for a while.",
      "3. Dry them with a clean cloth.",
    ],
  },
  hi: {
    font: "Nirmala UI",
    title: "साफ हाथ, स्वस्थ बच्चे",
    lines: ["1. साफ पानी से हाथ गीले करें।", "2. साबुन लगाकर अच्छी तरह रगड़ें।", "3. साफ कपड़े से हाथ पोंछें।"],
  },
  // Made up: no language has these words. Tone marks sit only on a, e, i, o
  // and u: every reader tried (Gemini 3.8 Flash, Claude Sonnet 5.5, GPT-5.5)
  // misread a tone-marked ɛ or ɔ as é or ó in some tries, so the scorer could
  // not tell a model's mistake from its own.
  "made-up-latin": {
    font: "Andika",
    title: "Kɛŋgo mbàlɛ, ɓɔtɛ sùndí",
    lines: ["1. Ndàŋ ɗúku tɛlɔ mbéŋga.", "2. Sɔlɛ kpàmbu ŋgɔ ɓèti.", "3. Fùlɛ ɗɔŋa tɛlɔ kɛri."],
  },
  "made-up-devanagari": {
    font: "Nirmala UI",
    title: "टुलामो बेसिना, गोपारी नेदु",
    lines: ["1. मिकोटा सुबेरी नालो पिदा।", "2. रोनिपा तेकुसा मेबो लानी।", "3. सिदोरु पामेती कुलो नेरा।"],
  },
};

// The cover's texts; cases.json quotes them.
export const COVER = {
  title: "The Treehouse Adventure",
  titleLines: ["The Treehouse", "Adventure"],
  credit: "Written by Ama Owusu, illustrated by Lee Chen",
};

// The title follows two arcs across the upper part of the picture, filled with
// a gradient, outlined in dark brown and lifted by a shadow.
const coverPage = (imageDataUrl) => `<!doctype html><meta charset="utf-8">
<style>
  body { margin: 0; width: 1024px; height: 1024px; overflow: hidden; }
  img { position: absolute; inset: 0; width: 1024px; height: 1024px; }
  svg { position: absolute; inset: 0; }
  .title { font-family: "Bauhaus 93"; letter-spacing: 2px;
    fill: url(#fill); stroke: #4a2208; stroke-width: 9px; stroke-linejoin: round;
    paint-order: stroke fill; filter: url(#shadow); }
  .credit { position: absolute; left: 0; right: 0; bottom: 34px; text-align: center;
    font-family: "Andika"; font-size: 34px; color: #fff; text-shadow: 0 2px 6px #000a; }
</style>
<img src="${imageDataUrl}">
<svg width="1024" height="1024">
  <defs>
    <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffe45c"/><stop offset="1" stop-color="#ff8a1f"/>
    </linearGradient>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="140%">
      <feDropShadow dx="0" dy="7" stdDeviation="5" flood-color="#000" flood-opacity="0.55"/>
    </filter>
    <path id="arc1" d="M 90 250 Q 512 10 934 250"/>
    <path id="arc2" d="M 110 420 Q 512 170 914 420"/>
  </defs>
  <text class="title" font-size="92"><textPath href="#arc1" startOffset="50%" text-anchor="middle">${COVER.titleLines[0]}</textPath></text>
  <text class="title" font-size="132"><textPath href="#arc2" startOffset="50%" text-anchor="middle">${COVER.titleLines[1]}</textPath></text>
</svg>
<div class="credit">${COVER.credit}</div>`;

const page = (poster, imageDataUrl) => `<!doctype html><meta charset="utf-8">
<style>
  body { margin: 0; width: 1024px; height: 1280px; background: #fdf8ec; font-family: "${poster.font}"; color: #23415a; }
  h1 { margin: 0; padding: 48px 40px 28px; text-align: center; font-size: 64px; line-height: 1.2; color: #b5432a; }
  img { display: block; width: 900px; margin: 0 auto; border-radius: 18px; }
  ol { list-style: none; margin: 36px 70px 0; padding: 0; font-size: 44px; line-height: 1.55; }
</style>
<h1>${poster.title}</h1>
<img src="${imageDataUrl}">
<ol>${poster.lines.map((line) => `<li>${line}</li>`).join("")}</ol>`;

// Rendering runs only when this file is run, not when another script imports POSTERS.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const image = `data:image/jpeg;base64,${readFileSync(path.join(dir, "handwashing.jpg")).toString("base64")}`;
  const browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: 1024, height: 1280 } });
  for (const [name, poster] of Object.entries(POSTERS)) {
    await tab.setContent(page(poster, image));
    await tab.evaluate(() => document.fonts.ready);
    await tab.screenshot({ path: path.join(dir, `poster-${name}.jpg`), type: "jpeg", quality: 90 });
    console.log(`poster-${name}.jpg`);
  }
  const art = readFileSync(path.join(here, "fixtures", "refs", "storybook-warm-1024.jpg"));
  await tab.setViewportSize({ width: 1024, height: 1024 });
  await tab.setContent(coverPage(`data:image/jpeg;base64,${art.toString("base64")}`));
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({ path: path.join(dir, "cover-en.jpg"), type: "jpeg", quality: 90 });
  console.log("cover-en.jpg");
  await browser.close();
}
