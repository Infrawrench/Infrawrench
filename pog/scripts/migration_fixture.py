"""Native equivalents of migration-replay.cjs, using the actual AppKit controls."""

base = "/migration-estimates"
routes = {
    **dict.fromkeys(("new", "selected", "custom"), base),
    **dict.fromkeys(("detail", "terraform", "scenario", "rename", "delete"), base + "?estimate=move"),
    "mixed": base + "?estimate=set",
}


def replay(command, snapshot, wait_ready):
    def check(step, label):
        command("settle")
        route, labels = snapshot("org-tool-migration-estimates-" + step)
        assert route == routes[step], (step, route)
        assert any(label in item for item in labels), (step, labels[-18:])

    command("click,1196,108")
    wait_ready("NewEstimate::catalog", 5)
    wait_ready("NewEstimate::providers", 5)
    check("new", "Target provider")
    command("matches,migration-target,Choose a provider")
    command("select,migration-service,payments")
    command("select,migration-target,gcp")
    command("settle")
    command("select,migration-region,europe-west2")
    check("selected", "Region")
    command("matches,migration-region,London")
    command("matches,migration-name,Checkout API on Google Cloud")
    command("input,migration-name,Alternative")
    command("select,migration-target,azure")
    check("custom", "Estimate migration")
    command("matches,migration-name,Alternative")
    command("visible,migration-region,no")
    command("tab-from,migration-name")
    command("settle")
    command("key,enter")
    command("settle")
    command("visible,migration-name,no")
    command("click,335,192")
    wait_ready("EstimateDetail::result", 6)
    wait_ready("EstimateDetail::choices", 6)
    check("detail", "No equivalent on Google Cloud")
    command("click,925,107")
    wait_ready("Terraform::document", 6)
    check("terraform", "Copy HCL")
    command("key,escape")
    command("settle")
    command("click,1040,108")
    wait_ready("EstimateDialog::day", 6)
    check("scenario", "Migration date")
    command("key,escape")
    command("settle")
    command("click,1147,108")
    check("rename", "Rename estimate")
    command("matches,estimate-rename,Checkout in London")
    command("key,escape")
    command("settle")
    command("click,1226,108")
    check("delete", "Delete estimate")
    command("key,escape")
    command("settle")
    command("click,311,108")
    wait_ready("EstimateList::view", 6)
    command("settle")
    command("click,315,224")
    wait_ready("EstimateDetail::result", 6)
    check("mixed", "Mixed currencies")
