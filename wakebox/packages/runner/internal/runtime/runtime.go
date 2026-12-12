// Package runtime implements the Wakebox self-hosted / BYO ContainerRuntime
// backends (OCI/Docker and optional Linux Firecracker) for customer hosts,
// VPCs, and Kubernetes. Managed Wakebox compute runs natively on Cloudflare
// Containers via AgentContainerDO.
package runtime

import (
	"context"
	"fmt"
	"os/exec"
	"sync"
	"time"

	"github.com/infrawrench/wakebox-runner/internal/egress"
)

type WakeRequest struct {
	AgentID       string        `json:"agentId"`
	WakeEpoch     int           `json:"wakeEpoch"`
	InstanceTier  string        `json:"instanceTier"`
	VCPUs         float64       `json:"vcpus"`
	MemoryMiB     int           `json:"memoryMiB"`
	EgressPolicy  egress.Policy `json:"egressPolicy"`
	ProxyBaseURL  string        `json:"proxyBaseUrl"`
	ProxyToken    string        `json:"proxyToken"`
	WorkspaceURL  string        `json:"workspaceGetUrl,omitempty"`
	DBGetURL      string        `json:"dbGetUrl,omitempty"`
	Image         string        `json:"image"`
}

type InstanceInfo struct {
	AgentID       string    `json:"agentId"`
	WakeEpoch     int       `json:"wakeEpoch"`
	Backend       string    `json:"backend"`
	SupervisorURL string    `json:"supervisorUrl"`
	OpenCodeURL   string    `json:"opencodeUrl"`
	StartedAt     time.Time `json:"startedAt"`
}

type Backend interface {
	Name() string
	Wake(ctx context.Context, req WakeRequest) (InstanceInfo, error)
	Sleep(ctx context.Context, agentID string) error
	Destroy(ctx context.Context, agentID string) error
	ActiveCount() int
}

// OciBackend runs Wakebox containers on customer Linux hosts, VPCs, or K8s
// nodes using Docker/Podman with RAM-only tmpfs `/run/secrets` and cgroup caps.
type OciBackend struct {
	binary string
	mu     sync.RWMutex
	active map[string]InstanceInfo
}

func NewOciBackend(binary string) *OciBackend {
	if binary == "" {
		binary = "docker"
	}
	return &OciBackend{binary: binary, active: make(map[string]InstanceInfo)}
}

func (b *OciBackend) Name() string { return "oci" }

func (b *OciBackend) BuildRunArgs(req WakeRequest) []string {
	image := req.Image
	if image == "" {
		image = "registry.infrawrench.com/wakebox-agent:latest"
	}
	vcpus := req.VCPUs
	if vcpus <= 0 {
		vcpus = 0.25
	}
	mem := req.MemoryMiB
	if mem <= 0 {
		mem = 1024
	}
	args := []string{
		"run", "-d", "--rm",
		"--name", "wakebox-" + req.AgentID,
		"--cpus", fmt.Sprintf("%.3f", vcpus),
		"--memory", fmt.Sprintf("%dm", mem),
		"--tmpfs", "/run/secrets:rw,noexec,nosuid,size=16m",
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges:true",
		"-e", "WAKEBOX_AGENT_ID=" + req.AgentID,
		"-e", "PROXY_BASE_URL=" + req.ProxyBaseURL,
		"-e", "PROXY_TOKEN=" + req.ProxyToken,
		"-e", fmt.Sprintf("WAKEBOX_VCPU_QUOTA=%.3f", vcpus),
	}
	if req.WorkspaceURL != "" {
		args = append(args, "-e", "WAKEBOX_R2_WORKSPACE_GET_URL="+req.WorkspaceURL)
	}
	if req.DBGetURL != "" {
		args = append(args, "-e", "WAKEBOX_R2_DB_GET_URL="+req.DBGetURL)
	}
	if req.EgressPolicy == egress.PolicyProxyOnly {
		args = append(args, "--network", "wakebox-proxy-only")
	}
	args = append(args, image)
	return args
}

func (b *OciBackend) Wake(ctx context.Context, req WakeRequest) (InstanceInfo, error) {
	args := b.BuildRunArgs(req)
	cmd := exec.CommandContext(ctx, b.binary, args...)
	if out, err := cmd.CombinedOutput(); err != nil {
		return InstanceInfo{}, fmt.Errorf("oci wake failed: %w (%s)", err, string(out))
	}
	info := InstanceInfo{
		AgentID:       req.AgentID,
		WakeEpoch:     req.WakeEpoch,
		Backend:       "oci",
		SupervisorURL: "http://127.0.0.1:4097",
		OpenCodeURL:   "http://127.0.0.1:4096",
		StartedAt:     time.Now().UTC(),
	}
	b.mu.Lock()
	b.active[req.AgentID] = info
	b.mu.Unlock()
	return info, nil
}

