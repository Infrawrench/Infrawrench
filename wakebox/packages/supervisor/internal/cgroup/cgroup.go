// Package cgroup reads Linux cgroup v2 CPU and memory metrics for Wakebox's
// real-time high-CPU, memory-pressure, and OOM alerting pipeline.
package cgroup

import (
	"bufio"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Snapshot struct {
	UsageUsec        uint64 `json:"usageUsec"`
	ThrottledPeriods uint64 `json:"throttledPeriods"`
	MemoryCurrent    uint64 `json:"memoryCurrent"`
	MemoryMax        uint64 `json:"memoryMax"`
	OomEvents        uint64 `json:"oomEvents"`
	OomKillEvents    uint64 `json:"oomKillEvents"`
}

func parseKVFile(path string) (map[string]uint64, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	out := make(map[string]uint64)
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		if v, err := strconv.ParseUint(fields[1], 10, 64); err == nil {
			out[fields[0]] = v
		}
	}
	return out, scanner.Err()
}

func parseSingleUint(path string) uint64 {
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	text := strings.TrimSpace(string(raw))
	if text == "max" || text == "" {
		return 0
	}
	v, err := strconv.ParseUint(text, 10, 64)
	if err != nil {
		return 0
	}
	return v
}

// ReadFromDir reads cgroup v2 metrics from root (usually `/sys/fs/cgroup`).
func ReadFromDir(root string) (Snapshot, error) {
	var snap Snapshot
	if cpuStats, err := parseKVFile(filepath.Join(root, "cpu.stat")); err == nil {
		snap.UsageUsec = cpuStats["usage_usec"]
		snap.ThrottledPeriods = cpuStats["nr_throttled"]
	}
	snap.MemoryCurrent = parseSingleUint(filepath.Join(root, "memory.current"))
	snap.MemoryMax = parseSingleUint(filepath.Join(root, "memory.max"))
	if memEvents, err := parseKVFile(filepath.Join(root, "memory.events")); err == nil {
		snap.OomEvents = memEvents["oom"]
		snap.OomKillEvents = memEvents["oom_kill"]
	}
	return snap, nil
}

// ComputeCpuPercent computes CPU utilization percentage across two samples
// normalized by the container's vCPU quota.
func ComputeCpuPercent(prev, curr Snapshot, elapsedSec float64, vcpuQuota float64) float64 {
	if elapsedSec <= 0 || vcpuQuota <= 0 || curr.UsageUsec < prev.UsageUsec {
		return 0
	}
	deltaSec := float64(curr.UsageUsec-prev.UsageUsec) / 1_000_000.0
	pct := (deltaSec / (elapsedSec * vcpuQuota)) * 100.0
	if pct < 0 {
		return 0
	}
	return pct
}
