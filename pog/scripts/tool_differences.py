"""Compare fixture traffic and text in the application pane of a paired replay.

A label appearing in both renderers does not prove it is visible, actionable or
even a control. Use this to find gaps, then exercise the corresponding action.
"""
import argparse
import html
import json
from pathlib import Path
import re
import unicodedata

# Startup requests are shown separately. The Reference fixture stubs several of
# these above its HTTP client. Never count their absence as feature coverage.
SHELL = {
    "GET " + path
    for path in (
        "/products", "/team/me", "/starred", "/dashboards", "/dashboards/default",
        "/chat/conversations", "/accounts", "/workflow-approvals", "/git", "/status-incidents",
    )
}
OUTSIDE = {"POST /live/tickets"}
ERRORS = (
    "Cloud request failed", "No fixture response for", "Something went wrong!",
    "Cannot read properties of undefined", "Not authenticated to Infrawrench Cloud",
)


def normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def requests(meta):
    return {entry["method"] + " " + entry["path"] for entry in meta.get("requests", [])}


def pane(items):
    # Trim keyboard hints, navigation and application chrome.
    if "Install shell command" in items:
        return items[items.index("Install shell command") + 1:]
    return items


def compare(reference, pog):
    original = requests(reference)
    actual = requests(pog)
    labels = pane(pog["labels"])
    content = pane(reference["text"].splitlines())
    rendered = normalize(" ".join(labels))
    controls = []
    for item in reference["controls"]:
        rect = item["rect"]
        value = (item.get("label") or "").strip()
        if rect["x"] < 239 or rect["y"] < 67 or not value or not rect["width"] or not rect["height"]:
            continue
        if normalize(value) not in rendered and value not in controls:
            controls.append(value)
    missing = list(dict.fromkeys(line.strip() for line in content
                                 if len(line.strip()) >= 4 and normalize(line) not in rendered))
    scene = pog["route"]
    destination = reference["route"].removeprefix("#")
    return {
        "destination": scene,
        "differentRoute": scene != destination,
        "missingRequests": sorted(original - actual - SHELL - OUTSIDE),
        "extraRequests": sorted(actual - original - SHELL - OUTSIDE),
        "external": sorted((actual | original) & OUTSIDE),
        "referenceStartup": sorted(original & SHELL),
        "pogStartup": sorted(actual & SHELL),
        "missingControls": controls,
        "missingText": missing,
        "referenceError": any(message in reference["text"] for message in ERRORS),
        "pogError": any(message in " ".join(labels) for message in ERRORS),
    }


def details(gaps):
    def group(title, items):
        if not items:
            return ""
        return "<h4>" + title + "</h4><ul>" + "".join(
            "<li>" + html.escape(item) + "</li>" for item in items
        ) + "</ul>"

    result = "<details><summary>" + " · ".join([
        f"{len(gaps['missingRequests'])} Reference-only requests",
        f"{len(gaps['extraRequests'])} Pog-only requests",
        f"{len(gaps['missingControls'])} unmatched control labels",
        f"{len(gaps['missingText'])} unmatched lines",
    ]) + "</summary>"
    if gaps["differentRoute"]:
        result += "<p>Pog opened <code>" + html.escape(gaps["destination"]) + "</code></p>"
    result += (
        "<p>Paths exclude queries and repeated calls. Text comparison includes accessibility "
        "labels and offscreen content on Pog. Inspect the paired views and replay handlers to "
        "verify visibility, placement and behavior.</p>"
    )
    for key, title in [
        ("missingRequests", "Requested only in Reference"),
        ("extraRequests", "Requested only in Pog"),
        ("external", "External services left disconnected"),
        ("missingControls", "Reference controls without matching Pog text"),
        ("missingText", "Reference lines without matching Pog text"),
        ("referenceStartup", "Reference startup requests"),
        ("pogStartup", "Pog startup requests"),
    ]:
        result += group(title, gaps[key])
    return result + "</details>"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("pog", type=Path)
    parser.add_argument("--labels", action="store_true")
    args = parser.parse_args()
    for meta in sorted(args.reference.glob("org-tool-*.reference.json")):
        key = meta.name.removesuffix(".reference.json")
        scene = args.pog / (key + ".pog.json")
        if not scene.exists():
            print(key, "missing native replay")
            continue
        gaps = compare(json.loads(meta.read_text()), json.loads(scene.read_text()))
        print(key.removeprefix("org-tool-"), len(gaps["missingControls"]), len(gaps["missingText"]),
            *[s.removeprefix("GET ") for s in gaps["missingRequests"]],
            *["+" + s.removeprefix("GET ") for s in gaps["extraRequests"]])
        if args.labels:
            print("  ", " | ".join(gaps["missingControls"])[:380])
