"""Score a model-evals run and recommend a model for each tool.

The Playwright spec tests/model-evals/model-evals.spec.ts runs each case in
cases.json through the real app on each model and saves, per run, a folder
<caseId>--<model>--<repeat>/ (or <caseId>--<model>--<option>--<repeat>/ for one
How Much to Do option of an Improve Quality case) holding run.json and the
images the run produced. This script takes the case and model from run.json and
uses the folder's name only as the run's key. It reads the output folder and
writes, into the same folder:

  scores.json   every run's measurements and verdict
  report.md     per-tool tables and the recommendation for each tool, in the
                order of the app's tool list (its sections, then its tools)
  report.html   the same, with the result pictures beside the numbers

Run:
  py tests/model-evals/score_model_evals.py <output folder> [--api-judge]

Requires BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS for reading text (OCR_MODEL,
under $0.01 a run). Cases marked "disabled": true are skipped.

Judging, in order of precedence:
  1. ratings.json, written by the developer in the case manager:
     {"<run folder>": {"rating": 0-10 | null, "verdict": "pass" | "fail" | null,
     "note": "..."}}. A rating replaces the judge's score; a verdict replaces the
     pass/fail the checks gave.
  2. judgments.json: {"<run folder>": {"score": 0-10, "cons": ["..."],
     "pros": ["..."], "by": "<who judged>"}}, one problem or one strength per
     item (older judgments have one "problems" paragraph instead), written by agents that look at the pictures on the
     developer's Claude subscription. Each scoring writes judge-requests.json,
     the runs still waiting for a judge with the prompt and the image paths;
     judge them, then score again.
  3. With --api-judge only: JUDGE_MODEL through OpenRouter, billed to the key.
While any run waits for a judge, no tool gets a recommendation.

WHAT IS MEASURED
Hard checks (a run that fails one fails, whatever the judge says):
  - the app reported no error and produced a picture;
  - `textEdits`: OCR_MODEL reads the source's text and the result's text; every
    `to` must be present, every `from` gone, and no more than `maxWordErrors`
    other words may differ. This catches a model that garbles text elsewhere.
  - `expectText`: each phrase must be readable in the result.
  A result that fails either text check is read up to TEXT_READS times, and
  the read with the fewest failures counts, because the reader sometimes takes
  a special letter for a plain one (ŋ for n, a tone-marked ɛ for é) and
  sometimes misreads a vowel sign in stylized Devanagari lettering.
  - `expectedLongEdge` (Improve Quality): the result's long edge must be at
    least that, and its shape must match the input's within 1%.
  - `expectedPieces`: a tool that splits its result must produce that many.
  - `maxColoredPixelShare`: at most that share of the result's pixels (0-1)
    may be colored, a colored pixel being one whose red, green and blue differ
    by more than COLORED_PIXEL_SPREAD. For a black-and-white result.
  - `minFrames`: an animated GIF result must have at least that many frames.
    The judge sees its frames laid out in order on one sheet (frames.png).
Measured, not judged:
  - `groundTruth` (Improve Quality): SSIM and PSNR of the result against the
    clean original the damaged input was made from, both at the original's
    size, beside the same numbers for a plain Lanczos enlargement of the input.
    A restoration that scores below the plain enlargement has moved or changed
    what was there. The judge sees the clean original, the damaged input and
    the result, and is told that detail the damaged input no longer shows is
    not a fault.
  - `editRegion`: the mean change (0-255) outside that box of the source.
Judged:
  - `judge`: a judge (see above) scores the result 0-10 against the case's
    rubric and names what is wrong. The images it sees are listed in
    judge_images().

scores.json holds only the scorer's own findings (scorer_verdict); ratings.json is
applied for the report only (rated), so a rating can change without a rescore. The judge of an Improve Quality run sent an option's prompt is told that option and what
it promises, and follows the promise where the rubric asks for more change.

RECOMMENDATION RULE (the audience is more sensitive to cost than to time)
For each tool, and for Improve Quality each prompt it sends (each How Much to Do
option's, and the line-drawing prompt), a model is eligible when every one of its runs passed the
hard checks. Among eligible models, the recommendation is the cheapest whose
mean judge score is within JUDGE_MARGIN of the best eligible model's. For
Improve Quality, which must be trustworthy every time, a model is eligible
only if additionally every run scored at least IMPROVE_QUALITY_MIN_JUDGE and
no run's SSIM fell below the plain enlargement's.
"""

