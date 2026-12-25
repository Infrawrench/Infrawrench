"""Compare Electron and ShipScript desktop windows. See README.md for prerequisites."""

import argparse
from functools import partial
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile
import traceback

from comparison_inputs import HERE, ROOT, products, replace_once, seed_pins, tool_keys
from comparison_report import report
from native_capture import capture as capture_native
from native_fixture import fixture
from replay_log import ReplayLog, digest


def plan(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--desktop", type=Path, default=ROOT / "app/packages/desktop")
    parser.add_argument("--build", default="out")
    parser.add_argument("--scrollbars", choices=["overlay", "always", "system"], default="overlay",
                        help="Per-process macOS scrollbar preference shared by the two renderers")
    parser.add_argument("--compiler", type=Path, default=Path.home() / "shipscript")
    parser.add_argument(
        "--only", choices=["electron", "ship", "report", "events", "electron-events"]
    )
    parser.add_argument("--organization", action="store_true")
    parser.add_argument(
        "--scene",
        action="store_true",
        help="Render the GPUI scene and native field bitmaps inside the fixture",
    )
    parser.add_argument("--background", action="store_true", help="Use a hidden Electron reference window")
    parser.add_argument("--screens", nargs="+")
    parser.add_argument("--keep-going", action="store_true", help="Run independent hidden scenes after a replay failure and report all failures")
    parser.add_argument("--accessibility", action="store_true", help="Read roles, names and bounds in the isolated macOS scene")
    parser.add_argument("--tools",action="store_true",help="Capture signed-in desktop tool routes using shared synthetic data")
    args = parser.parse_args(argv)
    # The automatic style follows the last connected mouse or trackpad. Keep
    # both renderers on the same geometry without touching global defaults.
    style = {"overlay": "WhenScrolling", "always": "Always"}.get(args.scrollbars)
    args.scroller_args = ["-AppleShowScrollBars", style] if style else []
    if args.keep_going and not args.scene:
        parser.error("--keep-going requires --scene")
    if args.background and args.only not in ("electron", "electron-events"):
        parser.error("--background requires an Electron capture")
    if args.accessibility and not args.scene:
        parser.error("--accessibility requires --scene")
    if args.scene and args.only not in ("ship", "events"):
        parser.error("--scene requires --only ship or --only events")
    if args.only == "events" and args.screens:
        parser.error("--only events runs a fixed set of local and organization interactions")
    args.output = args.output.resolve()
    args.desktop = args.desktop.resolve()
    settings_source = (ROOT / "ship/packages/ui-core/src/settings.ship").read_text()
    routes = {"home": "/home", "settings": "/settings"}
    for product in products():
        routes["product-" + product] = "/home?product=" + product
    for page in sorted((ROOT / "app/packages/desktop/src/routes").glob("*.tsx")):
        if re.fullmatch("[a-z0-9-]+", page.stem) and page.stem != "index":
            routes[page.stem] = "/" + page.stem
    sections = re.findall(r'SettingsSectionInfo \{ key: "([^"]*)"', settings_source)
    organization = {
        "org-dashboard": "/dashboard/ops",
        "org-costs": "/costs",
        "org-budget-actions": "/costs",
        "org-cost-sections": "/costs",
        "org-cost-saved-reports": "/costs",
        "org-savings": "/savings",
        "org-home": "/home",
        "org-chat-list": "/chat",
        "org-chat-empty": "/chat",
        "org-chat": "/chat?conversation=example",
    }
    tool_routes = {
        "org-tool-" + key: routes[key]
        for key in tool_keys()
        if key in routes and key not in ("costs","workflows")
    }
    tool_routes["org-tool-issues"] = "/posture"
    tool_routes["org-tool-account"] = "/accounts/example"
    tool_routes["org-tool-resource"] = "/resource/example/network?plugin=aws&type=vpc"
    tool_routes["org-tool-resource-options"] = "/resource/example/compute?plugin=aws&type=ec2-instance"
    tool_routes["org-tool-resource-job"] = "/resource/cluster/backup?plugin=kubernetes&type=k8s-cronjob"
    tool_routes["org-tool-widgets"] = "/dashboard/ops"
    tool_routes["org-tool-spend"] = "/dashboard/spend"
    tool_routes["org-tool-cards"] = "/dashboard/cards"
    tool_routes["org-tool-moment"] = "/moment?at=2026-12-15T10%3A00%3A00.000Z&window=60"
    organization.update(tool_routes)
    if args.tools:
        if not args.organization or args.only not in ("ship","electron","report") or args.screens:
            parser.error("--tools requires --organization, --only and no --screens")
        args.screens=list(tool_routes)
        if (args.only=="ship" and not args.scene) or (args.only=="electron" and not args.background):
            parser.error("Use a hidden session for the tool fixture")
    for section in sections:
        organization["settings-" + (section or "general")] = "/settings" + (
            "?section=" + section if section else ""
        )
    if args.organization:
        if args.only not in ("ship", "electron", "report"):
            parser.error("--organization requires --only ship, electron or report")
        routes = organization.copy()
        routes["roles-readonly"] = "/settings?section=roles"
        if args.scene or args.only == "electron":
            routes["workflow-cloud"] = "/workflows"
        routes["allocation-readonly"] = "/settings?section=tag-policy"
        if args.only == "ship":
            routes["allocation"] = "/settings?section=tag-policy"
            routes["account-tree"] = "/home?product=infrastructure"
    if args.scene and args.only == "events":
        routes = {
            "home": "/home", "access-review": "/access-review",
            "settings-team": "/settings?section=team", "settings-apps": "/settings?section=apps",
            "account-tree": "/home?product=infrastructure",
        }
    elif args.scene and not args.organization:
        routes["workflow-review"] = "/workflows"
    if args.screens:
        if not args.organization and (args.scene or args.only in ("electron", "report")) and "local-agents" in args.screens:
            routes["local-agents"] = "/agents"
        if args.organization and args.only in ("electron", "report"):
            routes["account-tree"] = "/home?product=infrastructure"
        if args.only == "report":
            if args.organization:
                routes["workflow-cloud"] = "/workflows?workflow=cloud-one"
                routes["allocation"] = "/settings?section=tag-policy"
            else:
                routes["workflow-starter"] = "/workflows"
        if args.scene or args.only in ("electron", "report"):
            routes["org-account-new" if args.organization else "account-new"] = "/home"
        if (args.scene or args.only in ("electron", "report")) and not args.organization:
            routes["workflow-pins"] = "/workflows"
        if args.scene and not args.organization:
            routes["workflow-starter"] = "/workflows"
        unknown = sorted(set(args.screens) - routes.keys())
        if unknown:
            parser.error("Unknown screens: " + ", ".join(unknown))
        routes = {key: routes[key] for key in args.screens}
    return args, routes, sections, organization, tool_routes


def electron(args, screens):
    desktop, out = args.desktop, args.output
    with tempfile.TemporaryDirectory() as profile:
        if "workflow-pins" in screens:
            seed_pins(Path(profile) / "pins.db")
        workflows = "workflows" in screens and args.only != "electron-events"
        isolated_local = workflows or "account-new" in screens or "local-agents" in screens
        build = desktop / (".parity-cloud" if args.organization else ".parity-local" if isolated_local else args.build)
        if isolated_local and not (build / "renderer").is_dir():
            raise RuntimeError("Build the isolated local renderer first with build-fixture.py --local")
        main = build / "main"
        if args.background:
            # Only the BrowserWindow constructor changes. Keep the real renderer,
            # preload and the original build intact, even if the replay fails.
            main = Path(profile) / "main"
            shutil.copytree(build / "main", main)
            (main.parent / "node_modules").symlink_to(desktop / "node_modules", target_is_directory=True)
            marker = 'titleBarStyle:"hiddenInset"'
            hits = [p for p in main.rglob("*.js") if marker in p.read_text()]
            if len(hits) != 1:
                raise RuntimeError("Cannot identify the desktop window in this build")
            chunk = hits[0]
            chunk.write_text(replace_once(chunk.read_text(), marker, "show:false,focusable:false," + marker))
        sp.run(
            [
                desktop
                / "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
                HERE / "capture-electron.cjs",
                *args.scroller_args,
            ],
            check=True,
            timeout=120 + len(screens) * 5,
            env={
                **os.environ,
                "HOME": profile,
                "PARITY_OUT": str(out),
                "PARITY_ROUTES": json.dumps(
                    {} if args.only == "electron-events" else screens
                ),
                "PARITY_EVENTS": (
                    "1"
                    if args.only in (None, "electron-events") and not args.screens and not workflows and "workflow-pins" not in screens
                    else "0"
                ),
                "PARITY_ORG": "1" if args.organization and "settings-apps" in screens else "0",
                "DESKTOP_BUILD": str(build),
                "PARITY_MAIN": str(main),
                "PARITY_BACKGROUND": "1" if args.background else "0",
            },
        )


def ship(args, routes, sections, tool_routes):
    capture = partial(capture_native, args, tool_routes)
    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)
        if not args.scene:
            sp.run(["swiftc", HERE / "drive.swift", "-o", tmp / "drive"], check=True)
        binary = fixture(tmp, args, routes)
        if not args.scene and args.only in (None, "events") and not args.screens:
            # The event fixture gets its own preferences and database.
            events_home = tmp / "events"
            events_home.mkdir()
            shutil.copy(tmp / "drive", events_home / "drive")
            capture(binary, events_home, "home", "/home")
            capture(binary, events_home, "apps", "/settings", "apps")
            capture(binary, events_home, "restore", "/settings", "apps")
            capture(
                binary, events_home, "account-tree", "/home?product=infrastructure", ""
            )
            if args.only == "events":
                return
        def cases():
            for key, route in routes.items():
                if args.only == "events" and key in ("home", "access-review"):
                    yield key, route, None
                elif args.organization or args.only == "events":
                    page, _, section = route.partition("?section=")
                    yield key, page, section
                    if args.scene and key == "settings-general":
                        yield "profile-avatar", "/settings", ""
                    if args.scene and key == "settings-agents":
                        yield "agents-linked", "/settings", "agents"
                    if args.scene and key == "settings-billing":
                        yield "billing-prepaid", "/settings", "billing"
                        yield "billing-monthly", "/settings", "billing"
                else:
                    yield key, route, None
                    if key == "workflows":
                        if "workflow-starter" not in routes:
                            yield "workflow-starter", "/workflows", None
                        if args.scene and "workflow-cloud" not in routes:
                            yield "workflow-cloud", "/workflows", ""
            if not args.screens and not args.organization and args.only != "events":
                for section in sections:
                    yield "settings-" + (section or "general"), "/settings", section

        # Every scene owns its profile. Discard the synthetic database and
        # intermediate frame immediately so large suites have bounded disk use.
        build = digest(binary) if args.scene else None
        failed = []
        for key, page, section in cases():
            print("Capturing", key, flush=True)
            try:
                with tempfile.TemporaryDirectory(dir=tmp) as sandbox:
                    profile = Path(sandbox) / key
                    profile.mkdir()
                    if not args.scene:
                        shutil.copy(tmp / "drive", profile / "drive")
                    if args.scene:
                        with ReplayLog(args.output, key, build).run() as record:
                            capture(binary, profile, key, page, section, record=record)
                    else:
                        capture(binary, profile, key, page, section)
            except Exception:
                if not args.keep_going:
                    raise
                failed.append(key)
                traceback.print_exc()
        if failed:
            raise SystemExit("Failed replays: " + ", ".join(failed))


def main(argv=None):
    args, routes, sections, organization, tool_routes = plan(argv)
    args.output.mkdir(parents=True, exist_ok=True)
    if args.only in (None, "electron", "electron-events"):
        # Separate the runtime-backed editor, seeded dashboard and normal
        # workspace. Scripted workflow replies only exist in .parity-local.
        if args.only == "electron-events":
            electron(args, {})
        else:
            normal = {k: v for k, v in routes.items() if k not in ("workflows", "workflow-pins", "local-agents")}
            if normal:
                electron(args, normal)
            for key in ("workflows", "workflow-pins", "local-agents"):
                if key in routes:
                    electron(args, {key: routes[key]})
    if args.only in (None, "ship", "events"):
        ship(args, routes, sections, tool_routes)
    if args.only in (None, "report"):
        report(args, routes, organization, tool_routes)


if __name__ == "__main__":
    main()
