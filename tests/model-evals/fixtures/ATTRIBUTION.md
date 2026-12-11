# Where the fixtures come from

- `app/scan-stippled-drawing.png`: a page illustration from "La création" (Tamajaq, Niger), as
  scanned in July 2026 and extracted by a BloomBridge conversion
  (`D:\BloomBridge\test-outputs\scanfix2`). Check its license before this folder is published.
- `app/scan-line-art.png`: the drawing from BloomBridge's test input
  `scanned-page-art-above-text.png`, cropped to the art. Check its license before this folder is
  published.
- `app/book-lowres-*.jpg`: two 411x220 illustrations from "31. Jesus Walks on Water" on Bloom
  Library (unfoldingWord, Open Bible Stories). These are the pictures a tester improved on
  BL-16898. Illustrations by Jim Padgett, © Sweet Publishing, CC BY-SA 3.0.
- `app/book-truth-*.jpg`: the same two illustrations, cropped to the same region, from the
  1500x1085 copies in "125 Jesus Walks on Water" on Bloom Library (Wycliffe Bible Translators).
  Illustrations by Jim Padgett, © Sweet Publishing, CC BY-SA 3.0. Wycliffe darkened the skin
  tones in its copies, so skin tone and overall color differ from the low-resolution pair.
- `emotional-reactivity-infographic.png`: an infographic of McDonald, Song & Li (2026),
  _Neuropsychology_, used in a real Custom Edit request.
- `refs/*.jpg`: this repo's art-style samples (`assets/art-styles/`), enlarged to 1024px.
- `app/village-page-*.jpg`, `app/localized-cast-sheet.jpg`, `app/clean-banner.jpg`: generated
  with Nano Banana 3 on 2026-12-09 for these evals. `app/degraded-banner.jpg` is made from the
  clean banner by `make_degraded_fixtures.py`.
- `scans/*`, `books/*`: originals from John Hatton's Notion "Experiments database" (public), where
  each was tried on ChatGPT and Gemini in 2025:
  - `scans/waste-jerrycan.png` (`dealing_with_waste_6.png`) and `scans/cooking-teapot.png`: line
    drawings from a health booklet on handling waste. Check their license before this folder is
    published.
  - `scans/art-of-reading-cooking-pot.png`: an SIL Art of Reading drawing, cropped from the left
    half of a side-by-side comparison.
  - `scans/aesop-wolf-and-kid-halftone.jpg`: "The Wolf and the Kid" by Milo Winter, from "The
    Aesop for Children" (1919), public domain; scanned from a halftone print.
  - `books/moon-and-the-cap.png`: a page from "The Moon and the Cap", apparently Pratham Books
    (StoryWeaver). Check its license before this folder is published.
  - `books/my-father/*.jpg`: pages from the Bloom book "My Father" (Papua New Guinea). Check its
    license before this folder is published.
- `books/beautiful-day/page-*.jpg`: pages 7, 8, 12, 14 and 15 of "A Beautiful Day" on Bloom Library
  (https://bloomlibrary.org/book/ETU9lFxoBr), from Book Dash: illustrated by Lindy Pelzl, written
  by Elana Bregin, designed by Raeesah Vawda. © 2015 Book Dash, CC BY 4.0.
  `books/beautiful-day/cast-sheet.jpg` was made from pages 7, 8 and 12 by Extract Cast of
  Characters on Nano Banana 3 on 2026-12-09, and `localized-cast-sheet.jpg` from it by Change
  Ethnicity on Nano Banana 3, with every person except the boy in the hat made South Asian.
- `books/diet/*.png`: five pictures from "Diet and Related Diseases" (Amharic) on Bloom Library
  (https://bloomlibrary.org/book/UNxQHnWFHM), © 2022 WA (UK), CC BY 4.0, which credits "Where There
  is no Doctor" and the National Institute of Public Health of Abidjan for its information. Their
  transparent backgrounds were made white.
- `text/handwashing.jpg`: generated with Nano Banana 3 on 2026-12-09 for these evals. The
  `text/poster-*.jpg` posters are made from it by `make_text_fixtures.mjs`.
- `text/cover-en.jpg`: made by `make_text_fixtures.mjs` from `refs/storybook-warm-1024.jpg`, with
  a title in Bauhaus 93 and a made-up credit line.
- `cast/*.jpg`: generated with Nano Banana 3 on 2026-12-09 for these evals. The black, white and
  orange tabby cats, the elephant and the mouse were each drawn from a text prompt alone;
  `cast/cats-on-rug.jpg` was drawn from the black and white cats.
- `books/machu-picchu/*.jpg`: four photos from "Мачу-Пикчу" (Kyrgyz) on Bloom Library
  (https://bloomlibrary.org/book/5qmMq8mSeX), © 2021, licensed CC BY 4.0. Each `-truth.jpg` is
  the photo at 1600 pixels; the file without `-truth` is the same photo shrunk to 400 pixels and
  saved as a low-quality JPEG.
