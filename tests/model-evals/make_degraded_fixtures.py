"""Make the damaged copy that the wide-banner Improve Quality case starts from.

fixtures/app/clean-banner.jpg is the answer; degraded-banner.jpg, made from it
here, is what the app is given: the banner scaled to 480x160 and saved as a
JPEG at quality 40. Run after changing the clean banner:

  py tests/model-evals/make_degraded_fixtures.py
"""

from pathlib import Path

from PIL import Image

APP = Path(__file__).resolve().parent / "fixtures" / "app"

if __name__ == "__main__":
    image = Image.open(APP / "clean-banner.jpg").convert("RGB")
    image.resize((480, 160), Image.LANCZOS).save(APP / "degraded-banner.jpg", quality=40)
