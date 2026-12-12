package checkpoint

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestPackWorkspaceExcludesSecretsAndRestoresFiles(t *testing.T) {
	tmp := t.TempDir()
	ws := filepath.Join(tmp, "workspace")
	secDir := filepath.Join(tmp, "run-secrets")
	_ = os.MkdirAll(ws, 0o755)
	_ = os.MkdirAll(secDir, 0o700)

	_ = os.WriteFile(filepath.Join(ws, "app.ts"), []byte("export const ok = true;\n"), 0o644)
	secretFile := filepath.Join(secDir, "db_env")
	_ = os.WriteFile(secretFile, []byte("SECRET_KEY=never_persist_me\n"), 0o400)
	envAlias := filepath.Join(ws, ".env")
	if err := os.Symlink(secretFile, envAlias); err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	res, err := PackWorkspace(ws, []string{secDir, envAlias}, &buf)
	if err != nil {
		t.Fatalf("PackWorkspace failed: %v", err)
	}
	if res.FilesCount != 1 {
		t.Fatalf("expected exactly 1 persisted file (excluding .env secret), got %d", res.FilesCount)
	}

	restored := filepath.Join(tmp, "restored")
	if err := UnpackWorkspace(restored, bytes.NewReader(buf.Bytes())); err != nil {
		t.Fatalf("UnpackWorkspace failed: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(restored, "app.ts"))
	if err != nil || string(data) != "export const ok = true;\n" {
		t.Fatalf("unexpected restored file: %q (%v)", string(data), err)
	}
	if _, err := os.Lstat(filepath.Join(restored, ".env")); !os.IsNotExist(err) {
		t.Fatalf("secret alias .env must never be present in checkpoint")
	}
}
