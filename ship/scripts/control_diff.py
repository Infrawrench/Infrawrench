"""Match visible controls by accessible name and location, preserving duplicates."""

from collections import Counter, defaultdict
from math import hypot
import unicodedata

from visual_diff import SIZE, VIEWPORTS


def normalized(text):
    return " ".join(unicodedata.normalize("NFKC", text or "").casefold().split())


def center(control):
    rect = control["rect"]
    return rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2


def visible(control, size):
    if control.get("hidden"):
        return False
    box = control["rect"]
    return (
        box["width"] > 0 and box["height"] > 0
        and 0 <= center(control)[0] < size[0] and 0 <= center(control)[1] < size[1]
    )


# The Electron control query does not visit structural table cells, rows,
# headings or decoration. Inventory these separately, preserving the entire
# accessibility snapshot. A structure must never satisfy a missing button.
STRUCTURE = {"Heading", "AXTable", "AXCell", "AXRow", "AXList", "AXImage", "AXProgressIndicator", "AXToolbar"}


def match_controls(screen, electron, ship):
    size = VIEWPORTS.get(screen, SIZE)
    reference = [item for item in electron["controls"] if visible(item, size)]
    # A painted field can have a valid local label but be absent from the
    # window hierarchy. Do not count it as a successful accessibility match.
    painted = [item for item in ship["controls"] + ship["fields"] if visible(item, size)]
    unreachable = [item for item in painted if item.get("reachable") is False]
    structure = Counter(item["role"] for item in painted if item.get("role") in STRUCTURE)
    native = [item for item in painted if item.get("reachable") is not False and item.get("role") not in STRUCTURE]
    by_label = defaultdict(list)
    unlabeled = []
    for index, item in enumerate(native):
        name = normalized(item["label"])
        if name:
            by_label[name].append(index)
        else:
            unlabeled.append(item)

    # Match closest centers first so a missing duplicate cannot displace all
    # the other rows in a table. A control can satisfy only one reference.
    options = []
    for i, ref in enumerate(reference):
        names = {normalized(ref.get(k)) for k in ("label", "name", "text")}
        for name in names - {""}:
            for j in by_label[name]:
                x, y = center(ref)
                a, b = center(native[j])
                options.append((hypot(x - a, y - b), i, j))
    found, used = set(), set()
    moved, disabled = [], []
    for distance, i, j in sorted(options):
        if i in found or j in used:
            continue
        found.add(i)
        used.add(j)
        src, dst = reference[i], native[j]
        label = dst["label"]
        x, y = center(src)
        a, b = center(dst)
        change = {key: round(dst["rect"][key] - src["rect"][key], 1) for key in ("width", "height")}
        if distance > 3 or max(map(abs, change.values())) > 3:
            moved.append(dict(label=label, dx=round(a - x, 1), dy=round(b - y, 1), **change))
        if src.get("disabled") is not None and dst.get("disabled") is not None and bool(src["disabled"]) != bool(dst["disabled"]):
            disabled.append({"label": label, "expectedDisabled": bool(src["disabled"])})
    return {
        "expected": len(reference), "native": len(native), "matched": len(found), "structure": dict(structure),
        "unmatched": [c["label"] for i, c in enumerate(reference) if i not in found],
        "additional": [c["label"] for i, c in enumerate(native) if i not in used and c["label"]],
        "unreachable": unreachable, "unnamed": unlabeled, "displaced": moved, "disabled": disabled,
    }
