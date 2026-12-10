"""Tests of the scorer's text comparison and of what it asks the judge. Run: py -m unittest tests/model-evals/test_score_model_evals.py"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))

from score_model_evals import (  # noqa: E402
    apply_rating,
    HERE,
    app_tools,
    colored_pixel_share,
    gif_frames,
    judge_images,
    judge_prompt,
    read_tools,
    summarize,
    tool_heading,
    word_differences,
)


class WordDifferences(unittest.TestCase):
    def test_a_change_inside_the_new_text_is_not_a_word_wrong_elsewhere(self):
        expected = "title one. पोसिका रेमुदी तालो गिबे। three."
        got = "title one. पोसिका रेमुदी तालो गिबै। three."
        count, changes, within = word_differences(expected, got, ["पोसिका रेमुदी तालो गिबे।"])
        self.assertEqual(count, 0)
        self.assertEqual(changes, [])
        self.assertEqual(within, [["'गिबे।' -> 'गिबै।'"]])

    def test_a_change_outside_the_new_text_still_counts(self):
        count, changes, within = word_differences(
            "wash your hands with soap", "wash your hands with soup", ["your hands"]
        )
        self.assertEqual((count, changes, within), (1, ["'soap' -> 'soup'"], [[]]))

    def test_with_no_new_text_every_change_counts(self):
        count, changes, within = word_differences("a b c", "a x c")
        self.assertEqual((count, changes, within), (1, ["'b' -> 'x'"], []))

    def test_each_change_goes_with_the_new_text_it_is_in(self):
        count, _, within = word_differences(
            "one two three four five", "one tw0 three four fiv", ["one two", "four five"]
        )
        self.assertEqual(count, 0)
        self.assertEqual(within, [["'two' -> 'tw0'"], ["'five' -> 'fiv'"]])


class JudgeRequest(unittest.TestCase):
    restore = {
        "params": {},
        "image": "fixtures/damaged.jpg",
        "groundTruth": "fixtures/clean.jpg",
        "judge": "Is it faithful?",
    }

    def test_a_ground_truth_judge_sees_the_damaged_copy_between_the_original_and_the_result(self):
        images = judge_images(self.restore, Path("result.png"), {})
        self.assertEqual(images, [HERE / "fixtures/clean.jpg", HERE / "fixtures/damaged.jpg", Path("result.png")])
        prompt = judge_prompt(self.restore)
        self.assertIn("image 2: the damaged copy the tool was given; image 3: the result", prompt)
        self.assertIn("Detail that image 2 no longer shows cannot be recovered", prompt)

    def test_an_edit_judge_is_not_told_about_unrecoverable_detail(self):
        edit = {"params": {}, "image": "fixtures/page.jpg", "judge": "Is it red?"}
        self.assertEqual(judge_images(edit, Path("result.png"), {}), [HERE / "fixtures/page.jpg", Path("result.png")])
        self.assertNotIn("cannot be recovered", judge_prompt(edit))


    def test_a_gif_judge_sees_the_sheet_of_frames_and_is_told_their_order(self):
        animate = {"params": {}, "references": ["fixtures/cat.jpg"], "minFrames": 6, "judge": "Does it loop?"}
        images = judge_images(animate, Path("run/result-1.gif"), {"result": [Path("run/result-1.gif")]})
        self.assertEqual(images, [HERE / "fixtures/cat.jpg", Path("run/frames.png")])
        self.assertIn("image 2: the frames of the resulting animation, in order", judge_prompt(animate))


class PictureMeasures(unittest.TestCase):
    def test_grey_pixels_are_not_colored_and_a_tinted_quarter_is(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "half.png"
            picture = Image.new("RGB", (4, 4), (128, 128, 128))
            for x in range(2):
                for y in range(2):
                    picture.putpixel((x, y), (200, 150, 90))
            picture.putpixel((3, 3), (120, 130, 150))  # a spread of 30 still counts as grey
            picture.save(path)
            self.assertEqual(colored_pixel_share(path), 0.25)

    def test_every_frame_of_an_animated_gif_is_read(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "anim.gif"
            frames = [Image.new("RGB", (8, 8), (i * 40, 0, 0)) for i in range(5)]
            frames[0].save(path, save_all=True, append_images=frames[1:], duration=100, loop=0)
            self.assertEqual(len(gif_frames(path)), 5)

    def test_a_transparent_gif_background_is_shown_as_white(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "clear.gif"
            frames = [Image.new("RGBA", (8, 8), (0, 0, 0, 0)) for _ in range(2)]
            for frame in frames:
                frame.putpixel((4, 4), (200, 100, 0, 255))
            frames[0].save(path, save_all=True, append_images=frames[1:], duration=100, loop=0, disposal=2)
            first = gif_frames(path)[0]
            self.assertEqual(first.getpixel((0, 0)), (255, 255, 255))
            self.assertNotEqual(first.getpixel((4, 4)), (255, 255, 255))


REGISTRY_SAMPLE = """
export const MAKE_ID = "make";

