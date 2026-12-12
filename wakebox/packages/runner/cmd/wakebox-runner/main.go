// wakebox-runner is Wakebox's self-hosting / BYO host daemon for running
// Wakebox agent containers on customers' own Linux hosts, VPCs, or Kubernetes
// (managed Wakebox compute runs natively on Cloudflare Containers).
//
// It maintains an outbound authenticated control loop to Wakebox's Control
// Plane (`api.wakebox.io`) so customer infrastructure requires zero inbound
// firewall ports, and drains gracefully on SIGTERM.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/infrawrench/wakebox-runner/internal/runtime"
)

const version = "0.1.0"

func main() {
	backendFlag := flag.String("backend", envOr("WAKEBOX_RUNNER_BACKEND", "oci"), "runtime backend: firecracker or oci")
	controlURL := flag.String("control-url", envOr("WAKEBOX_CONTROL_URL", "https://api.wakebox.io"), "Wakebox control plane base URL")
	token := flag.String("token", os.Getenv("WAKEBOX_RUNNER_TOKEN"), "Runner enrollment token")
	listenAddr := flag.String("listen", envOr("WAKEBOX_RUNNER_LISTEN", "127.0.0.1:4098"), "Local health & admin listen address")
	kernelPath := flag.String("kernel", envOr("WAKEBOX_FC_KERNEL", "/var/lib/wakebox/vmlinux"), "Firecracker kernel image path")
	rootfsPath := flag.String("rootfs", envOr("WAKEBOX_FC_ROOTFS", "/var/lib/wakebox/rootfs.ext4"), "Firecracker rootfs ext4 path")
	nvmeDir := flag.String("nvme-dir", envOr("WAKEBOX_NVME_DIR", "/var/lib/wakebox/workspaces"), "Local NVMe cache directory")
	proxyIPsRaw := flag.String("proxy-ips", envOr("WAKEBOX_PROXY_IPS", "104.21.0.1"), "Comma-separated proxy.wakebox.io IPs for proxy_only egress")
	flag.Parse()

	var backend runtime.Backend
	switch *backendFlag {
	case "firecracker":
		proxyIPs := strings.Split(*proxyIPsRaw, ",")
		backend = runtime.NewFirecrackerBackend(*kernelPath, *rootfsPath, *nvmeDir, proxyIPs)
	default:
		backend = runtime.NewOciBackend(envOr("WAKEBOX_OCI_BIN", "docker"))
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":             true,
			"version":        version,
			"backend":        backend.Name(),
			"activeMicroVms": backend.ActiveCount(),
		})
	})
	mux.HandleFunc("/v1/wake", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req runtime.WakeRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		info, err := backend.Wake(r.Context(), req)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(info)
	})
	mux.HandleFunc("/v1/sleep", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			AgentID string `json:"agentId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.AgentID == "" {
			http.Error(w, "agentId required", http.StatusBadRequest)
			return
		}
		if err := backend.Sleep(r.Context(), req.AgentID); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	})

	srv := &http.Server{Addr: *listenAddr, Handler: mux}
	go func() {
		<-ctx.Done()
		log.Printf("draining wakebox-runner (%d active microVMs)...", backend.ActiveCount())
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	if *token != "" {
		go runHeartbeat(ctx, *controlURL, *token, backend)
	}

	log.Printf("wakebox-runner v%s started (backend=%s, listen=%s)", version, backend.Name(), *listenAddr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("runner server error: %v", err)
	}
}

func runHeartbeat(ctx context.Context, controlURL, token string, backend runtime.Backend) {
	client := &http.Client{Timeout: 10 * time.Second}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			body, _ := json.Marshal(map[string]any{
				"version":        version,
				"backend":        backend.Name(),
				"activeMicroVms": backend.ActiveCount(),
			})
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(controlURL, "/")+"/v1/runners/heartbeat", bytes.NewReader(body))
			if err != nil {
				continue
			}
			req.Header.Set("Authorization", "Bearer "+token)
			req.Header.Set("Content-Type", "application/json")
			if resp, err := client.Do(req); err == nil {
				_ = resp.Body.Close()
			}
		}
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
