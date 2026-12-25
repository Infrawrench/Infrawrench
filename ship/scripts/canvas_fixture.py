"""Inspect the same list, report and edit states as canvas-replay.cjs."""
import time
from visual_diff import comparison_image

def check_thumb(out, state, bounds):
    # Measure what was painted as well as the logical position of the thumb.
    left, top, right, bottom = map(round, bounds)
    assert right - left > 150 and bottom > top, bounds
    image = comparison_image(out / f"org-tool-cost-canvases-{state}.scene.png")
    band = image.crop((left + 5, top + 2, right - 5, bottom - 2)).convert("L")
    assert sum(band.histogram()[90:]) > .85 * band.width * band.height, (state, bounds)


def replay(command, snapshot, wait_ready, out):
    def check(step, expected):
        for _ in range(3):
            time.sleep(.12)
            command("settle")
        route, labels = snapshot("org-tool-cost-canvases-" + step)
        assert route.startswith("/cost-canvases"), route
        assert any(expected in label for label in labels), (step, labels[-15:])

    command("click,382,301")
    command("expect,canvas-prompt,Monthly AI spend by team for the last 6 months, with cost per active user")
    check("prompt", "Build canvas")
    command("click,364,460")
    wait_ready("CanvasDetail::view", 8)
    time.sleep(.75)
    check("detail", "Refreshed")
    command("click,895,102")
    wait_ready("Conversation::spend", 8)
    check("assistant", "Hide assistant")
    # Force overflow even with overlay scrollbars and a wide system font.
    command("resize,1210,820")
    command("settle")
    command("size,1210,820")
    before = command("horizontal-thumb")
    assert before, "The narrow table must overflow"
    x, y = (before[0] + before[2]) / 2, (before[1] + before[3]) / 2
    command(f"hover,{x},{y}")
    command("settle")
    check("narrow", "Hide assistant")
    check_thumb(out, "narrow", before)
    command(f"drag,{x},{y},{before[2]},{y}")
    after = command("horizontal-thumb")
    assert after and after[0] > before[0] + 4, (before, after)
    command(f"hover,{x},{y}")
    command("settle")
    check("table-end", "Total")
    check_thumb(out, "table-end", after)
    command("resize,1280,820")
    command("settle")
    command("click,472,102")
    command("settle")
    command("click,1108,102")
    check("place", "Pin to a dashboard")
    command("click,72,302")
    command("scroll,-4000,565")
    check("lower", "No anomalies")
    command("hover,520,250")
    time.sleep(.2)
    command("settle")
    command("click,1099,214")
    check("edit", "Chart type")
