"""Compare completed captures and produce the offline HTML report."""

from datetime import datetime
import html
import json
import re
import time

from comparison_inputs import NOTIFICATIONS, PIN_EXAMPLE, app_shortcut_routes
from control_diff import match_controls
from comparison_coverage import coverage_section
import popup_comparison
import tool_differences
from visual_diff import compare_pixels
from replay_log import ReplayIndex


def report(args, routes, organization, tool_routes):
    out = args.output
    rows = []
    index = ReplayIndex(out)
    workflow_pairs = (
        "workflow-answered",
        "workflow-breakpoint",
        "workflow-canceled",
        "workflow-cron",
        "workflow-deleted",
        "workflow-editor",
        "workflow-error",
        "workflow-history-collapsed",
        "workflow-invalid-zone",
        "workflow-local-added",
        "workflow-local-invalid",
        "workflow-local-result",
        "workflow-metrics",
        "workflow-new",
        "workflow-older-logs",
        "workflow-paused",
        "workflow-preview",
        "workflow-question",
        "workflow-result",
        "workflow-resumed",
        "workflow-running",
        "workflow-saved",
        "workflow-scheduled",
        "workflow-search-empty",
        "workflow-search-match",
        "workflow-starter",
        "workflow-step",
    )
    pin_pairs = {
        "workflow-pins":"/workflows",
        "workflow-pins-dropped":"/workflows",
        "workflow-pin":"/dashboard/dashboard-home",
        "workflow-pin-run":"/dashboard/dashboard-home",
        "workflow-pin-open":"/workflows?workflow=" + PIN_EXAMPLE,
        "workflow-pin-removed":"/dashboard/dashboard-home",
    }
    secret_pairs = {
        "workflow-cloud-list": "Select or create a workflow.",
        "workflow-cloud": "API_TOKEN",
        "workflow-secret-invalid": "Secret names must be JavaScript identifiers",
        "workflow-secret-added": "stripe.apiKey",
        "workflow-secret-rotate": "Replacement value for stripe.apiKey",
        "workflow-secret-refused": "Name taken",
        "workflow-decision": "Run history",
        "workflow-cloud-result": "shown above",
        "workflow-cloud-logs": "No changes found",
        "workflow-repo-selected": "Signing secret",
        "workflow-git": "Signing secret",
        "workflow-budget": "goes over",
        "workflow-forecast": "month-end forecast",
    }
    account_steps = ("", "-plugins", "-no-matches", "-filtered", "-credentials", "-policy", "-region", "-scoped", "-template")
    account_pairs = [
        *("account-new" + step for step in (*account_steps, "-added", "-delete")),
        *("org-account-new" + step for step in (*account_steps, "-denied", "-added")),
    ]
    account_tree_pairs = {
        **dict.fromkeys(("account-tree", "account-expanded", "accounts-expanded", "account-empty", "accounts-closed"), "/home?product=infrastructure"),
        "account-detail": "/accounts/one",
        "account-resource": "/resource/one/r1",
    }
    dashboard_pairs = [
        "dashboard-" + state for state in (
            "palette", "actions", "no-actions", "no-results", "search", "palette-tab",
            "tabs", "sidebar-tab", "tabs-reordered", "tabs-pinned", "new", "created", "removed", "default", "personal", "starred", "share", "share-role", "delivery",
            "new-schedule", "month-end", "scheduled", "edit-schedule", "daily",
            "sent", "schedule-retained", "unscheduled", "rename", "renamed", "after-delete",
        )
    ]
    comparisons = routes.copy()

    def capture_kind(key):
        scene = out / (key + ".scene.png")
        window = out / (key + ".ship.png")
        return (
            "scene"
            if scene.exists()
            and (not window.exists() or scene.stat().st_mtime > window.stat().st_mtime)
            else "ship"
        )

    billing_pairs = [f"billing-{state}" for state in (
        "upgrade-error", "prepaid", "limit", "quantity", "capacity-error",
        "portal-error", "monthly-offer-error", "monthly", "manage-error",
    )]
    event_routes = dict([
        *organization.items(),
        *((state, "/settings?section=billing") for state in billing_pairs),
        *((key, "/home" if key in ("dashboard-tabs", "dashboard-tabs-reordered", "dashboard-after-delete") else "/dashboard/ops") for key in dashboard_pairs),
        *(
            (f"git-{state}", "/settings?section=git")
            for state in ("short", "claimed", "rename", "renamed", "public")
        ),
        ("git-upgrade", "/settings?section=billing"),
        *(
            (f"scope-{step}", "/settings?section=cost-visibility")
            for step in ("new", "role", "member", "key", "filter", "saved", "edit", "removed",
                         "targets", "retry", "retry-bottom", "combined")
        ),
        *(
            (f"agents-{step}", "/settings?section=agents")
            for step in ("linked", "edit", "limited")
        ),
        *(
            (f"freeze-{step}", "/settings?section=freezes")
            for step in ("new", "required", "filled", "scheduled", "ended", "deleted")
        ),
        ("ai-team", "/settings?section=ai-attribution"),
        *((f"hosting-{step}", "/settings?section=hosting") for step in ("usage", "bottom", "reset", "invalid", "saved")),
        ("notifications-digest", "/settings?section=paging"),
        ("notifications-changes", "/changes"),
        ("email-domain-added", "/settings?section=paging"),
        *(
            (f"notifications-{key}", "/settings?section=paging")
            for key in NOTIFICATIONS
        ),
        *((f"off-{i}", "/settings?section=apps") for i in range(6)),
        ("home-disabled", "/home"),
        ("settings-enabled", "/settings?section=apps"),
        ("apps-restored", "/settings?section=apps"),
        *((key + "-end", "/settings?section=apps")
          for key in ("settings-enabled", *(f"off-{i}" for i in range(6)), "apps-restored")),
        *app_shortcut_routes(),
        *((f"settings-api-keys-{step}", "/settings?section=api-keys") for step in ("create", "filter", "validation")),
        *((f"settings-ssh-keys-{step}", "/settings?section=ssh-keys") for step in ("import", "generate", "lend")),
        *((f"settings-{section}-edited", "/settings?section=" + section) for section in ("jira", "linear", "github-issues")),
        *((f"settings-cost-centres-{step}", "/settings?section=cost-centres") for step in ("draft", "added", "rename")),
        *((f"settings-virtual-tags-{step}", "/settings?section=virtual-tags") for step in ("new", "draft", "reordered", "removed")),
        *((f"settings-cost-exports-{step}", "/settings?section=cost-exports") for step in ("new", "focus", "bucket", "https")),
        *((f"settings-billing-rules-{step}", "/settings?section=billing-rules") for step in ("invalid", "tiers", "tier-added", "expression", "reference")),
        ("settings-custom-cost-sources-draft", "/settings?section=custom-cost-sources"),
        ("settings-bastions-draft", "/settings?section=bastions"),
        ("settings-session-recordings-filtered", "/settings?section=session-recordings"),
        ("settings-audit-log-filtered", "/settings?section=audit-log"),
        ("settings-ssh-host-keys-revoke", "/settings?section=ssh-host-keys"),
        *((f"settings-access-requests-{step}", "/settings?section=access-requests") for step in ("form", "draft", "requested", "withdrawn", "approved", "revoked", "denied")),
        *((f"settings-on-call-{step}", "/settings?section=on-call") for step in ("invalid", "draft", "created", "edited", "shifts", "cover", "covered", "cancelled", "deleted")),
        *((f"settings-credential-hygiene-{step}", "/settings?section=credential-hygiene") for step in ("30d", "180d", "365d")),
        ("approvals-empty", "/settings?section=approvals"),
        ("settings-pr-checks-refreshed", "/settings?section=pr-checks"),
        ("team-to-apps", "/settings?section=apps"),
        ("settings-back", "/settings?section=team"),
        *(
            (f"config-{step}", "/settings?section=config")
            for step in ("error", "input", "preview", "applied")
        ),
        *((f"currency-{step}", "/settings?section=currency") for step in
          ("automatic", "rates", "range", "added", "edit", "error", "moved", "removed", "preview", "imported")),
        *((f"tag-{step}", "/settings?section=tag-policy") for step in
          ("dragged", "restored", "add", "error", "saved", "resaved")),
        *(
            (key, "/settings?section=tag-policy")
            for key in ("allocation", "allocation-readonly", "allocation-swapped", "allocation-keys", "allocation-selected", "allocation-match",
                        "allocation-added", "allocation-removed")
        ),
        ("tag-keys-hidden", "/settings?section=tag-keys"),
        ("ai-source", "/settings?section=ai-attribution"),
        ("ai-proxy", "/settings?section=ai-attribution"),
        ("ai-proxy-ready", "/settings?section=ai-attribution"),
        ("ai-slug", "/settings?section=ai-attribution"),
        ("ai-dimension", "/settings?section=ai-attribution"),
        ("settings-team-draft", "/settings?section=team"),
        ("settings-roles-draft", "/settings?section=roles"),
        ("role-new", "/settings?section=roles"),
        ("role-edit", "/settings?section=roles"),
        ("role-cancelled", "/settings?section=roles"),
        ("roles-readonly", "/settings?section=roles"),
        ("profile-apps", "/settings?section=apps"),
        ("profile-error", "/settings"),
        ("profile-retry", "/settings"),
        ("profile-saved", "/settings"),
        ("profile-email", "/settings"),
        ("profile-confirmation", "/settings"),
        ("profile-avatar", "/settings"),
        ("profile-security", "/settings"),
        ("profile-delete", "/settings"),
        ("profile-enroll", "/settings"),
        ("chat-archived", "/chat"),
        ("chat-created", "/chat?conversation=created"),
        ("chat-default", "/chat?conversation=created"),
        ("chat-switched", "/chat?conversation=created"),
        ("chat-all", "/chat"),
        ("chat-closed", "/chat?conversation=created"),
        *(
            (name, "/chat?conversation=example")
            for name in ("chat-partial", "chat-streamed", "chat-top", "chat-poem")
        ),
        *((f"local-costs-{state}", "/costs") for state in
          ("retry", "alerts", "savings", "commitments", "network", "carbon", "allocation", "budget")),
        *((f"org-cost-sections-{state}", "/costs") for state in
          ("carbon", "carbon-details", "network", "commitments", "alerts", "savings",
           "savings-filter", "savings-save", "savings-draft", "savings-list", "savings-selected",
           "savings-note", "savings-note-draft", "savings-complete", "savings-tag", "allocation")),
        *((f"org-cost-saved-reports-{state}", "/costs") for state in
          ("network", "network-cost", "network-bytes", "network-edit", "network-footer", "network-filter",
           "commitments", "coverage", "savings", "hidden", "commitment-edit", "commitment-filter")),
        ("new-budget", "/costs"),
        *(
            (f"budget-{state}", "/costs")
            for state in (
                "usage", "cadence", "periods", "bottom", "query", "query-error",
                "query-valid", "query-rows", "query-options", "filter-saved",
                "preview", "added", "threshold-menu", "name-filter", "action-saved",
                "threshold", "forecast", "domain-error", "member", "recipients", "filter-picker", "filter-applied",
            )
        ),
        ("budget-closed", "/costs"),
        ("review-180", "/access-review"),
        *pin_pairs.items(),
        ("local-agents", "/agents"),
        *((f"local-agents-{step}", "/agents") for step in ("start", "ready", "cancelled", "empty")),
        *((name, "/home?product=infrastructure" if name == "account-new-delete" else "/home") for name in account_pairs),
        *account_tree_pairs.items(),
        *((name, "/workflows") for name in workflow_pairs),
        *((name, "/workflows" if name == "workflow-cloud-list" else "/workflows?workflow=cloud-one")
          for name in secret_pairs),
        ("selection", "/home"),
        ("caret", "/home"),
        ("drag-selection", "/home"),
        ("cleared", "/home"),
        ("opened-infrastructure", "/home?product=infrastructure"),
        ("palette", "/home?product=infrastructure"),
        ("palette-search", "/home?product=infrastructure"),
        ("palette-result", "/logs"),
    ])
    all_states = not args.screens and not args.organization
    for key, route in event_routes.items():
        source = index.frames.get(key)
        if not all_states:
            if source and source["case"] not in routes:
                continue
            if not source and route not in routes.values():
                continue
        if (out / (key + ".electron.json")).exists() and (
            out / (key + "." + capture_kind(key) + ".png")
        ).exists():
            comparisons[key] = route
    from tool_states import tool_states
    for base, steps in tool_states(tool_routes).items():
        if base not in comparisons:
            continue
        for step, route in steps.items():
            comparison = base + "-" + step
            has_ref = (out / (comparison + ".electron.json")).exists()
            has_scene = (out / (comparison + ".scene.png")).exists()
            if has_ref and has_scene:
                comparisons[comparison] = route
            elif args.tools or has_ref or has_scene:
                raise RuntimeError(f"Missing {comparison} replay. Capture both sides before comparing.")
    for key, route in comparisons.items():
        files = [
            out / (key + "." + suffix + ".png")
            for suffix in ("electron", capture_kind(key))
        ]
        if not all(f.exists() for f in files):
            raise RuntimeError("Missing capture for " + key)
        meta = json.loads((out / (key + ".electron.json")).read_text())
        expected = "/costs" if route == "/savings" else route
        gap = None
        tree = out / (key + ".accessibility.json")
        controls = None
        if "controls" in meta and capture_kind(key) == "scene" and tree.is_file() and tree.stat().st_mtime >= files[1].stat().st_mtime:
            controls = match_controls(key, meta, json.loads(tree.read_text()))
        if key.startswith("org-tool-"):
            path = out / (key + ".ship.json")
            if not path.exists():
                raise RuntimeError(f"Rerun {key} with --scene to record tool requests")
            gap = tool_differences.compare(meta, json.loads(path.read_text()))
        reference_route = meta["route"]
        if key in workflow_pairs and re.fullmatch(
            r"#/workflows[?]workflow=[0-9a-f-]{36}", reference_route
        ):
            reference_route = "#/workflows"
        invalid = (
            reference_route != "#" + expected
            or (key in secret_pairs and secret_pairs[key] not in meta["text"])
            or (gap is not None and gap["referenceError"])
            or "Not authenticated to Infrawrench Cloud" in meta["text"]
            or not meta["text"].strip()
            or "Something went wrong!" in meta["text"]
            or "Cannot read properties of undefined" in meta["text"]
            or meta["text"].strip().endswith("Loading…")
        )
        scores = compare_pixels(*files, out / (key + ".diff.png"))
        replay = index.lookup(key, files[1]) if capture_kind(key) == "scene" else None
        valid_replay = replay is None or replay["status"] == "complete"
        if invalid or not valid_replay:
            scores = dict.fromkeys(scores)

        rows.append(
            dict(
                screen=key,
                requested=route,
                destination=expected,
                capture=capture_kind(key),
                captured=[
                    time.strftime("%Y-%m-%d %H:%M", time.localtime(f.stat().st_mtime))
                    for f in files
                ],
                organization=gap is not None or key in secret_pairs or key in dashboard_pairs or key in organization or key in account_tree_pairs
                or key.startswith(
                    (
                        "org-account-new",
                        "org-cost-sections-",
                        "org-cost-saved-reports-",
                        "billing-",
                        "apps-restored",
                        "app-open-",
                        "app-gear-",
                        "settings-",
                        "off-",
                        "notifications-",
                        "budget-",
                        "config-",
                        "allocation",
                        "tag-keys-",
                        "git-",
                        "currency-",
                        "scope-",
                        "agents-",
                        "freeze-",
                        "ai-",
                    )
                )
                or key.startswith("hosting-")
                or key
                in (
                    "tag-dragged",
                    "tag-restored",
                    "tag-add",
                    "tag-error",
                    "tag-saved",
                    "tag-resaved",
                    "ai-source",
                    "ai-proxy",
                    "ai-dimension",
                    "profile-avatar",
                    "chat-closed",
                    "chat-switched",
                    "chat-all",
                    "chat-created",
                    "chat-archived",
                    "chat-default",
                    "chat-partial",
                    "chat-streamed",
                    "chat-top",
                    "chat-poem",
                    "email-domain-added",
                    "profile-email",
                    "profile-apps",
                    "profile-error",
                    "profile-retry",
                    "profile-saved",
                    "profile-confirmation",
                    "role-new",
                    "role-edit",
                    "role-cancelled",
                    "roles-readonly",
                    "new-budget",
                    "budget-closed",
                    "home-disabled",
                    "settings-back",
                    "team-to-apps",
                ),
                serviceError="Not authenticated to Infrawrench Cloud" in meta["text"] or bool(gap and gap["referenceError"]),
                diagnostics=gap,
                controls=controls,
                referenceValid=not invalid,
                replay=replay,
                scored=not invalid and valid_replay,
                **scores,
            )
        )
    rows.sort(key=lambda r: (not r["scored"], -(r["content"] or 0)))
    (out / "comparison.json").write_text(json.dumps(rows, indent=2))
    page = """<!doctype html><meta charset=utf-8><title>Desktop comparison</title>
    <style>body{font:15px system-ui;background:#19191c;color:white;margin:2rem}img{width:33.3%}a{color:inherit}h2{margin-top:2em}figure{display:inline-block;width:33.3%;margin:0 0 12px;vertical-align:top}figure img{width:100%}figcaption{color:#b8bac4;font-size:12px}</style>
    <h1>Desktop comparison</h1>Electron · Ship GPUI · Difference amplified 4×
    <p>After converting embedded color profiles to sRGB, the scores show the percentage of pixels with weighted absolute RGB difference ≥16 of 255. The title bar is excluded. Inspect images before drawing conclusions.</p>"""
    valid = sum(r["scored"] for r in rows)
    traffic = [r["diagnostics"] for r in rows if r["diagnostics"]]
    changes = sum(bool(g["missingRequests"] or g["extraRequests"] or g["differentRoute"] or g["shipError"]) for g in traffic)
    measured = sum(bool(r["controls"]) for r in rows)
    page += (f"<p>{valid} scored pairs · {len(rows)-valid} excluded · {sum(r['organization'] for r in rows)} organization fixture pairs</p>"
             f"<p>{len(traffic)} tool states checked · {changes} with route, request or service differences · {measured} native accessibility snapshots</p>"
             "<p>Each row uses the latest available pair. Capture dates can differ. The pixel score measures visual differences only.</p>")
    if all_states:
        page += coverage_section(out, rows)
    page += popup_comparison.section(out)
    pending = [case for case, entry in index.cases.items() if entry["status"] != "complete"]
    if pending:
        page += "<p><strong>Incomplete replays</strong> " + html.escape(", ".join(pending)) + "</p>"
    page += """
    <style>nav{position:sticky;top:0;background:#19191cf7;padding:.8rem 0;display:flex;gap:1rem;align-items:center}
    input,select{font:inherit;padding:.5rem;border-radius:.4rem;border:1px solid #444;background:#303036;color:white}
    h2{scroll-margin-top:5rem}small{color:#bdbdc5;font-size:14px;font-weight:400}
    .inventory{columns:20em;line-height:1.65;max-height:25em;overflow:auto;column-fill:balance}
    section summary{cursor:pointer;padding-block:.35rem}
    strong{color:#ffd296}article{padding-bottom:1rem}article img{vertical-align:top}</style>
    <nav><input id="search" type="search" placeholder="Find a screen" aria-label="Find a screen">
    <select aria-label="Filter captures" id="scope"><option value="">All pairs</option><option value="org">Simulated organization</option><option value="local">Local</option><option value="tools">Tool replay</option><option value="gaps">Request or route differences</option><option value="accessibility">Native accessibility</option><option value="missing-controls">Unmatched controls</option><option value="unnamed-controls">Unnamed controls</option><option value="disabled-controls">Disabled or unreachable</option><option value="no-replay">No native replay</option><option value="invalid">Excluded</option></select>
    <label><input type="checkbox" id="overlay"> Overlay</label>
    <input type="range" id="opacity" aria-label="Ship opacity" min="0" max="100" value="50" hidden>
    <a href="#interactions">Interaction sequences</a></nav>
    <style>nav{z-index:1;flex-wrap:wrap}
    body.overlay .frames{display:grid;max-width:1280px}
    body.overlay .frames a{grid-area:1/1}
    body.overlay .frames img{width:100%}
    body.overlay .frames a:nth-child(2){opacity:var(--ship-opacity,.5)}
    body.overlay .frames a:last-child{display:none}</style>
    <script>
    const query=document.getElementById('search'), scope=document.getElementById('scope');
    function filterRows(){
      for (const row of document.querySelectorAll('article'))
        row.hidden = !row.id.includes(query.value.trim().toLowerCase().replaceAll(" ","-")) || !row.className.includes(scope.value)
    }
    query.oninput=scope.onchange=filterRows;
    const overlay=document.getElementById('overlay'), slider=document.getElementById('opacity');
    overlay.onchange=()=>{
      slider.hidden=!overlay.checked;
      document.body.classList.toggle('overlay',overlay.checked);
    };
    slider.oninput=()=>document.body.style.setProperty('--ship-opacity',slider.value/100);
    overlay.onchange();
    slider.oninput();
    </script>"""
    for row in rows:
        key = html.escape(row["screen"])
        scope = "org" if row["organization"] else "local"
        gap = row["diagnostics"]
        status = "" if row["scored"] else " invalid"
        if row["controls"]:
            status += " accessibility"
            if row["controls"]["unmatched"] or row["controls"]["additional"]:
                status += " missing-controls"
            if row["controls"]["unnamed"]:
                status += " unnamed-controls"
            if row["controls"]["disabled"] or row["controls"]["unreachable"]:
                status += " disabled-controls"
        if not row["replay"]:
            status += " no-replay"
        if gap:
            status += " tools"
            if gap["missingRequests"] or gap["extraRequests"] or gap["differentRoute"] or gap["shipError"]:
                status += " gaps"
        label = "Simulated organization" if row["organization"] else "Local"
        page += f'<article id="{key}" class="{scope}{status}"><h2><a href="#{key}">{key}</a> <small>{label} · <a href="{key}.electron.json">Electron controls</a>{popup_comparison.links(out, key)}</small></h2>'
        if gap:
            if gap["shipError"]:
                page += "<strong>Ship displays a service error.</strong>"
            page += tool_differences.details(gap)
        if checks := row["controls"]:
            page += (f'<details><summary>{checks["matched"]} of {checks["expected"]} reference controls matched by name · '
                     f'{len(checks["unnamed"])} unnamed native controls · {len(checks["unreachable"])} unreachable · {len(checks["displaced"])} layout differences</summary>'
                     f'<a href="{key}.accessibility.json">Native roles and bounds</a>'
                     '<p>Matches use the closest control with the same normalized name. Missing names, native menu items and covered controls can affect these counts. '
                     'Offsets measure changes in center, width or height over three logical pixels.</p>')
            for group in ("unmatched", "additional", "unnamed", "unreachable", "disabled", "displaced", "structure"):
                if checks[group]:
                    values = html.escape(json.dumps(checks[group], ensure_ascii=False, indent=2))
                    page += f"<h4>{group.title()}</h4><pre style='max-height:18em;overflow:auto'>{values}</pre>"
            page += "</details>"
        if key in dashboard_pairs or key == "org-dashboard":
            page += "<p>Both apps use the same synthetic dashboard. All delivery and export requests stay in the fixture. The native replay also verifies saved grants, PDF bytes and schedule payloads.</p>"
        if key in account_pairs:
            page += "<p>These captures use synthetic form data. Ship saves to a disposable vault or a simulated organization. Electron keeps the account in memory.</p>"
        if key == "account-new-delete":
            page += "<p>Both replays check that deletion requires the exact account name, then cancel and verify the account remains.</p>"
        if key in account_tree_pairs:
            page += "<p>Both renderers load the same two accounts and workspace. The arrows expand independently. Clicking a name opens its account or resource.</p>"
        if key == "chat-closed":
            page += "<p>Archiving the last open chat closes the last tab. Electron keeps the conversation URL while showing the empty workspace.</p>"
        if key in secret_pairs and key != "workflow-cloud-list":
            page += "<p>Both use a simulated organization. Electron compresses the editor above run history. Ship keeps the source visible.</p>"
        if key in workflow_pairs:
            page += "<p>Fresh local profiles. Electron loads Monaco with scripted in-memory host replies. Ship runs the synthetic programs in its local runner.</p>"
        if row["requested"] != row["destination"]:
            page += f'<p>Expected redirect from {html.escape(row["requested"])} to {html.escape(row["destination"])}</p>'
        if replay := row["replay"]:
            case = html.escape(replay["case"])
            if replay["status"] != "complete":
                page += f'<strong>Native replay {case} is {html.escape(replay["status"])}. Excluded from scores.</strong>'
            else:
                events = sum(replay["actions"].values())
                page += f'<p><a href="{case}.replay.json">Native replay</a> · {events} input events · {html.escape(replay["route"])}</p>'
        if row["serviceError"]:
            page += "<strong>Electron displays a cloud service error. Compare the layout only.</strong>"
        if not row["referenceValid"]:
            page += (
                "<strong>Reference error or redirect. Excluded from scores.</strong>"
            )
        if row["scored"]:
            page += f'<p>Content {row["content"]}% · Sidebar {row["sidebar"]}% · Tabs {row["tabs"]}%</p>'
        if row["capture"] == "scene":
            page += "<p>Fixture render with native field bitmaps. System window chrome and caret are excluded.</p>"
        page += f'<p><small>Electron {row["captured"][0]} · Ship {row["captured"][1]}</small></p><div class="frames">'
        for suffix in ("electron", row["capture"], "diff"):
            file = f"{key}.{suffix}.png"
            page += (
                f'<a href="{file}"><img loading=lazy alt="{suffix}" src="{file}"></a>'
            )
        page += "</div></article>"
    page += '<h2 id="interactions">Interaction sequences</h2>'
    if "org-tool-graph-selected" in comparisons:
        page += "<h3>Dependency graph</h3><p>Choose a resource, clear it with Escape, filter by provenance, expand a group, regroup and open the resource.</p>"
        page += " · ".join(f'<a href="#{name}">{name.removeprefix("org-tool-graph-")}</a>' for name in comparisons if name.startswith("org-tool-graph-"))
    for title, keys in [
        ("Pin a workflow, run it, open the editor and unpin", list(pin_pairs)),
        ("Add account and retry after organization denial", account_pairs),
        (
            "Ship workflow editor, schedules and runs",
            [
                "workflow-editor",
                "workflow-starter",
                "workflow-local-invalid",
                "workflow-local-added",
                "workflow-local-result",
                "workflow-local-confirm",
                "workflow-search-empty",
                "workflow-search-match",
                "workflow-selection",
                "workflow-trigger-menu",
                "workflow-cron",
                "workflow-cron-selection",
                "workflow-presets",
                "workflow-invalid-zone",
                "workflow-preview",
                "workflow-metrics",
                "workflow-saved",
                "workflow-scheduled",
                "workflow-result",
                "workflow-error",
                "workflow-older-logs",
                "workflow-history-collapsed",
                "workflow-check",
                "workflow-breakpoint",
                "workflow-paused",
                "workflow-step",
                "workflow-resumed",
                "workflow-question",
                "workflow-answered",
                "workflow-review-network",
                "workflow-review-provider",
                "workflow-running",
                "workflow-canceled",
                "workflow-new",
                "workflow-confirm",
                "workflow-deleted",
                "workflow-cloud-list",
                "workflow-cloud",
                "workflow-secret-invalid",
                "workflow-secret-refused",
                "workflow-secret-added",
                "workflow-secret-rotate",
                "workflow-secret-confirm",
                "workflow-decision",
                "workflow-cloud-result",
                "workflow-cloud-logs",
                "workflow-cloud-menu",
                "workflow-repos",
                "workflow-repo-selected",
                "workflow-git",
                "workflow-signing-remove",
                "workflow-budget",
                "workflow-budgets",
                "workflow-forecast",
            ],
        ),
        ("Expand accounts and open a resource", list(account_tree_pairs)),
        (
            "Configuration export and import",
            [
                "settings-config",
                "config-error",
                "config-input",
                "config-preview",
                "config-applied",
            ],
        ),
        (
            "Git namespace and visibility",
            [
                "settings-git",
                "git-short",
                "git-claimed",
                "git-rename",
                "git-renamed",
                "git-options",
                "git-public",
                "git-upgrade",
            ],
        ),
        (
            "Local agent lifecycle",
            ["local-agents", "local-agents-start", "local-agents-trust", "local-agents-transfer",
             "local-agents-ready", "local-agents-delete", "local-agents-cancelled", "local-agents-empty"],
        ),
        (
            "Agent provider selection",
            ["agents-linked", "agents-edit", "agents-limited"],
        ),
        (
            "Change freeze lifecycle",
            [
                "freeze-new",
                "freeze-required",
                "freeze-filled",
                "freeze-scheduled",
                "freeze-ended",
                "freeze-deleted",
            ],
        ),
        (
            "Chat history, archive and model selection",
            [
                "org-chat-list", "chat-archived", "chat-models", "chat-created",
                "chat-switched", "chat-all", "org-chat-empty", "chat-default", "chat-closed",
            ],
        ),
        (
            "Streaming Markdown",
            ["org-chat", "chat-partial", "chat-streamed", "chat-poem", "chat-top"],
        ),
        ("Profile picture", ["settings-general", "profile-avatar"]),
        ("AI request-log source", ["ai-source", "ai-options", "ai-proxy", "ai-proxy-ready"]),
        ("AI attribution presets", ["ai-dimension", "ai-slug", "ai-team"]),
        (
            "Cost visibility",
            [
                "settings-cost-visibility",
                "scope-new",
                "scope-role",
                "scope-member",
                "scope-key",
                "scope-filter",
                "scope-saved",
                "scope-edit",
                "scope-removed",
                "scope-targets", "scope-retry", "scope-retry-bottom", "scope-combined",
            ],
        ),
        (
            "Tag policy and cost allocation",
            ["settings-tag-policy", "tag-add", "tag-error", "tag-saved", "tag-resaved", "allocation", "allocation-swapped",
             "allocation-keys", "allocation-selected", "allocation-match", "allocation-added",
             "allocation-removed", "allocation-readonly"],
        ),
        ("Currency and rate import", ["settings-currency", "currency-automatic", "currency-rates", "currency-range",
                                       "currency-added", "currency-edit", "currency-error", "currency-moved",
                                       "currency-confirm", "currency-removed", "currency-preview", "currency-imported"]),
        ("Scrollbar drag and return", ["settings-tag-policy", "tag-dragged", "tag-restored"]),
        ("Tag key preferences", ["settings-tag-keys", "tag-keys-hidden"]),
        ("Budget scope and saved filters", [
            "budget-query", "budget-query-error", "budget-query-valid", "budget-query-rows",
            "budget-query-options", "budget-name-input", "budget-filter-saved",
            "budget-filter-picker", "budget-filter-applied",
        ]),
        ("Virtual tag rule order and removal", ["settings-virtual-tags-draft", "settings-virtual-tags-reordered", "settings-virtual-tags-removed"]),
        ("Export destinations", ["settings-cost-exports-new", "settings-cost-exports-focus", "settings-cost-exports-bucket", "settings-cost-exports-https"]),
        ("Billing rule adjustments", [f"settings-billing-rules-{step}" for step in (
            "invalid", "tiers", "tier-added", "expression", "reference",
        )]),
        ("Budget recipient, threshold and filter actions", [
            "budget-preview", "budget-added", "budget-threshold-menu", "budget-name-filter", "budget-action-saved",
        ]),
        ("Budget thresholds and recipients", ["budget-bottom", "budget-threshold", "budget-forecast", "budget-domain-error", "budget-member", "budget-recipients"]),
        ("Saved network reports", [f"org-cost-saved-reports-{state}" for state in (
            "network", "network-cost", "network-bytes", "network-edit", "network-footer", "network-filter",
        )]),
        ("Saved commitment reports", [f"org-cost-saved-reports-{state}" for state in (
            "commitments", "coverage", "savings", "hidden", "commitment-edit", "commitment-filter",
        )]),
        ("Billing plans and payment actions", billing_pairs),
        ("Alerts and change history", ["notifications-alerts", "notifications-digest", "notifications-changes"]),
        ("Email domain settings", ["notifications-email", "email-domain-added"]),
        ("Approval decision", ["settings-approvals", "approvals-empty"]),
        ("Read-only roles", ["roles-readonly"]),
        ("Role deletion confirmation", ["role-delete", "role-cancelled"]),
        (
            "Email change in the test organization",
            ["profile-saved", "profile-email", "profile-confirmation"],
        ),
        ("Issue tracker drafts and PR checks", [
            "settings-jira-edited", "settings-linear-edited",
            "settings-github-issues-edited", "settings-pr-checks-refreshed",
        ]),
        ("Profile recovery", ["profile-apps", "profile-error", "profile-retry"]),
        ("Hosting limits and usage", ["settings-hosting", "hosting-usage", "hosting-invalid", "hosting-saved"]),
        ("Hosting input checks", ["hosting-bottom", "hosting-reset"]),
        (
            "Ship input and navigation checks",
            [
                "selection",
                "caret",
                "drag-selection",
                "cleared",
                "opened-infrastructure",
                "palette",
                "palette-search",
                "palette-result",
            ],
        ),
        (
            "App settings at the end of the navigation list",
            ["settings-enabled-end", *(f"off-{i}-end" for i in range(6)), "apps-restored-end"],
        ),
        (
            "Sidebar disclosures and settings shortcuts",
            [key for key, _ in app_shortcut_routes()],
        ),
        (
            "Ship app switches with a simulated organization",
            ["apps", "settings-enabled"]
            + ["off-" + str(n) for n in range(6)]
            + ["settings-disabled", "home-disabled", "restore", "apps-restored"],
        ),
        (
            "Settings in the test organization",
            sorted(
                f.name.split(".")[0]
                for f in out.glob("settings-*.ship.png")
                if f.stem not in ("settings-enabled.ship", "settings-disabled.ship")
            ),
        ),
    ]:
        page += f"<h2>{title}</h2>"
        for key in keys:
            file = key + "." + capture_kind(key) + ".png"
            if (out / file).exists():
                stamp = datetime.fromtimestamp((out / file).stat().st_mtime)
                kind = "native window" if capture_kind(key) == "ship" else "scene"
                popup = popup_comparison.links(out, key)
                page += (
                    f'<figure><a href="{file}"><img loading=lazy alt="{key}" src="{file}"></a>'
                    f"<figcaption>{key} · {kind} · {stamp:%Y-%m-%d %H:%M}{popup}</figcaption></figure>"
                )
    (out / "index.html").write_text(page)
