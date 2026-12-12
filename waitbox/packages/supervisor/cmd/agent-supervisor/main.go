// agent-supervisor is PID 1 inside every Waitbox microVM/container.
//
// Responsibilities:
//  1. Hydrates RAM-only tmpfs secrets (`/run/secrets`), `opencode.db`, and `/workspace`
//     in parallel from DO-minted R2 presigned URLs on wake.
//  2. Supervises `opencode serve --port 4096 --hostname 127.0.0.1` with streaming
//     secret redaction on stdout/stderr.
//  3. Exposes an internal control plane on `127.0.0.1:4097` for live secret rotation,
//     instant unlink, crash-consistent checkpointing (strictly excluding secrets),
//     and graceful sleep.
//  4. Samples Linux cgroup v2 CPU/memory metrics every 5s and pushes heartbeats to
//     `AgentContainerDO` for real-time high-CPU, OOM, and anti-sleep alerting.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/infrawrench/waitbox-supervisor/internal/cgroup"
	"github.com/infrawrench/waitbox-supervisor/internal/checkpoint"
	"github.com/infrawrench/waitbox-supervisor/internal/masker"
	"github.com/infrawrench/waitbox-supervisor/internal/secrets"
)

type Supervisor struct {
	agentID       string
	workspaceDir  string
	secretsDir    string
	opencodeDB    string
	cgroupRoot    string
	heartbeatURL  string
	proxyToken    string
	vcpuQuota     float64
	secretManager *secrets.Manager
	httpClient    *http.Client

	mu       sync.Mutex
	ocCmd    *exec.Cmd
	lastSnap cgroup.Snapshot
	lastTime time.Time
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	vcpuQuota, _ := strconv.ParseFloat(envOr("WAITBOX_VCPU_QUOTA", "0.25"), 64)
	if vcpuQuota <= 0 {
		vcpuQuota = 0.25
	}

	workspaceDir := envOr("WAITBOX_WORKSPACE_DIR", "/workspace")
	secretsDir := envOr("WAITBOX_SECRETS_DIR", "/run/secrets")

	sup := &Supervisor{
		agentID:       envOr("WAITBOX_AGENT_ID", "wb_local"),
		workspaceDir:  workspaceDir,
		secretsDir:    secretsDir,
		opencodeDB:    envOr("WAITBOX_OPENCODE_DB", "/var/lib/waitbox/opencode.db"),
		cgroupRoot:    envOr("WAITBOX_CGROUP_ROOT", "/sys/fs/cgroup"),
		heartbeatURL:  os.Getenv("WAITBOX_HEARTBEAT_URL"),
		proxyToken:    os.Getenv("PROXY_TOKEN"),
		vcpuQuota:     vcpuQuota,
		secretManager: secrets.NewManager(secretsDir, workspaceDir),
		httpClient:    &http.Client{Timeout: 30 * time.Second},
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	if err := sup.hydrateOnBoot(ctx); err != nil {
		log.Printf("boot hydration warning: %v", err)
	}

	if err := sup.startOpenCode(ctx); err != nil {
		log.Fatalf("failed to start opencode serve: %v", err)
	}

	go sup.runTelemetryLoop(ctx)
	go sup.runSecretExpiryLoop(ctx)

	mux := http.NewServeMux()
	mux.HandleFunc("/health", sup.handleHealth)
	mux.HandleFunc("/metrics", sup.handleMetrics)
	mux.HandleFunc("/secrets/sync", sup.handleSecretSync)
	mux.HandleFunc("/secrets/unlink", sup.handleSecretUnlink)
	mux.HandleFunc("/checkpoint", sup.handleCheckpoint)
	mux.HandleFunc("/sleep", sup.handleSleep)

	addr := envOr("WAITBOX_SUPERVISOR_ADDR", "127.0.0.1:4097")
	srv := &http.Server{Addr: addr, Handler: mux}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	log.Printf("agent-supervisor listening on %s for %s", addr, sup.agentID)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("supervisor server error: %v", err)
	}
}

func (s *Supervisor) hydrateOnBoot(ctx context.Context) error {
	_ = os.MkdirAll(s.workspaceDir, 0o755)
	_ = os.MkdirAll(filepath.Dir(s.opencodeDB), 0o755)
	_ = os.MkdirAll(s.secretsDir, 0o700)

	// Hydrate initial tmpfs secrets from JSON env payload if provided at wake.
	if rawSecrets := os.Getenv("WAITBOX_INITIAL_SECRETS_JSON"); rawSecrets != "" {
		var specs []secrets.SecretSpec
		if err := json.Unmarshal([]byte(rawSecrets), &specs); err == nil {
			for _, spec := range specs {
				if err := s.secretManager.Upsert(spec); err != nil {
					log.Printf("secret hydrate error for %s: %v", spec.Name, err)
				}
			}
		}
		_ = os.Unsetenv("WAITBOX_INITIAL_SECRETS_JSON")
	}

	// Parallel hydration of workspace archive + opencode.db from R2 presigned URLs.
	wsURL := os.Getenv("WAITBOX_R2_WORKSPACE_GET_URL")
	dbURL := os.Getenv("WAITBOX_R2_DB_GET_URL")
	var wg sync.WaitGroup
	var firstErr error
	var errMu sync.Mutex
	setErr := func(err error) {
		if err == nil {
			return
		}
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
		}
		errMu.Unlock()
	}

	if wsURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, wsURL, nil)
			if err != nil {
				setErr(err)
				return
			}
			resp, err := s.httpClient.Do(req)
			if err != nil {
				setErr(err)
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				setErr(checkpoint.UnpackWorkspace(s.workspaceDir, resp.Body))
			}
		}()
	}

	if dbURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, dbURL, nil)
			if err != nil {
				setErr(err)
				return
			}
			resp, err := s.httpClient.Do(req)
			if err != nil {
				setErr(err)
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				f, err := os.Create(s.opencodeDB)
				if err != nil {
					setErr(err)
					return
				}
				_, copyErr := io.Copy(f, resp.Body)
				_ = f.Close()
				setErr(copyErr)
			}
		}()
	}

	wg.Wait()
	return firstErr
}

