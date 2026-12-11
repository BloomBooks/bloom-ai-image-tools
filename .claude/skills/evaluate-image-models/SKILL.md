---
name: evaluate-image-models
description: Evaluate image models for this app's tools and recommend one per tool (each tool in the app picks its own model), running each case through the app's own code. Use when a new image model appears on OpenRouter, when asked which model a tool should use, or to re-check the current models.
---

# Evaluate image models

The suite lives in `tests/model-evals/`:

- `cases.json`: one case per kind of request. The case's `tool` decides where it is listed and
  reported: under that tool, under the tool's section of the app's tool list (Enhance, Localize,
  Text, Games, More), both in the app's order, with the app's titles. A case's id starts with its
  tool's title in lower case with hyphens (`custom-edit-`, `create-an-image-`,
  `improve-quality-`), and the rest of the id names what the case tests without restating the
  tool; the manager shows that rest as the case's name and warns about an id that does not start
  so. Run folders are named by case id, so renaming a case orphans its results unless the run
  folders are renamed too. A case with `"disabled": true` is kept but not run. Fixture sources
  are in `fixtures/ATTRIBUTION.md`.
- The **manager** (`manager/`): a page served by `vp dev` at http://localhost:3000/model-evals.
  The developer edits cases there (images, references, prompts, parameters, checks), starts runs,
  and rates results. Point the developer at it for any change to the cases.
- `model-evals.spec.ts`: runs the cases through `window.__bloomModelEvalRun`
  (`lib/modelEvalRun.ts`), which runs the same code as the Go button. Its header lists the
  environment variables and the output layout.
- `score_model_evals.py`: checks each result and writes its own findings to `scores.json`; it
  applies the developer's ratings only to `report.md` and `report.html`, which give a
  recommendation per tool (for Improve Quality, per prompt it sends: each How Much to Do
  option's, and the line-drawing prompt), in the order of the
  app's tool list (it reads the titles and sections from `components/tools/tools-registry.ts`). Its docstring states
  every check, the order judgments take precedence in, and the recommendation rule; read it
  before explaining a result.

Every run spends real money from the key in `BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS`, about
$0.03-0.25 per case per model per run. Check the balance first:
`curl -s https://openrouter.ai/api/v1/key -H "Authorization: Bearer $BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS"`.
OpenRouter reserves a request's largest possible cost while it runs and refuses others with a
402 "in-flight budget" beyond the balance, so below about $20 of credit run one case at a time
(`MODEL_EVAL_CONCURRENCY=1`).

## 1. Find the candidates

List the image models OpenRouter serves and compare them with `data/models-registry.json5`:

```bash
curl -s https://openrouter.ai/api/v1/images/models
```

Each entry gives the id, release date (`created`), sizes, aspect ratios and the most input
images. `https://openrouter.ai/api/v1/models` gives the per-token prices. Tell the developer which
models you will test and roughly what the run will cost.

## 2. Put each candidate in the registry

The app runs only a model that `data/models-registry.json5` lists. Add an entry per candidate,
following the comments on the existing entries, and measure rather than trust the listing: send
one generation per size the listing offers, and one per reasoning effort for a model that takes
`reasoning`, and record in the entry's comments, dated, what each returned and cost. Worth
recording: the size ceiling the key really accepts, whether thinking can be turned off, what
"auto" quality does, the image format returned. Set `default: false`.

Done when `vp test` passes and the model appears in a tool's model picker in `vp dev`.

## 3. Run the cases

From the manager's Run tab, or:

```bash
E2E_PORT=3100 MODEL_EVALS=1 MODEL_EVAL_MODELS=<id>,<id> MODEL_EVAL_REPEAT=2 \
MODEL_EVAL_CONCURRENCY=1 MODEL_EVAL_OUT="$TEMP/model-evals/<stamp>" \
vp run e2e model-evals --output "$TEMP/e2e-runs/model-evals-<stamp>" \
  > "$TEMP/e2e-runs/model-evals-<stamp>.log" 2>&1
```

Run every enabled case on every candidate and on the models the app offers now, twice each.

The exception is Nano Banana 3 on Improve Quality: leave it out of the Improve Quality cases
(run them in a separate run with `MODEL_EVAL_CASES`). Improve Quality offers only GPT Image 2.5
Sunburst, and on 2026-12-10 Nano Banana 3 failed the line-drawing cleanups under every prompt
tried. Today's prompt and reasoning "high" both gave back a near copy of the scan. A prompt
asking for a new drawing traced from the scan made it guess at unclear parts: all 3 runs drew
the teapot in `improve-quality-cooking-teapot-not-child` as a woven basket. A new model still
runs on Improve Quality like any other candidate.

Done when every case on every model has a `run.json` in the output folder. Rerun alone, with
`MODEL_EVAL_CASES`, any that failed for a reason outside the model (a 402, a timeout).

## 4. Score and judge

```bash
py tests/model-evals/score_model_evals.py "$TEMP/model-evals/<stamp>"
```

The first scoring leaves the judge's score empty and lists each run that needs one in
`judge-requests.json`: the rubric prompt and the image paths. Judge them on the developer's Claude
subscription: start Opus subagents (`model: "opus"`), each with a share of the requests, telling
each to Read every image path, score 0-10 against the prompt exactly as written, and return
`{"<run folder>": {"score": n, "problems": "...", "by": "opus subagent"}}`. Merge their replies
into `judgments.json` in the output folder, adding to each judgment the `prompt` of the request it
answered (copy it from `judge-requests.json`), and score again. The scorer uses a judgment only
while the run's judging prompt is still that `prompt`; a run whose prompt has changed is asked again. Done when the scorer reports no run
waiting for a judge.

Then open `report.html` and look at every failed run and every run scored below 8. For Improve
Quality, compare each result with its input (and its clean original, where the case has one) at
full size, especially faces, hands and lettering: one invented face in a book is a failure.

## 5. The developer rates

Ask the developer to open the manager's Cases tab and choose the output folder in its Runs menu;
each case's Results pane is where they rate. Their ratings
and pass/fail verdicts go to `ratings.json` there and take precedence over the judges. When they
have rated, score again.

## 6. Report and recommend

Publish the report for the developer as a page, with for each tool: the recommended model,
why, its cost per run, and the failed runs with their pictures. State costs first: the app's
audience is more sensitive to cost than to time.

Recommend changes to the registry and the tools: a new default, a model to remove, a tool whose
`modelIds` or `recommendedModelIds` should change. Make them only after the developer agrees. A
candidate that wins nothing comes out of the registry again.

## Adding a case

Add a case when a real request goes wrong, with the user's own image and wording where it can be
shared, through the manager or by editing `cases.json`. Give it at least one check that needs no
judge where one fits: `textEdits` for text, `groundTruth` for a restoration with a known
original, `expectedLongEdge` for a size, `expectedPieces` for a split, `maxColoredPixelShare`
for a black-and-white result, `minFrames` for an animated GIF. Credit any outside image
in `fixtures/ATTRIBUTION.md`.
