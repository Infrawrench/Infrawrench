// Package secrets manages RAM-only tmpfs secret hydration, atomic rotation,
// instant unlink, TTL expiry, and checkpoint exclusion inside a Waitbox container.
package secrets

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type SecretSpec struct {
	Name       string            `json:"name"`
	Target     string            `json:"target"` // "file" | "env"
	Format     string            `json:"format"` // "raw" | "base64" | "dotenv" | "json"
	Value      string            `json:"value,omitempty"`
	Entries    map[string]string `json:"entries,omitempty"`
	MountAlias string            `json:"mountAlias,omitempty"`
	FileMode   string            `json:"fileMode,omitempty"`
	ExpiresAt  *time.Time        `json:"expiresAt,omitempty"`
}

type Manager struct {
	mu           sync.RWMutex
	secretsDir   string
	workspaceDir string
	active       map[string]SecretSpec
}

func NewManager(secretsDir, workspaceDir string) *Manager {
	return &Manager{
		secretsDir:   secretsDir,
		workspaceDir: workspaceDir,
		active:       make(map[string]SecretSpec),
	}
}

func sanitizeName(name string) (string, error) {
	if name == "" || strings.Contains(name, "/") || strings.Contains(name, "\\") || name == "." || name == ".." || strings.Contains(name, "..") {
		return "", fmt.Errorf("invalid secret name %q", name)
	}
	return name, nil
}

func parseMode(modeStr string) os.FileMode {
	if modeStr == "" {
		return 0o400
	}
	v, err := strconv.ParseUint(modeStr, 8, 32)
	if err != nil {
		return 0o400
	}
	// Never allow group/other write or execute bits on runtime secrets.
	m := os.FileMode(v) & 0o600
	if m == 0 {
		return 0o400
	}
	return m
}

func encodeSecretContent(spec SecretSpec) ([]byte, error) {
	switch spec.Format {
	case "", "raw":
		return []byte(spec.Value), nil
	case "base64":
		decoded, err := base64.StdEncoding.DecodeString(spec.Value)
		if err != nil {
			return nil, fmt.Errorf("decode base64 secret %q: %w", spec.Name, err)
		}
		return decoded, nil
	case "dotenv":
		if len(spec.Entries) == 0 {
			return []byte(spec.Value), nil
		}
		keys := make([]string, 0, len(spec.Entries))
		for k := range spec.Entries {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var b strings.Builder
		for _, k := range keys {
			v := strings.ReplaceAll(spec.Entries[k], "\n", `\n`)
			fmt.Fprintf(&b, "%s=%s\n", k, v)
		}
		return []byte(b.String()), nil
	case "json":
		if len(spec.Entries) > 0 {
			return json.MarshalIndent(spec.Entries, "", "  ")
		}
		return []byte(spec.Value), nil
	default:
		return nil, fmt.Errorf("unsupported secret format %q", spec.Format)
	}
}

// Upsert writes or atomically rotates a secret file via temp-file + os.Rename.
func (m *Manager) Upsert(spec SecretSpec) error {
	name, err := sanitizeName(spec.Name)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(m.secretsDir, 0o700); err != nil {
		return err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if spec.Target == "" || spec.Target == "file" {
		data, err := encodeSecretContent(spec)
		if err != nil {
			return err
		}
		dest := filepath.Join(m.secretsDir, name)
		mode := parseMode(spec.FileMode)
		tmp, err := os.CreateTemp(m.secretsDir, ".rotate-*")
		if err != nil {
			return err
		}
		tmpName := tmp.Name()
		if _, err := tmp.Write(data); err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
			return err
		}
		if err := tmp.Chmod(mode); err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
			return err
		}
		if err := tmp.Close(); err != nil {
			_ = os.Remove(tmpName)
			return err
		}
		if err := os.Rename(tmpName, dest); err != nil {
			_ = os.Remove(tmpName)
			return err
		}

		if spec.MountAlias != "" {
			if err := m.ensureAliasSymlink(dest, spec.MountAlias); err != nil {
				return err
			}
		}
	}

	m.active[name] = spec
	return nil
}

func (m *Manager) ensureAliasSymlink(targetPath, aliasPath string) error {
	cleaned := filepath.Clean(aliasPath)
	wsClean := filepath.Clean(m.workspaceDir)
	if !strings.HasPrefix(cleaned, wsClean+string(os.PathSeparator)) {
		return fmt.Errorf("mountAlias %q must stay inside %q", aliasPath, wsClean)
	}
	if err := os.MkdirAll(filepath.Dir(cleaned), 0o755); err != nil {
		return err
	}
	_ = os.Remove(cleaned)
	return os.Symlink(targetPath, cleaned)
}

// Unlink immediately removes a secret file and any workspace alias symlink.
func (m *Manager) Unlink(name string) error {
	safe, err := sanitizeName(name)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if prev, ok := m.active[safe]; ok && prev.MountAlias != "" {
		_ = os.Remove(filepath.Clean(prev.MountAlias))
	}
	delete(m.active, safe)
	err = os.Remove(filepath.Join(m.secretsDir, safe))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// ExpireTTL unlinks any secrets whose ExpiresAt timestamp has passed.
func (m *Manager) ExpireTTL(now time.Time) []string {
	m.mu.RLock()
	var expired []string
	for name, spec := range m.active {
		if spec.ExpiresAt != nil && !spec.ExpiresAt.After(now) {
			expired = append(expired, name)
		}
	}
	m.mu.RUnlock()

	for _, name := range expired {
		_ = m.Unlink(name)
	}
	return expired
}

// ExcludedPaths returns every secret mount path and alias that R2 workspace
// checkpointing MUST exclude.
func (m *Manager) ExcludedPaths() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()

	out := []string{filepath.Clean(m.secretsDir)}
	for _, spec := range m.active {
		if spec.MountAlias != "" {
			out = append(out, filepath.Clean(spec.MountAlias))
		}
	}
	sort.Strings(out)
	return out
}

// ActiveSecretValues returns plaintext secret values for feeding into the
// streaming output masker.
func (m *Manager) ActiveSecretValues() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var vals []string
	for _, spec := range m.active {
		if len(spec.Value) >= 4 {
			vals = append(vals, spec.Value)
		}
		for _, v := range spec.Entries {
			if len(v) >= 4 {
				vals = append(vals, v)
			}
		}
	}
	return vals
}

// EnvOverrides returns KEY=VALUE entries for `target: "env"` secrets.
func (m *Manager) EnvOverrides() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var env []string
	for name, spec := range m.active {
		if spec.Target != "env" {
			continue
		}
		if len(spec.Entries) > 0 {
			for k, v := range spec.Entries {
				env = append(env, fmt.Sprintf("%s=%s", k, v))
			}
		} else {
			env = append(env, fmt.Sprintf("%s=%s", name, spec.Value))
		}
	}
	sort.Strings(env)
	return env
}