import base64
import difflib
import html
import io
import json
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
TOOLS_REGISTRY = HERE.parent.parent / "components" / "tools" / "tools-registry.ts"
# The sections of the app's tool list, in the order components/tools/ImageTool.tsx
# shows them, with their headings. A tool with no group is in "default", shown
# first with no heading.
TOOL_SECTIONS = {"default": "", "enhance": "Enhance", "localize": "Localize", "text": "Text", "games": "Games", "more": "More"}
API = "https://openrouter.ai/api/v1"
OCR_MODEL = "google/gemini-3.8-flash"
JUDGE_MODEL = "anthropic/claude-sonnet-5.5"
JUDGE_MARGIN = 1.0
IMPROVE_QUALITY_MIN_JUDGE = 8
# Improve Quality's How Much to Do param (IMPROVE_QUALITY_OPTION_PARAM in manager/shared/runModel.ts).
OPTION_PARAM = "changeAmount"
# Images sent to the judge and the OCR model are scaled to this long edge, which
# keeps a call cheap and is enough to read the lettering in the fixtures.
VIEW_EDGE = 1568

# How many times a result whose text fails is read before the failure counts
# (see score_run).
TEXT_READS = 3


# ---------------------------------------------------------------- tools


def read_tools(source):
    """The tools defined in the text of tools-registry.ts, in the order of the app's list.

    Each is {"id", "title", "section"}. The formatter keeps the file in one shape
    (see manager/server/toolDefaults.ts): each tool is an object whose "{" and
    "}," sit on lines of their own, indented 4 spaces, with its fields on lines
    indented 6. An id may be a constant that the file defines as a string.
    Within a section, numbered tools (stepNumber) go in step order, the rest in
    file order.
    """
    constants = dict(re.findall(r'^export const (\w+) = "([^"]*)";', source, re.M))
    tools, current = [], None
    for line in source.splitlines():
        if line == "    {":
            current = {}
        elif line == "    }," and current is not None:
            if "id" in current and "title" in current:
                tools.append(current)
            current = None
        elif current is not None and (m := re.match(r"^      (id|title|group|stepNumber): (.+?),?$", line)):
            field, value = m.groups()
            if value.startswith('"') and value.endswith('"'):
                value = json.loads(value)
            elif field == "stepNumber":
                value = int(value)
            elif field == "id":
                value = constants.get(value, value)
            current[field] = value
    sections = list(TOOL_SECTIONS)
    order = sorted(
        range(len(tools)),
        key=lambda i: (
            sections.index(tools[i].get("group")) if tools[i].get("group") in sections else 0,
            tools[i].get("stepNumber", float("inf")),
            i,
        ),
    )
    return [
        {
            "id": tools[i]["id"],
            "title": tools[i]["title"],
            "section": tools[i]["group"] if tools[i].get("group") in sections else "default",
        }
        for i in order
    ]


def app_tools():
    return read_tools(TOOLS_REGISTRY.read_text(encoding="utf-8"))


def tool_heading(tool_id, tools):
    """The tool's section and title as the report heads its table, e.g. "Enhance: Improve Quality"."""
    tool = next((t for t in tools if t["id"] == tool_id), None)
    if tool is None:
        return tool_id
    section = TOOL_SECTIONS[tool["section"]]
    return f"{section}: {tool['title']}" if section else tool["title"]


# ---------------------------------------------------------------- OpenRouter


def post(path, body, key):
    request = urllib.request.Request(
        f"{API}{path}",
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Title": "Bloom model evals"},
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        raw = error.read().decode(errors="replace")
        try:
            return error.code, json.loads(raw)
        except json.JSONDecodeError:
            return error.code, {"error": raw[:400]}


def image_part(path):
    image = Image.open(path).convert("RGB")
    if max(image.size) > VIEW_EDGE:
        ratio = VIEW_EDGE / max(image.size)
        image = image.resize((round(image.width * ratio), round(image.height * ratio)), Image.LANCZOS)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=92)
    return {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()}}


def ask(model, text, images, key):
    body = {
        "model": model,
        "max_tokens": 4000,
        "messages": [{"role": "user", "content": [{"type": "text", "text": text}] + [image_part(p) for p in images]}],
    }
    for _ in range(3):
        status, data = post("/chat/completions", body, key)
        if status == 200:
            content = (data.get("choices") or [{}])[0].get("message", {}).get("content") or ""
            return content, (data.get("usage") or {}).get("cost") or 0.0
    return None, 0.0


def read_text(path, key):
    return ask(
        OCR_MODEL,
        "Transcribe all of the text in this image exactly as written, in reading order. Output only the text.",
        [path],
        key,
    )


# ---------------------------------------------------------------- text


def normalize(text):
    # NFC first, so that an accent stored as its own mark and the same accent
    # built into the letter compare as one spelling.
    text = unicodedata.normalize("NFC", text).lower()
    text = re.sub(r"[‐-―−]", "-", text)
    text = re.sub(r"(\d)\s*-\s*(\d)", r"\1-\2", text)
    return re.sub(r"\s+", " ", text).strip()


