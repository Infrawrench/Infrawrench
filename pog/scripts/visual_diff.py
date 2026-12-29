"""Color-managed comparison of Reference and GPUI captures."""
from functools import lru_cache
from io import BytesIO
from hashlib import sha256
import json
from pathlib import Path

from PIL import Image, ImageCms, ImageChops, PngImagePlugin, __version__ as PILLOW_VERSION

SIZE = (1280, 820)
VIEWPORTS = {
    "org-tool-cost-canvases-narrow": (1210, 820),
    "org-tool-cost-canvases-table-end": (1210, 820),
}

@lru_cache(maxsize=8)
def _to_srgb(profile):
    source = ImageCms.ImageCmsProfile(BytesIO(profile))
    return ImageCms.buildTransform(source, ImageCms.createProfile("sRGB"), "RGB", "RGB")


def comparison_image(path):
    # Chromium's capturePage may return Display P3 bytes with an ICC profile.
    # GPUI's offscreen renderer emits untagged sRGB. Compare in the same space
    # before resampling. A corrupted profile must fail the report, not skew it.
    size = VIEWPORTS.get(Path(path).name.split(".")[0], SIZE)
    with Image.open(path) as image:
        if image.width * size[1] != image.height * size[0]:
            raise ValueError(f"Unexpected capture size {image.size} at {path}")
        pixels = image.convert("RGB")
        if profile := image.info.get("icc_profile"):
            pixels = ImageCms.applyTransform(pixels, _to_srgb(profile))
        return pixels.resize(size, Image.Resampling.LANCZOS)

# Store the scores with their diff. A replacement capture, a changed comparison
# rule or a Pillow upgrade invalidates it, including when timestamps are equal.
_RULES = sha256(Path(__file__).read_bytes() + PILLOW_VERSION.encode()).digest()


def score(delta, box):
    hist = delta.crop(box).convert("L").histogram()
    return round(100 * sum(hist[16:]) / sum(hist), 2)


def compare_pixels(reference, candidate, output):
    digest = sha256(_RULES)
    for source in (reference, candidate):
        digest.update(source.name.encode())
        digest.update(sha256(source.read_bytes()).digest())
    key = digest.hexdigest()
    if output.exists():
        try:
            with Image.open(output) as diff:
                if diff.info.get("captures") == key:
                    result = json.loads(diff.info["scores"])
                    diff.verify()
                    return result
        except (OSError, KeyError, SyntaxError, ValueError):
            pass

    delta = ImageChops.difference(comparison_image(reference), comparison_image(candidate))
    scores = {
        "content": score(delta, (240, 68, delta.width, delta.height)),
        "sidebar": score(delta, (0, 68, 240, delta.height)),
        "tabs": score(delta, (0, 32, delta.width, 68)),
    }
    info = PngImagePlugin.PngInfo()
    info.add_text("captures", key)
    info.add_text("scores", json.dumps(scores))
    delta.point(lambda n: min(255, n * 4)).save(output, pnginfo=info)
    return scores
