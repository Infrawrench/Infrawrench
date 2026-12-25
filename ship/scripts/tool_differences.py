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

# Startup requests are shown separately. The Electron fixture stubs several of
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


def compare(reference, ship):
    original = requests(reference)
    actual = requests(ship)
    labels = pane(ship["labels"])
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
    scene = ship["route"]
    destination = reference["route"].removeprefix("#")
    return {
        "destination": scene,
        "differentRoute": scene != destination,
        "missingRequests": sorted(original - actual - SHELL - OUTSIDE),
        "extraRequests": sorted(actual - original - SHELL - OUTSIDE),
        "external": sorted((actual | original) & OUTSIDE),
        "electronStartup": sorted(original & SHELL),
        "shipStartup": sorted(actual & SHELL),
        "missingControls": controls,
        "missingText": missing,
        "referenceError": any(message in reference["text"] for message in ERRORS),
        "shipError": any(message in " ".join(labels) for message in ERRORS),
    }


def details(gaps):
    def group(title, items):
        if not items:
            return ""
        return "<h4>" + title + "</h4><ul>" + "".join(
            "<li>" + html.escape(item) + "</li>" for item in items
        ) + "</ul>"

    result = "<details><summary>" + " · ".join([
        f"{len(gaps['missingRequests'])} Electron-only requests",
        f"{len(gaps['extraRequests'])} Ship-only requests",
        f"{len(gaps['missingControls'])} unmatched control labels",
        f"{len(gaps['missingText'])} unmatched lines",
    ]) + "</summary>"
    if gaps["differentRoute"]:
        result += "<p>Ship opened <code>" + html.escape(gaps["destination"]) + "</code></p>"
    result += (
        "<p>Paths exclude queries and repeated calls. Text comparison includes accessibility "
        "labels and offscreen content on Ship. Inspect the paired views and replay handlers to "
        "verify visibility, placement and behavior.</p>"
    )
    for key, title in [
        ("missingRequests", "Requested only in Electron"),
        ("extraRequests", "Requested only in Ship"),
        ("external", "External services left disconnected"),
        ("missingControls", "Electron controls without matching Ship text"),
        ("missingText", "Electron lines without matching Ship text"),
        ("electronStartup", "Electron startup requests"),
        ("shipStartup", "Ship startup requests"),
    ]:
        result += group(title, gaps[key])
    return result + "</details>"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("electron", type=Path)
    parser.add_argument("ship", type=Path)
    parser.add_argument("--labels", action="store_true")
    args = parser.parse_args()
    for meta in sorted(args.electron.glob("org-tool-*.electron.json")):
        key = meta.name.removesuffix(".electron.json")
        scene = args.ship / (key + ".ship.json")
        if not scene.exists():
            print(key, "missing native replay")
            continue
        gaps = compare(json.loads(meta.read_text()), json.loads(scene.read_text()))
        print(key.removeprefix("org-tool-"), len(gaps["missingControls"]), len(gaps["missingText"]),
            *[s.removeprefix("GET ") for s in gaps["missingRequests"]],
            *["+" + s.removeprefix("GET ") for s in gaps["extraRequests"]])
        if args.labels:
            print("  ", " | ".join(gaps["missingControls"])[:380])
