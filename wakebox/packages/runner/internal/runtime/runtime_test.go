package runtime

import (
	"strings"
	"testing"

	"github.com/infrawrench/wakebox-runner/internal/egress"
)

func TestOciAndFirecrackerSpecs(t *testing.T) {
	oci := NewOciBackend("docker")
	args := oci.BuildRunArgs(WakeRequest{
		AgentID:      "wb_demo",
		WakeEpoch:    2,
		VCPUs:        0.5,
		MemoryMiB:    2048,
		EgressPolicy: egress.PolicyPublicInternet,
		ProxyBaseURL: "https://proxy.wakebox.io",
		ProxyToken:   "wbt_wb_demo.2.999999.abcd",
	})
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "--tmpfs /run/secrets:rw,noexec,nosuid,size=16m") {
		t.Fatalf("missing tmpfs /run/secrets mount: %s", joined)
	}
	if !strings.Contains(joined, "--cap-drop ALL") {
		t.Fatalf("missing cap-drop ALL: %s", joined)
	}

	fc := NewFirecrackerBackend("/var/lib/wakebox/vmlinux", "/var/lib/wakebox/rootfs.ext4", "/nvme", []string{"104.21.10.20"})
	cfg, rules, err := fc.MachineConfig(WakeRequest{
		AgentID:      "wb_demo",
		WakeEpoch:    2,
		VCPUs:        1,
		MemoryMiB:    1024,
		EgressPolicy: egress.PolicyProxyOnly,
	})
	if err != nil {
		t.Fatalf("MachineConfig failed: %v", err)
	}
	if cfg["machine-config"] == nil || !strings.Contains(rules, "104.21.10.20") {
		t.Fatalf("unexpected firecracker config/rules")
	}
}