func (s *Supervisor) startOpenCode(ctx context.Context) error {
	bin := envOr("WAITBOX_OPENCODE_BIN", "opencode")
	if _, err := exec.LookPath(bin); err != nil {
		// Allow running supervisor standalone in test/dev environments without opencode binary.
		log.Printf("opencode binary %q not found on PATH; running control plane only", bin)
		return nil
	}

	cmd := exec.CommandContext(ctx, bin, "serve", "--port", "4096", "--hostname", "127.0.0.1")
	cmd.Dir = s.workspaceDir
	cmd.Env = append(os.Environ(), s.secretManager.EnvOverrides()...)
	cmd.Stdout = &maskedLogWriter{sup: s, stream: "opencode:stdout"}
	cmd.Stderr = &maskedLogWriter{sup: s, stream: "opencode:stderr"}

	if err := cmd.Start(); err != nil {
		return err
	}
	s.mu.Lock()
	s.ocCmd = cmd
	s.mu.Unlock()
	go func() {
		_ = cmd.Wait()
	}()
	return nil
}

type maskedLogWriter struct {
	sup    *Supervisor
	stream string
}

func (w *maskedLogWriter) Write(p []byte) (int, error) {
	m := masker.New(w.sup.secretManager.ActiveSecretValues())
	cleaned := m.Mask(string(p))
	log.Printf("[%s] %s", w.stream, cleaned)
	return len(p), nil
}

func (s *Supervisor) runTelemetryLoop(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			snap, err := cgroup.ReadFromDir(s.cgroupRoot)
			if err != nil {
				continue
			}
			s.mu.Lock()
			elapsed := now.Sub(s.lastTime).Seconds()
			cpuPct := cgroup.ComputeCpuPercent(s.lastSnap, snap, elapsed, s.vcpuQuota)
			s.lastSnap = snap
			s.lastTime = now
			s.mu.Unlock()

			if s.heartbeatURL != "" && s.proxyToken != "" {
				payload, _ := json.Marshal(map[string]any{
					"timestampMs":      now.UnixMilli(),
					"cpuPercent":       cpuPct,
					"memoryBytes":      snap.MemoryCurrent,
					"memoryLimitBytes": snap.MemoryMax,
					"throttledPeriods": snap.ThrottledPeriods,
					"oomEvents":        snap.OomEvents,
					"oomKillEvents":    snap.OomKillEvents,
				})
				req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.heartbeatURL, bytes.NewReader(payload))
				if err == nil {
					req.Header.Set("Authorization", "Bearer "+s.proxyToken)
					req.Header.Set("Content-Type", "application/json")
					if resp, err := s.httpClient.Do(req); err == nil {
						_ = resp.Body.Close()
					}
				}
			}
		}
	}
}

func (s *Supervisor) runSecretExpiryLoop(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			s.secretManager.ExpireTTL(now)
		}
	}
}

func (s *Supervisor) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":      true,
		"agentId": s.agentID,
	})
}

func (s *Supervisor) handleMetrics(w http.ResponseWriter, _ *http.Request) {
	snap, err := cgroup.ReadFromDir(s.cgroupRoot)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(snap)
}

func (s *Supervisor) handleSecretSync(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var spec secrets.SecretSpec
	if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	if err := s.secretManager.Upsert(spec); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}

func (s *Supervisor) handleSecretUnlink(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" {
		http.Error(w, "name required", http.StatusBadRequest)
		return
	}
	if err := s.secretManager.Unlink(req.Name); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
}

func (s *Supervisor) handleCheckpoint(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		WorkspacePutURL string `json:"workspacePutUrl"`
		DBPutURL        string `json:"dbPutUrl"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}

	tmpArchive := filepath.Join(os.TempDir(), fmt.Sprintf("wb-ws-%d.tar.gz", time.Now().UnixNano()))
	defer os.Remove(tmpArchive)

	f, err := os.Create(tmpArchive)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	res, packErr := checkpoint.PackWorkspace(s.workspaceDir, s.secretManager.ExcludedPaths(), f)
	_ = f.Close()
	if packErr != nil {
		http.Error(w, packErr.Error(), http.StatusInternalServerError)
		return
	}

	if req.WorkspacePutURL != "" {
		if err := checkpoint.UploadPresigned(s.httpClient, req.WorkspacePutURL, tmpArchive); err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
	}
	if req.DBPutURL != "" {
		if _, err := os.Stat(s.opencodeDB); err == nil {
			if err := checkpoint.UploadPresigned(s.httpClient, req.DBPutURL, s.opencodeDB); err != nil {
				http.Error(w, err.Error(), http.StatusBadGateway)
				return
			}
		}
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (s *Supervisor) handleSleep(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s.mu.Lock()
	if s.ocCmd != nil && s.ocCmd.Process != nil {
		_ = s.ocCmd.Process.Signal(syscall.SIGTERM)
	}
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "sleeping": true})
}
