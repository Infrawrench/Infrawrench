package cgroup

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadCgroupV2AndComputeCpuPercent(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "cpu.stat"), []byte("usage_usec 2500000\nnr_throttled 7\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "memory.current"), []byte("536870912\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "memory.max"), []byte("1073741824\n"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "memory.events"), []byte("oom 1\noom_kill 0\n"), 0o644)

	curr, err := ReadFromDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if curr.ThrottledPeriods != 7 || curr.MemoryCurrent != 536870912 || curr.OomEvents != 1 {
		t.Fatalf("unexpected cgroup snapshot: %+v", curr)
	}

	prev := Snapshot{UsageUsec: 1_500_000}
	// 1.0 CPU-sec used over 5.0 wall-sec on a 0.25 vCPU quota -> 80% of quota
	pct := ComputeCpuPercent(prev, curr, 5.0, 0.25)
	if pct < 79.9 || pct > 80.1 {
		t.Fatalf("expected ~80%% CPU utilization, got %.2f%%", pct)
	}
}