def word_span(words, phrase):
    """Where the words of `phrase` start and end in `words`, or None."""
    part = normalize(phrase).split()
    for i in range(len(words) - len(part) + 1):
        if part and words[i : i + len(part)] == part:
            return i, i + len(part)
    return None


def word_differences(expected, got, inside=()):
    """The words of `got` that differ from `expected`, as a count and a list of
    changes, and separately the changes that fall within one of the phrases
    `inside` (each a text that the edit was asked to write), as a list for each
    phrase. A change there is already reported as that text missing, so it is
    not also a word wrong elsewhere."""
    want, have = normalize(expected).split(), normalize(got).split()
    spans = [word_span(want, phrase) for phrase in inside]
    changes, count, within = [], 0, [[] for _ in inside]
    for op, a1, a2, b1, b2 in difflib.SequenceMatcher(None, want, have, autojunk=False).get_opcodes():
        if op == "equal":
            continue
        change = f"'{' '.join(want[a1:a2])}' -> '{' '.join(have[b1:b2])}'"
        # An inserted word (a1 == a2) is inside a span when it lands strictly within it.
        at = next(
            (
                i
                for i, span in enumerate(spans)
                if span and span[0] <= a1 and a2 <= span[1] and (a1 < a2 or span[0] < a1 < span[1])
            ),
            None,
        )
        if at is not None:
            within[at].append(change)
        else:
            count += max(a2 - a1, b2 - b1)
            changes.append(change)
    return count, changes, within


# ---------------------------------------------------------------- pixels


def gray(image):
    return np.asarray(image.convert("L")).astype(float)