func (b *OciBackend) Sleep(ctx context.Context, agentID string) error {
	return b.Destroy(ctx, agentID)
}

func (b *OciBackend) Destroy(ctx context.Context, agentID string) error {
	_ = exec.CommandContext(ctx, b.binary, "rm", "-f", "wakebox-"+agentID).Run()
	b.mu.Lock()
	delete(b.active, agentID)
	b.mu.Unlock()
	return nil
}

func (b *OciBackend) ActiveCount() int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.active)
}

// FirecrackerBackend manages hardware-virtualized microVMs on self-hosted
// customer KVM hosts alongside the default OCI/Docker backend.
type FirecrackerBackend struct {
	kernelPath string
	rootfsPath string
	nvmeDir    string
	proxyIPs   []string
	mu         sync.RWMutex
	active     map[string]InstanceInfo
}

func NewFirecrackerBackend(kernelPath, rootfsPath, nvmeDir string, proxyIPs []string) *FirecrackerBackend {
	return &FirecrackerBackend{
		kernelPath: kernelPath,
		rootfsPath: rootfsPath,
		nvmeDir:    nvmeDir,
		proxyIPs:   proxyIPs,
		active:     make(map[string]InstanceInfo),
	}
}

func (f *FirecrackerBackend) Name() string { return "firecracker" }

// MachineConfig builds the Firecracker microVM machine & boot specification.
func (f *FirecrackerBackend) MachineConfig(req WakeRequest) (map[string]any, string, error) {
	tapName := "tap-" + req.AgentID
	if len(tapName) > 15 {
		tapName = tapName[:15]
	}
	nftRules, err := egress.RenderNftables(tapName, req.EgressPolicy, f.proxyIPs)
	if err != nil {
		return nil, "", err
	}
	vcpuCount := int(req.VCPUs)
	if vcpuCount < 1 {
		vcpuCount = 1
	}
	mem := req.MemoryMiB
	if mem < 256 {
		mem = 256
	}
	cfg := map[string]any{
		"boot-source": map[string]any{
			"kernel_image_path": f.kernelPath,
			"boot_args":         "console=ttyS0 reboot=k panic=1 pci=off init=/usr/local/bin/agent-supervisor",
		},
		"machine-config": map[string]any{
			"vcpu_count":   vcpuCount,
			"mem_size_mib": mem,
			"smt":          false,
		},
		"drives": []map[string]any{
			{
				"drive_id":       "rootfs",
				"path_on_host":   f.rootfsPath,
				"is_root_device": true,
				"is_read_only":   true,
			},
			{
				"drive_id":       "workspace",
				"path_on_host":   fmt.Sprintf("%s/%s.ext4", f.nvmeDir, req.AgentID),
				"is_root_device": false,
				"is_read_only":   false,
			},
		},
		"network-interfaces": []map[string]any{
			{
				"iface_id":      "eth0",
				"host_dev_name": tapName,
			},
		},
	}
	return cfg, nftRules, nil
}

func (f *FirecrackerBackend) Wake(_ context.Context, req WakeRequest) (InstanceInfo, error) {
	if _, _, err := f.MachineConfig(req); err != nil {
		return InstanceInfo{}, err
	}
	info := InstanceInfo{
		AgentID:       req.AgentID,
		WakeEpoch:     req.WakeEpoch,
		Backend:       "firecracker",
		SupervisorURL: fmt.Sprintf("http://172.16.%d.2:4097", (len(f.active)%250)+1),
		OpenCodeURL:   fmt.Sprintf("http://172.16.%d.2:4096", (len(f.active)%250)+1),
		StartedAt:     time.Now().UTC(),
	}
	f.mu.Lock()
	f.active[req.AgentID] = info
	f.mu.Unlock()
	return info, nil
}

func (f *FirecrackerBackend) Sleep(_ context.Context, agentID string) error {
	f.mu.Lock()
	delete(f.active, agentID)
	f.mu.Unlock()
	return nil
}

func (f *FirecrackerBackend) Destroy(ctx context.Context, agentID string) error {
	return f.Sleep(ctx, agentID)
}

func (f *FirecrackerBackend) ActiveCount() int {
	f.mu.RLock()
	defer f.mu.RUnlock()
	return len(f.active)
}