export const ALL_TOOLS = [
    {
      id: MAKE_ID,
      title: "Create an Image",
      group: "more",
    },
    {
      id: "apply",
      title: "Apply Localized Characters",
      group: "localize",
      stepNumber: 3,
    },
    {
      id: "iq",
      title: "Improve Quality",
      group: "enhance",
    },
    {
      id: "extract",
      title: "Extract Cast of Characters",
      group: "localize",
      stepNumber: 1,
    },
    {
      id: "plain",
      title: "Plain",
    },
];
"""


class Tools(unittest.TestCase):
    def test_tools_come_in_the_order_of_the_app_list(self):
        tools = read_tools(REGISTRY_SAMPLE)
        self.assertEqual([t["id"] for t in tools], ["plain", "iq", "extract", "apply", "make"])
        self.assertEqual(tools[-1], {"id": "make", "title": "Create an Image", "section": "more"})

    def test_a_heading_names_the_section_then_the_tool(self):
        tools = read_tools(REGISTRY_SAMPLE)
        self.assertEqual(tool_heading("iq", tools), "Enhance: Improve Quality")
        self.assertEqual(tool_heading("plain", tools), "Plain")
        self.assertEqual(tool_heading("gone", tools), "gone")

    def test_every_case_tool_is_in_the_app_registry(self):
        known = {t["id"] for t in app_tools()}
        cases = json.loads((HERE / "cases.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted({c["tool"] for c in cases} - known), [])


def score(tool, model, judge, cost, passed=True):
    return {"tool": tool, "model": model, "judge": judge, "costUsd": cost, "seconds": 10, "passed": passed}


class Summary(unittest.TestCase):
    def test_one_recommendation_per_tool_in_the_app_order(self):
        tools = read_tools(REGISTRY_SAMPLE)
        summary = summarize(
            [
                score("make", "a", 9, 0.10),
                score("make", "b", 8.5, 0.02),
                score("iq", "a", 9, 0.10),
                score("iq", "b", 9, 0.02, passed=False),
                score("extract", "a", 7, 0.05),
            ],
            tools,
        )
        self.assertEqual(list(summary), ["iq", "extract", "make"])
        self.assertEqual(summary["make"]["recommendation"], "b")
        self.assertEqual(summary["iq"]["recommendation"], "a")
        self.assertEqual([r["model"] for r in summary["extract"]["rows"]], ["a"])

    def test_a_tool_the_app_does_not_have_comes_last(self):
        summary = summarize([score("gone", "a", 9, 0.1), score("make", "a", 9, 0.1)], read_tools(REGISTRY_SAMPLE))
        self.assertEqual(list(summary), ["make", "gone"])


class ApplyRatingTest(unittest.TestCase):
    IQ = {"tool": "improve_quality", "judge": "rubric"}

    def test_the_scorer_keeps_its_own_findings_beside_the_developers_rating(self):
        s = apply_rating({"judge": 9, "failures": []}, self.IQ, {"rating": 3, "verdict": "fail"})
        self.assertEqual(
            (s["scorerJudge"], s["checksPassed"], s["judgeThreshold"], s["judgeAsked"]), (9, True, 8, True)
        )
        self.assertEqual((s["judge"], s["judgeBy"], s["passed"], s["verdictBy"]), (3, "human", False, "human"))
        self.assertEqual(s["failures"], ["judge 3 < 8"])

    def test_checks_passed_leaves_out_only_the_judge_threshold(self):
        ssim = apply_rating({"judge": 5, "failures": ["SSIM 0.7 below plain enlargement 0.8"]}, self.IQ, {})
        self.assertFalse(ssim["checksPassed"])
        low = apply_rating({"judge": 5, "failures": []}, self.IQ, {})
        self.assertEqual((low["checksPassed"], low["passed"]), (True, False))

    def test_a_tool_without_a_threshold_or_a_rubric_says_so(self):
        s = apply_rating({"failures": []}, {"tool": "change_text"}, {})
        self.assertEqual((s["scorerJudge"], s["judgeThreshold"], s["judgeAsked"]), (None, None, False))


if __name__ == "__main__":
    unittest.main()
