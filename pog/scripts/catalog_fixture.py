"""Exercise catalog filters, sort direction and both ways of comparing."""
import time


def replay(command, snapshot, wait_ready):
    def check(step, expected):
        time.sleep(.6)
        for _ in range(3):
            command("settle")
        route, labels = snapshot("org-tool-price-catalog-" + step)
        assert route == "/price-catalog", route
        assert expected in labels, (step, labels[-16:])
        assert "Updating…" not in labels, step

    command("select,pc-provider,aws")
    wait_ready("field:pc-region", 5)
    command("select,pc-region,eu-west-2")
    command("input,pc-q,xlarge")
    command("input,pc-minVcpus,4")
    command("select,pc-gpu,required")
    command("select,pc-gpu-model,NVIDIA L4")
    command("click,608,439")
    check("filtered", "Specs ↓")
    command("click,1217,472")
    wait_ready("PriceCatalogPanel::comparisons", 8)
    check("reference", "Enter specs instead")
    command("click,594,287")
    wait_ready("field:pc-c-vcpus", 5)
    command("input,pc-c-vcpus,8")
    command("input,pc-c-gpus,1")
    command("input,pc-c-gpu-model,L4")
    check("compare", "Runners-up")
    command("click,299,176")
    wait_ready("field:pc-provider", 5)
    command("select,pc-area,europe")
    command("select,pc-rate,spot")
    command("click,608,439")
    check("sort", "Specs ↑")