def box_mean(a, size=8):
    """Mean over each size x size window, by summed-area table."""
    s = np.pad(a, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    return (s[size:, size:] - s[:-size, size:] - s[size:, :-size] + s[:-size, :-size]) / (size * size)


def ssim(a, b):
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ma, mb = box_mean(a), box_mean(b)
    va, vb = box_mean(a * a) - ma**2, box_mean(b * b) - mb**2
    cov = box_mean(a * b) - ma * mb
    return float((((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma**2 + mb**2 + c1) * (va + vb + c2))).mean())


def psnr(a, b):
    mse = float(((a - b) ** 2).mean())
    return 99.0 if mse == 0 else 10 * np.log10(255**2 / mse)


def fidelity(result_path, truth_path, input_path):
    truth = Image.open(truth_path).convert("RGB")
    result = Image.open(result_path).convert("RGB").resize(truth.size, Image.LANCZOS)
    baseline = Image.open(input_path).convert("RGB").resize(truth.size, Image.LANCZOS)
    t, r, b = gray(truth), gray(result), gray(baseline)
    return {
        "ssim": round(ssim(t, r), 4),
        "psnr": round(psnr(t, r), 2),
        "ssimPlainEnlargement": round(ssim(t, b), 4),
        "psnrPlainEnlargement": round(psnr(t, b), 2),
    }


COLORED_PIXEL_SPREAD = 40


def colored_pixel_share(path):
    """The share of the picture's pixels whose red, green and blue differ by more than COLORED_PIXEL_SPREAD."""
    pixels = np.asarray(Image.open(path).convert("RGB")).astype(int)
    spread = pixels.max(axis=2) - pixels.min(axis=2)
    return round(float((spread > COLORED_PIXEL_SPREAD).mean()), 4)


def gif_frames(path):
    """Every frame of an animated GIF, as RGB pictures, with any transparent background shown as white (the page it would sit on)."""
    image = Image.open(path)
    frames = []
    for index in range(getattr(image, "n_frames", 1)):
        image.seek(index)
        frame = image.convert("RGBA")
        on_white = Image.new("RGBA", frame.size, (255, 255, 255, 255))
        frames.append(Image.alpha_composite(on_white, frame).convert("RGB"))
    return frames


def frame_sheet(frames, out_path, columns=4, edge=320):
    """The frames in order, left to right and top to bottom, on one picture that a judge can see."""
    cells = []
    for frame in frames:
        cell = frame.copy()
        cell.thumbnail((edge, edge), Image.LANCZOS)
        cells.append(cell)
    width = max(c.width for c in cells)
    height = max(c.height for c in cells)
    rows = (len(cells) + columns - 1) // columns
    gap = 8
    sheet = Image.new("RGB", (columns * (width + gap) + gap, rows * (height + gap) + gap), (128, 128, 128))
    for i, cell in enumerate(cells):
        sheet.paste(cell, (gap + (i % columns) * (width + gap), gap + (i // columns) * (height + gap)))
    sheet.save(out_path)
    return out_path


def outside_change(source_path, result_path, region):
    source = Image.open(source_path).convert("RGB")
    result = Image.open(result_path).convert("RGB").resize(source.size, Image.LANCZOS)
    diff = np.abs(np.asarray(result).astype(float) - np.asarray(source).astype(float)).mean(axis=2)
    mask = np.ones(diff.shape, dtype=bool)
    left, top, right, bottom = region
    mask[top:bottom, left:right] = False
    return round(float(diff[mask].mean()), 2)


# ---------------------------------------------------------------- one run


def main_result(run_dir, run):
    """The picture to score: the result, or for a split tool its kept sheet."""
    by_role = {}
    for r in run.get("results", []):
        by_role.setdefault(r.get("role", "result"), []).append(run_dir / r["file"])
    return (by_role.get("result") or by_role.get("source-sheet") or by_role.get("piece") or [None])[0], by_role


def judge_images(case, result, by_role):
    """What the judge sees, in the order the rubric names them. An animated GIF is shown as its sheet of frames."""
    if result is not None and result.suffix.lower() == ".gif":
        result = result.with_name("frames.png")
    if case.get("groundTruth"):
        return [HERE / case["groundTruth"], HERE / case["image"], result]
    images = [HERE / case["image"]] if case.get("image") else []
    images += [HERE / p for p in case.get("references", [])]
    if by_role.get("piece"):
        return images + by_role["piece"]
    return images + [result]


# A damaged copy can lose detail completely (a pattern blurred to a smear), and
# no model can bring that back, so the judge does not count it against one.
UNRECOVERABLE_DETAIL = (
    "Detail that image 2 no longer shows cannot be recovered, so a difference from image 1 in such a "
    "detail is not a fault. Anything the result adds that neither image 1 nor image 2 shows is a fault.\n\n"
)


def option_promises(source):
    """Each How Much to Do option's label and the tooltip that says what it promises,
    from the text of tools-registry.ts, whose options are constants such as
    IMPROVE_QUALITY_SHARPEN = "Just sharpen"."""
    labels = dict(re.findall(r'^const (IMPROVE_QUALITY_\w+) = "([^"]*)";', source, re.M))
    found = re.findall(r'\[(IMPROVE_QUALITY_\w+)\]: \{\s*description:\s*"([^"]*)"', source)
    return {labels[name]: text for name, text in found if name in labels}


def option_paragraphs(source):
    """Each How Much to Do option's label and the prompt paragraph it sends a picture that
    is not a line drawing (IMPROVE_QUALITY_CHANGE_PROMPTS in tools-registry.ts)."""
    labels = dict(re.findall(r'^const (IMPROVE_QUALITY_\w+) = "([^"]*)";', source, re.M))
    found = re.findall(r'\[(IMPROVE_QUALITY_\w+)\]:\s*"((?:[^"\\]|\\.)*)"', source)
    return {labels[name]: json.loads(f'"{text}"') for name, text in found if name in labels}


def line_drawing_paragraph(source):
    """The paragraph Sharpen and clean up sends a line drawing
    (CLEAN_UP_LINE_DRAWING_PROMPT in tools-registry.ts)."""
    m = re.search(r'^const CLEAN_UP_LINE_DRAWING_PROMPT =\s*"((?:[^"\\]|\\.)*)"', source, re.M)
    return json.loads(f'"{m.group(1)}"') if m else None


# The groups of Improve Quality runs that were sent no option's paragraph: the line-drawing
# prompt (which Sharpen and clean up sends a picture the pixel check calls a line drawing), or a prompt worded as it no longer is.
LINE_DRAWING_PROMPT = "line-drawing prompt"
EARLIER_PROMPT = "an earlier prompt"


def prompted_option(case, run):
    """The prompt an Improve Quality run was sent, as its report group: the option whose
    paragraph, as worded today, is in the prompt the run recorded (whether or not the run
    recorded choosing it: a run that chose none was sent the default's); LINE_DRAWING_PROMPT
    when today's line-drawing paragraph is; otherwise EARLIER_PROMPT. A run that recorded no
    prompt counts as sent its option's."""
    if case["tool"] != "improve_quality":
        return None
    option = (run.get("params") or {}).get(OPTION_PARAM)
    sent = run.get("promptUsed")
    if not sent:
        return option
    source = TOOLS_REGISTRY.read_text(encoding="utf-8")
    found = [name for name, paragraph in option_paragraphs(source).items() if paragraph in sent]
    if found:
        return found[0]
    drawing = line_drawing_paragraph(source)
    return LINE_DRAWING_PROMPT if drawing and drawing in sent else EARLIER_PROMPT


def option_sentence(option):
    """The sentence that tells the judge which How Much to Do option made the result, so
    it holds the result to that option's promise rather than to a rubric that asks for
    more change; nothing when the run was sent no option's prompt."""
    promise = option_promises(TOOLS_REGISTRY.read_text(encoding="utf-8")).get(option or "")
    if not promise:
        return ""
    return (
        f'The user chose "{option}", which promises: {promise} Where the rubric asks for more '
        "change than this promise allows, follow the promise: keeping what the promise says to "
        "keep is not a fault.\n"
    )


def judge_prompt(case, params=None, option=None):
    """What the judge is asked, with the params the run sent (the case's when not given) and
    the How Much to Do option whose prompt it was sent (prompted_option)."""
    params = case.get("params", {}) if params is None else params
    order = []
    if case.get("groundTruth"):
        order = [
            "image 1: the clean original",
            "image 2: the damaged copy the tool was given",
            "image 3: the result",
        ]
    else:
        n = 1
        if case.get("image"):
            order.append(f"image {n}: the picture that was edited")
            n += 1
        names = case.get("referenceNames", [])
        for i, _ in enumerate(case.get("references", [])):
            name = names[i] if i < len(names) else ""
            order.append(f'image {n}: a reference image, showing "{name}"' if name else f"image {n}: a reference image")
            n += 1
        if case.get("expectedPieces"):
            order.append(f"image {n} onward: the result")
        elif case.get("minFrames"):
            order.append(f"image {n}: the frames of the resulting animation, in order from left to right and top to bottom")
        else:
            order.append(f"image {n}: the result")
    return (
        "You are checking the output of an AI image tool for a children's book publishing app. "
        f"The tool was asked: {json.dumps(params)}.\n"
        f"{option_sentence(option)}"
        f"Images, in order: {'; '.join(order)}.\n\n"
        f"Rubric: {case['judge']}\n\n"
        f"{UNRECOVERABLE_DETAIL if case.get('groundTruth') else ''}"
        "Look closely before scoring. Reply with only a JSON object: "
        '{"score": <integer 0-10, where 10 is flawless and 5 is usable with visible problems>, '
        '"cons": [<each specific problem you see, one short sentence per item>], '
        '"pros": [<each thing the rubric asks for that the result does well, one short sentence per item>]}'
    )


def failure(check, message, **fields):
    """One failed check: the check's name, which the Model Evals Manager matches
    on (reviewInputs.ts), the message people read, and any particulars, such as
    the text a text check looked for."""
    return {"check": check, "message": message, **fields}


def messages(failures):
    return [f["message"] for f in failures]


def check_text(case, text, key):
    """The text checks of one reading of a result: `expectText` and `textEdits`."""
    if text is None:
        return {"text": None, "failures": [failure("textRead", "could not read the result's text")]}
    checked = {"text": text, "failures": []}
    seen = normalize(text)
    for phrase in case.get("expectText", []):
        if normalize(phrase) not in seen:
            checked["failures"].append(failure("lettering", f"lettering '{phrase}' not readable", text=phrase))
    if case.get("textEdits"):
        expected = normalize(source_text_for(case, key))
        missing = []
        for old, new in case["textEdits"]:
            expected = expected.replace(normalize(old), normalize(new))
            if normalize(new) not in seen:
                missing.append(new)
            if normalize(old) in seen:
                checked["failures"].append(failure("oldText", f"'{old}' still there", text=old))
        count, changes, within = word_differences(expected, text, missing)
        for new, inside in zip(missing, within):
            checked["failures"].append(
                failure("newText", f"'{new}' missing" + (f": {'; '.join(inside)}" if inside else ""), text=new)
            )
        checked["wordErrors"] = count
        checked["wordChanges"] = changes + [c for inside in within for c in inside]
        if count > case.get("maxWordErrors", 0):
            checked["failures"].append(failure("otherWords", f"{count} words wrong elsewhere: {'; '.join(changes)}"))
    return checked


def current_judgment(judgment, prompt):
    """A saved judgment, if it answered this judging prompt. A run whose judging prompt has
    changed since (a reworded rubric, a new option sentence) is judged again, and so is one
    whose judgment does not record its prompt."""
    return judgment if judgment is not None and judgment.get("prompt") == prompt else None


def score_run(run_dir, cases, key, judgments, api_judge):
    run = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
    case = cases[run["case"]]
    s = {
        "case": run["case"],
        "tool": case["tool"],
        "model": run["model"],
        "repeat": run.get("repeat"),
        "option": prompted_option(case, run),
        "seconds": run.get("seconds"),
        "costUsd": round(run.get("costUsd") or 0.0, 5),
        "failures": [],
        "scoringCostUsd": 0.0,
        "folder": run_dir.name,
    }
    result, by_role = main_result(run_dir, run)
    if run.get("error") or result is None or not result.exists():
        s["failures"].append(failure("result", f"no result: {run.get('error') or 'nothing saved'}"))
        return scorer_verdict(s, case)
    s["image"] = str(result.relative_to(run_dir.parent))
    width, height = Image.open(result).size
    s["size"] = f"{width}x{height}"

    if case.get("expectedLongEdge"):
        source = Image.open(HERE / case["image"])
        if max(width, height) < case["expectedLongEdge"]:
            s["failures"].append(failure("size", f"long edge {max(width, height)} < {case['expectedLongEdge']}"))
        shape_error = abs((width / height) / (source.width / source.height) - 1)
        if shape_error > 0.01:
            s["failures"].append(failure("size", f"shape off by {shape_error:.1%}"))
    if case.get("groundTruth"):
        s.update(fidelity(result, HERE / case["groundTruth"], HERE / case["image"]))
    if case.get("editRegion"):
        s["outsideChange"] = outside_change(HERE / case["image"], result, case["editRegion"])
    if case.get("expectedPieces") is not None:
        pieces = len(by_role.get("piece", []))
        s["pieces"] = pieces
        if pieces != case["expectedPieces"]:
            s["failures"].append(failure("pieces", f"{pieces} pieces, expected {case['expectedPieces']}"))
    if case.get("maxColoredPixelShare") is not None:
        share = colored_pixel_share(result)
        s["coloredPixelShare"] = share
        if share > case["maxColoredPixelShare"]:
            s["failures"].append(
                failure("coloredShare", f"{share:.1%} of pixels colored, at most {case['maxColoredPixelShare']:.1%} allowed")
            )
    if result.suffix.lower() == ".gif":
        frames = gif_frames(result)
        s["frames"] = len(frames)
        frame_sheet(frames, run_dir / "frames.png")
        if case.get("minFrames") and len(frames) < case["minFrames"]:
            s["failures"].append(failure("frames", f"{len(frames)} frames, at least {case['minFrames']} expected"))

    if case.get("textEdits") or case.get("expectText"):
        # A result that fails is read again, up to TEXT_READS times, and the
        # read with the fewest failures counts. The reader's mistakes make a
        # correct result look wrong (ŋ read as n, ɛ́ as é, a Devanagari vowel
        # sign misread in stylized lettering); the opposite, a wrong letter
        # read as right, was not seen.
        best = None
        for _ in range(TEXT_READS):
            text, cost = read_text(result, key)
            s["scoringCostUsd"] += cost
            checked = check_text(case, text, key)
            if best is None or len(checked["failures"]) < len(best["failures"]):
                best = checked
            if not best["failures"]:
                break
        s["failures"] += best["failures"]
        if best.get("text") is not None:
            (run_dir / "result-text.txt").write_text(best["text"], encoding="utf-8")
        if "wordErrors" in best:
            s["wordErrors"], s["wordChanges"] = best["wordErrors"], best["wordChanges"]

    if case.get("judge"):
        images = judge_images(case, result, by_role)
        s["judgeRequest"] = {"prompt": judge_prompt(case, run.get("params"), s["option"]), "images": [str(Path(p).resolve()) for p in images]}
        verdict = current_judgment(judgments.get(run_dir.name), s["judgeRequest"]["prompt"])
        if verdict is None and api_judge:
            reply, cost = ask(JUDGE_MODEL, s["judgeRequest"]["prompt"], images, key)
            s["scoringCostUsd"] += cost
            match = re.search(r"\{.*\}", reply or "", re.S)
            try:
                verdict = json.loads(match.group(0)) if match else None
            except json.JSONDecodeError:
                verdict = None
        if verdict is not None:
            s["judge"] = int(verdict.get("score", 0))
            cons = [c for c in verdict.get("cons") or [] if isinstance(c, str)]
            pros = [p for p in verdict.get("pros") or [] if isinstance(p, str)]
            if cons or pros:
                s["judgeCons"], s["judgePros"] = cons, pros
            s["judgeProblems"] = verdict.get("problems") or "; ".join(cons)
            s["judgeBy"] = verdict.get("by", JUDGE_MODEL if api_judge else "agent")
        elif api_judge:
            s["failures"].append(failure("judgeGave", "judge gave no score"))

    if case["tool"] == "improve_quality":
        if s.get("ssim") is not None and s["ssim"] < s["ssimPlainEnlargement"]:
            s["failures"].append(failure("ssim", f"SSIM {s['ssim']} below plain enlargement {s['ssimPlainEnlargement']}"))
    s["scoringCostUsd"] = round(s["scoringCostUsd"], 5)
    return scorer_verdict(s, case)


def scorer_verdict(s, case):
    """The scorer's own verdict on a run, which is all scores.json holds: the developer's
    ratings are applied where they are read (rated() for this report, and the Model Evals
    Manager's scorerOwnResult), so that a rating can change or be cleared without a rescore.
    checksPassed is whether every check but the judge's threshold passed, judgeThreshold that
    threshold (None when the tool has none), and judgeAsked whether the case asks for a judge."""

    s["checksPassed"] = not s["failures"]
    s["judgeThreshold"] = IMPROVE_QUALITY_MIN_JUDGE if case["tool"] == "improve_quality" else None
    s["judgeAsked"] = bool(case.get("judge"))
    s["failures"] += threshold_failures(s.get("judge"), s["judgeThreshold"])
    s["passed"] = not s["failures"]
    return s


def threshold_failures(judge, threshold):
    if threshold is None or judge is None or judge >= threshold:
        return []
    return [failure("judgeThreshold", f"judge {judge} < {threshold}")]


def rated(s, rating):
    """A run's score as the report shows it: the developer's rating in place of the judge's
    score, the threshold judged on that, and the developer's verdict over the scorer's."""
    rating = rating or {}
    r = dict(s)
    if rating.get("rating") is not None:
        r["judge"] = int(rating["rating"])
        r["judgeBy"] = "human"
        if rating.get("note"):
            r["judgeProblems"] = rating["note"]
    r["failures"] = [f for f in s["failures"] if f["check"] != "judgeThreshold"]
    r["failures"] += threshold_failures(r.get("judge"), s.get("judgeThreshold"))
    r["passed"] = not r["failures"]
    if rating.get("verdict") in ("pass", "fail"):
        r["passed"] = rating["verdict"] == "pass"
        r["verdictBy"] = "human"
    return r


_source_text = {}


def source_text_for(case, key):
    path = HERE / case["image"]
    if path not in _source_text:
        text, _ = read_text(path, key)
        _source_text[path] = text or ""
    return _source_text[path]


# ---------------------------------------------------------------- report


def summary_key(s):
    """The report's group for a run: its tool, or for an Improve Quality run, the tool and
    the option whose prompt it was sent (prompted_option), since each promises something
    different."""
    return f"{s['tool']}: {s['option']}" if s.get("option") else s["tool"]


def summarize(scores, tools):
    """Per tool (and per How Much to Do option): each model's totals and the recommended
    model, in the app's order of tools. The scores are as the report shows them (rated())."""
    order = [t["id"] for t in tools]
    options = list(option_promises(TOOLS_REGISTRY.read_text(encoding="utf-8")))

    def place(s):
        """The app's order of tools, then the menu's order of options, then runs with none."""
        tool = order.index(s["tool"]) if s["tool"] in order else len(order)
        return tool, options.index(s["option"]) if s.get("option") in options else len(options)

    table = {}
    for s in sorted(scores, key=place):
        table.setdefault(summary_key(s), {}).setdefault(s["model"], []).append(s)
    summary = {}
    for key, by_model in table.items():
        rows = []
        for model, runs in by_model.items():
            judged = [r["judge"] for r in runs if r.get("judge") is not None]
            rows.append(
                {
                    "model": model,
                    "runs": len(runs),
                    "passed": sum(r["passed"] for r in runs),
                    "meanJudge": round(sum(judged) / len(judged), 2) if judged else None,
                    "minJudge": min(judged) if judged else None,
                    "meanCost": round(sum(r["costUsd"] for r in runs) / len(runs), 4),
                    "meanSeconds": round(sum(r["seconds"] or 0 for r in runs) / len(runs), 1),
                }
            )
        eligible = [r for r in rows if r["passed"] == r["runs"]]
        waiting = [r for runs in by_model.values() for r in runs if r.get("judgeRequest") and r.get("judge") is None]
        recommendation, reason = None, "no model passed every hard check"
        if waiting:
            reason = f"{len(waiting)} runs still wait for a judge"
        elif eligible:
            best = max((r["meanJudge"] or 0) for r in eligible)
            close = [r for r in eligible if (r["meanJudge"] or 0) >= best - JUDGE_MARGIN]
            pick = min(close, key=lambda r: (r["meanCost"], r["meanSeconds"]))
            recommendation = pick["model"]
            reason = (
                f"passed every hard check; judged {pick['meanJudge']} against the best {best}; "
                f"the cheapest within {JUDGE_MARGIN} of the best at ${pick['meanCost']:.3f} a run"
            )
        first = next(iter(by_model.values()))[0]
        summary[key] = {
            "tool": first["tool"],
            "option": first.get("option"),
            "rows": rows,
            "recommendation": recommendation,
            "reason": reason,
        }
    return summary


def group_heading(info, tools):
    heading = tool_heading(info["tool"], tools)
    return f"{heading}, {info['option']}" if info.get("option") else heading


def write_reports(out_dir, scores, summary, tools):
    md = ["# Model evals", ""]
    for key, info in summary.items():
        md += [f"## {group_heading(info, tools)}", ""]
        md += [f"**Recommendation:** {info['recommendation'] or 'none'}. {info['reason']}.", ""]
        md += ["| Model | Runs passed | Mean judge | Lowest judge | Mean cost | Mean seconds |", "|---|---|---|---|---|---|"]
        for r in info["rows"]:
            md.append(
                f"| {r['model']} | {r['passed']}/{r['runs']} | {r['meanJudge']} | {r['minJudge']} | "
                f"${r['meanCost']:.3f} | {r['meanSeconds']} |"
            )
        md += ["", "| Case | Model | Run | Passed | Judge | Cost | Seconds | Measurements | What went wrong |"]
        md += ["|---|---|---|---|---|---|---|---|---|"]
        for s in [s for s in scores if summary_key(s) == key]:
            measured = ", ".join(
                f"{k} {s[k]}"
                for k in ("size", "ssim", "ssimPlainEnlargement", "psnr", "outsideChange", "wordErrors", "pieces")
                if k in s
            )
            wrong = "; ".join(messages(s["failures"]) + ([s["judgeProblems"]] if s.get("judgeProblems") else []))
            md.append(
                f"| {s['case']} | {s['model']} | {s['repeat']} | {'yes' if s['passed'] else 'NO'} | "
                f"{s.get('judge', '')} | ${s['costUsd']:.3f} | {s['seconds']} | {measured} | {wrong.replace('|', '/')} |"
            )
        md.append("")
    total_runs = sum(s["costUsd"] for s in scores)
    total_scoring = sum(s["scoringCostUsd"] for s in scores)
    md.append(f"Runs cost ${total_runs:.2f}; reading and judging cost ${total_scoring:.2f}.")
    (out_dir / "report.md").write_text("\n".join(md) + "\n", encoding="utf-8")

    cards = []
    for key, info in summary.items():
        cards.append(f"<h2>{html.escape(group_heading(info, tools))}</h2>")
        cards.append(
            f"<p><b>Recommendation: {html.escape(info['recommendation'] or 'none')}</b>. {html.escape(info['reason'])}.</p>"
        )
        for s in [s for s in scores if summary_key(s) == key]:
            image = f'<img src="{html.escape(s["image"])}">' if s.get("image") else ""
            notes = html.escape("; ".join(messages(s["failures"]) + ([s["judgeProblems"]] if s.get("judgeProblems") else [])))
            cards.append(
                f'<div class="run {"ok" if s["passed"] else "bad"}">{image}<div><b>{html.escape(s["case"])}</b><br>'
                f'{html.escape(s["model"])} #{s["repeat"]}<br>judge {s.get("judge", "-")}, ${s["costUsd"]:.3f}, '
                f'{s["seconds"]}s<br><small>{notes}</small></div></div>'
            )
    page = (
        "<!doctype html><meta charset=utf-8><title>Model evals</title><style>"
        "body{font-family:system-ui,sans-serif;margin:16px;background:#fff;color:#111}"
        ".run{display:inline-flex;gap:8px;width:420px;margin:6px;padding:8px;border-radius:6px;vertical-align:top}"
        ".ok{background:#eef8ee}.bad{background:#fbecec}.run img{width:180px;height:auto;object-fit:contain}"
        "</style>" + "\n".join(cards)
    )
    (out_dir / "report.html").write_text(page, encoding="utf-8")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    api_judge = "--api-judge" in sys.argv
    if len(args) != 1:
        sys.exit("usage: py tests/model-evals/score_model_evals.py <output folder> [--api-judge]")
    out_dir = Path(args[0])
    key = os.environ.get("BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS")
    if not key:
        sys.exit("Missing BLOOM_OPENROUTER_KEY_FOR_PLAYWRIGHT_TESTS")
    cases = {
        c["id"]: c
        for c in json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
        if not c.get("disabled")
    }
    judgments = read_json(out_dir / "judgments.json")
    ratings = read_json(out_dir / "ratings.json")
    run_dirs = sorted(
        p
        for p in out_dir.iterdir()
        if (p / "run.json").exists() and read_json(p / "run.json").get("case") in cases
    )
    with ThreadPoolExecutor(max_workers=4) as pool:
        scores = list(pool.map(lambda d: score_run(d, cases, key, judgments, api_judge), run_dirs))
    tools = app_tools()
    shown = [rated(s, ratings.get(s["folder"])) for s in scores]
    summary = summarize(shown, tools)
    (out_dir / "scores.json").write_text(json.dumps({"scores": scores, "summary": summary}, indent=2), encoding="utf-8")
    # What is still waiting for a judge, for the agents that judge on the
    # developer's Claude subscription (see the evaluate-image-models skill).
    pending = {
        s["folder"]: s["judgeRequest"]
        for s in shown
        if s.get("judgeRequest") and s.get("judge") is None
    }
    (out_dir / "judge-requests.json").write_text(json.dumps(pending, indent=2), encoding="utf-8")
    write_reports(out_dir, shown, summary, tools)
    print((out_dir / "report.md").read_text(encoding="utf-8"))
    if pending:
        print(f"\n{len(pending)} runs wait for a judge: see judge-requests.json, then score again.")


if __name__ == "__main__":
    main()
