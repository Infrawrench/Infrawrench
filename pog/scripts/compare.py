"""Capture native desktop windows and compare saved baselines. See README.md for prerequisites."""

import argparse
from functools import partial
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import traceback

from comparison_inputs import HERE, desktop_routes, products, settings_sections, tool_keys
from comparison_report import report
from native_capture import capture as capture_native
from native_fixture import fixture
from replay_log import ReplayLog, digest


def plan(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--scrollbars", choices=["overlay", "always", "system"], default="overlay",
                        help="Per-process macOS scrollbar preference")
    parser.add_argument("--compiler", type=Path, default=Path.home() / "pog")
    parser.add_argument(
        "--only", choices=["pog", "report", "events"], default="pog"
    )
    parser.add_argument("--organization", action="store_true")
    parser.add_argument(
        "--scene",
        action="store_true",
        help="Render the GPUI scene and native field bitmaps inside the fixture",
    )
    parser.add_argument("--screens", nargs="+")
    parser.add_argument("--keep-going", action="store_true", help="Run independent hidden scenes after a replay failure and report all failures")
    parser.add_argument("--accessibility", action="store_true", help="Read roles, names and bounds in the isolated macOS scene")
    parser.add_argument("--tools",action="store_true",help="Capture signed-in desktop tool routes using shared synthetic data")
    args = parser.parse_args(argv)
    # The automatic style follows the last connected mouse or trackpad. Keep
    # fixture geometry deterministic without touching global defaults.
    style = {"overlay": "WhenScrolling", "always": "Always"}.get(args.scrollbars)
    args.scroller_args = ["-AppleShowScrollBars", style] if style else []
    if args.keep_going and not args.scene:
        parser.error("--keep-going requires --scene")
    if args.accessibility and not args.scene:
        parser.error("--accessibility requires --scene")
    if args.scene and args.only not in ("pog", "events"):
        parser.error("--scene requires --only pog or --only events")
    if args.only == "events" and args.screens:
        parser.error("--only events runs a fixed set of local and organization interactions")
    args.output = args.output.resolve()
    routes = {"home": "/home", "settings": "/settings"}
    for product in products():
        routes["product-" + product] = "/home?product=" + product
    routes.update((page, "/" + page) for page in desktop_routes())
    sections = settings_sections()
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
        if not args.organization or args.only not in ("pog", "report") or args.screens:
            parser.error("--tools requires --organization, --only and no --screens")
        args.screens=list(tool_routes)
        if args.only == "pog" and not args.scene:
            parser.error("Use a hidden session for the tool fixture")
    for section in sections:
        organization["settings-" + (section or "general")] = "/settings" + (
            "?section=" + section if section else ""
        )
    if args.organization:
        if args.only not in ("pog", "report"):
            parser.error("--organization requires --only pog or report")
        routes = organization.copy()
        routes["roles-readonly"] = "/settings?section=roles"
        if args.scene:
            routes["workflow-cloud"] = "/workflows"
        routes["allocation-readonly"] = "/settings?section=tag-policy"
        if args.only == "pog":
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
        if not args.organization and (args.scene or args.only == "report") and "local-agents" in args.screens:
            routes["local-agents"] = "/agents"
        if args.organization and args.only == "report":
            routes["account-tree"] = "/home?product=infrastructure"
        if args.only == "report":
            if args.organization:
                routes["workflow-cloud"] = "/workflows?workflow=cloud-one"
                routes["allocation"] = "/settings?section=tag-policy"
            else:
                routes["workflow-starter"] = "/workflows"
        if args.scene or args.only == "report":
            routes["org-account-new" if args.organization else "account-new"] = "/home"
        if (args.scene or args.only == "report") and not args.organization:
            routes["workflow-pins"] = "/workflows"
        if args.scene and not args.organization:
            routes["workflow-starter"] = "/workflows"
        unknown = sorted(set(args.screens) - routes.keys())
        if unknown:
            parser.error("Unknown screens: " + ", ".join(unknown))
        routes = {key: routes[key] for key in args.screens}
    return args, routes, sections, organization, tool_routes


def pog(args, routes, sections, tool_routes):
    capture = partial(capture_native, args, tool_routes)
    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)
        if not args.scene:
            sp.run(["swiftc", HERE / "drive.swift", "-o", tmp / "drive"], check=True)
        binary = fixture(tmp, args, routes)
        if not args.scene and args.only == "events" and not args.screens:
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
    if args.only in ("pog", "events"):
        pog(args, routes, sections, tool_routes)
    else:
        report(args, routes, organization, tool_routes)


if __name__ == "__main__":
    main()
