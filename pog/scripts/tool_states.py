"""Expected destinations of secondary interactions in both tool replays."""
from services_fixture import routes as services
from migration_fixture import routes as migration
from reports_fixture import routes as resources
from fanout_fixture import steps as fanout
from resource_fixture import steps as resource


def tool_states(routes):
    def same(name, steps):
        return dict.fromkeys(steps, routes["org-tool-" + name])

    def detail(name, query, steps):
        return dict.fromkeys(steps, routes["org-tool-" + name] + "?" + query)

    return {
        "org-tool-services": services,
        "org-tool-issues": same("issues", ["list", "choose", "jira", "project", "linear", "github", "permission", "cancelled"]),
        "org-tool-migration-estimates": migration,
        "org-tool-resource-reports": resources,
        "org-tool-resource-options": same("resource-options", ["overview","records","record","schedule","timing"]),
        "org-tool-resource-job": same("resource-job", ["job","watch","watch-editor"]),
        "org-tool-resource": same("resource", resource),
        "org-tool-ssh-fanout": same("ssh-fanout", fanout),
        "org-tool-graph": {
            **same("graph", ["ready", "selected", "escape", "explicit", "restored", "ungrouped",
                             "grouped", "stack", "expanded", "cleared", "regrouped", "picked"]),
            "open": "/resource/example/network?plugin=aws&type=vpc",
        },
        "org-tool-widgets": same("widgets", ["add", "create", "editor", "lower", "picker", "preview", "resized"]),
        "org-tool-cards": same("cards", ["add", "budget", "commitments", "kpi", "preview",
                                         "realized_savings", "report", "savings", "write"]),
        "org-tool-spend": same("spend", ["annotation", "budget", "drill", "edit", "lower", "period"]),
        "org-tool-cost-canvases": {
            **same("cost-canvases", ["prompt"]),
            **detail("cost-canvases", "canvas=board", ["assistant", "detail", "edit", "lower", "narrow", "place", "table-end"]),
        },
        "org-tool-cost-reports": {
            **same("cost-reports", ["move", "new", "place", "selected"]),
            **detail("cost-reports", "report=monthly", ["alert", "annotation", "detail", "export", "forecast", "lower", "schedule"]),
        },
        "org-tool-incidents": {**same("incidents", ["list","declare","public"]), **detail("incidents","incident=checkout",["detail","draft"])},
        "org-tool-probes": same("probes", ["list","chart","declare","edit","invalid","new","endpoint"]),
        "org-tool-status-pages": same("status-pages", ["list","edit","selected","order","new"]),
        "org-tool-metric-alerts": same("metric-alerts", ["rules","edit","incident","new","filter"]),
        "org-tool-slos": {**same("slos", ["list","new","latency","metric"]), **detail("slos","slo=availability",["detail","edit","freeze"])},
        "org-tool-query-monitors": same("query-monitors", ["list","edit","preview","new","invalid"]),
        "org-tool-wallboard": same("wallboard", ["tiles","incident","hold","failure","stale"]),
        "org-tool-logs": same("logs", ["empty","single","streams","search","split","saved","invalid","removed"]),
        "org-tool-runbooks": same("runbooks", ["list","expanded","edit","order","blank","new","invalid","runs","history"]),
        "org-tool-calendar": same("calendar", ["month","day","agenda","feeds","revoked","next","today"]),
        "org-tool-changes": same("changes", ["list","diff","preview","kind"]),
        "org-tool-moment": {
            **same("moment", ["list", "burst"]),
            "narrow": routes["org-tool-moment"].replace("&window=60", "&window=15"),
            "now": "/moment?window=15",
        },
        "org-tool-iac": same("iac", ["list","diff","filtered","selected","plan","upload"]),
        "org-tool-quotas": same("quotas", ["list","service","severity","risk","runway-risk","runway"]),
        "org-tool-dns": same("dns", ["list","dangling","owned","external","not-analysed","all"]),
        "org-tool-posture": same("posture", ["list","rotate","dismiss-leak","note","rotated","category","account","dismiss","reason","dismissed"]),
        "org-tool-expiring": same("expiring", ["list","latest","account","severity","soonest","kind"]),
        "org-tool-vulnerabilities": same("vulnerabilities", ["list","running","dismiss","global","dismissed","high","empty","live","fix","kev","account","service","search"]),
        "org-tool-compliance": same("compliance", ["list","gaps","evidence","excluded","unowned","detail","assigned","bottom","schedule","monthly","edit-schedule","quarter","custom","invalid"]),
        "org-tool-access-review": same("access-review", ["list","reason","typed","account","kind","principals","history","window"]),
        "org-tool-jit-access": {
            **same("jit-access", ["list","bottom","form","filled","pick","chosen","cancelled"]),
            **dict.fromkeys(["policies","new","target","requirements","edit"],"/settings?section=jit-access"),
        },
        "org-tool-offboarding": {
            **same("offboarding", ["list","typed","returned"]),
            **detail("offboarding","offboarding=off-1", ["detail","alias","bottom","transfer","member","both","rejected","reassign"]),
            **detail("offboarding","offboarding=off-2", ["completed"]),
        },
        "org-tool-backups": same("backups", ["gaps","rpo","orphan","coverage","policies","edit","new","invalid","selector","drills","record","blocked","history"]),
        "org-tool-delivery": same("delivery", ["report","dimension","filtered","changes","selected","failed","recoveries","settings","invalid","returned"]),
        "org-tool-environment-diff": {
            **same("environment-diff",["pick"]),
            **detail("environment-diff","a=prod",["first"]),
            **detail("environment-diff","a=other",["incompatible"]),
            **detail("environment-diff","a=prod&b=stage",["results","changes","identity","hidden","returned"]),
        },
        "org-tool-environments": same("environments", ["list","members","stamp","priced","limit","capture","preview","template","cancelled"]),
        "org-tool-env-files": same("env-files", ["blank","import","opened","described","scope","rename","download","resources","outputs","changed","commit","file","duplicate","new"]),
        "org-tool-ci": {
            **same("ci", ["values","variable","scope","access","connections","enabled","checked","discard","grant","runs","manual","invalid","clear"]),
            **detail("ci", "run=job-1", ["detail","zoom","expand","job"]),
        },
        "org-tool-agents": same("agents", ["list","defaults","t3","service","tailnet","policy","json","nibblets","scopes","unlinked","reconciled"]),
        "org-tool-account": same("account", ["inventory","rename","credentials","apps","check","remove"]),
        "org-tool-heartbeats": same("heartbeats", ["list","history","declare","edit","invalid","new"]),
        "org-tool-price-catalog": same("price-catalog", ["filtered", "reference", "compare", "sort"]),
        "org-tool-invoices": {
            **same("invoices", [
                "customer", "pricing", "edit", "customer-end", "raise", "assign",
                "profiles", "profile", "profile-end", "profile-edit", "spend", "selected", "preview",
            ]),
            **detail("invoices", "invoice=draft", ["draft"]),
            **detail("invoices", "invoice=issued", ["issued", "void"]),
            **detail("invoices", "invoice=sent", ["sent"]),
        },
        "org-tool-k8s-efficiency": {
            **same("k8s-efficiency", ["new", "filter"]),
            **detail("k8s-efficiency", "report=use", ["detail", "edit", "expanded", "usd"]),
        },
    }
