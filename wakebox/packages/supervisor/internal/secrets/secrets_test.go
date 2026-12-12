package secrets

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUpsertRotateUnlinkAndExpire(t *testing.T) {
	tmp := t.TempDir()
	secDir := filepath.Join(tmp, "run-secrets")
	wsDir := filepath.Join(tmp, "workspace")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(secDir, wsDir)
	alias := filepath.Join(wsDir, ".env")
	past := time.Now().Add(-1 * time.Second)

	if err := mgr.Upsert(SecretSpec{
		Name:       "app_env",
		Target:     "file",
		Format:     "dotenv",
		Entries:    map[string]string{"DB_PASS": "s3cr3t-v1"},
		MountAlias: alias,
		FileMode:   "0400",
	}); err != nil {
		t.Fatalf("upsert failed: %v", err)
	}

	raw, err := os.ReadFile(alias)
	if err != nil {
		t.Fatalf("read alias failed: %v", err)
	}
	if string(raw) != "DB_PASS=s3cr3t-v1\n" {
		t.Fatalf("unexpected dotenv content: %q", string(raw))
	}

	// Atomic rotation
	if err := mgr.Upsert(SecretSpec{
		Name:       "app_env",
		Target:     "file",
		Format:     "dotenv",
		Entries:    map[string]string{"DB_PASS": "s3cr3t-v2"},
		MountAlias: alias,
		ExpiresAt:  &past,
	}); err != nil {
		t.Fatalf("rotate failed: %v", err)
	}
	raw, _ = os.ReadFile(alias)
	if string(raw) != "DB_PASS=s3cr3t-v2\n" {
		t.Fatalf("unexpected rotated content: %q", string(raw))
	}

	// Check excluded paths includes both /run/secrets and alias
	excluded := mgr.ExcludedPaths()
	if len(excluded) != 2 {
		t.Fatalf("expected 2 excluded paths, got %v", excluded)
	}

	// TTL expiry immediately unlinks secret and alias
	expired := mgr.ExpireTTL(time.Now())
	if len(expired) != 1 || expired[0] != "app_env" {
		t.Fatalf("expected app_env to expire, got %v", expired)
	}
	if _, err := os.Stat(alias); !os.IsNotExist(err) {
		t.Fatalf("expected alias symlink removed after TTL expiry")
	}
}
