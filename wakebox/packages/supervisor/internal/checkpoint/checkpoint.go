// Package checkpoint creates and restores crash-consistent tar+gzip archives
// of `/workspace` and `opencode.db`, strictly excluding RAM-only runtime
// secrets (`/run/secrets` and any workspace alias symlinks).
package checkpoint

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

type ArchiveResult struct {
	BytesWritten int64  `json:"bytesWritten"`
	Sha256       string `json:"sha256"`
	FilesCount   int    `json:"filesCount"`
}

func isExcluded(path string, excluded []string) bool {
	cleaned := filepath.Clean(path)
	for _, ex := range excluded {
		exClean := filepath.Clean(ex)
		if cleaned == exClean || strings.HasPrefix(cleaned, exClean+string(os.PathSeparator)) {
			return true
		}
	}
	return false
}

// PackWorkspace writes a gzip-compressed tar archive of workspaceDir to w,
// strictly skipping every path listed in excluded (such as `/run/secrets` and
// `/workspace/.env` secret symlinks).
func PackWorkspace(workspaceDir string, excluded []string, w io.Writer) (ArchiveResult, error) {
	wsClean := filepath.Clean(workspaceDir)
	hasher := sha256.New()
	cw := &countingWriter{w: io.MultiWriter(w, hasher)}
	gz := gzip.NewWriter(cw)
	tw := tar.NewWriter(gz)

	var count int
	err := filepath.WalkDir(wsClean, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if path == wsClean {
			return nil
		}
		if isExcluded(path, excluded) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		// Never follow or archive symlinks pointing into /run/secrets
		if info.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(path)
			if err == nil && isExcluded(target, excluded) {
				return nil
			}
		}

		rel, err := filepath.Rel(wsClean, path)
		if err != nil {
			return err
		}
		var linkTarget string
		if info.Mode()&os.ModeSymlink != 0 {
			linkTarget, _ = os.Readlink(path)
		}
		hdr, err := tar.FileInfoHeader(info, linkTarget)
		if err != nil {
			return err
		}
		hdr.Name = filepath.ToSlash(rel)
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		if info.Mode().IsRegular() {
			f, err := os.Open(path)
			if err != nil {
				return err
			}
			_, copyErr := io.Copy(tw, f)
			_ = f.Close()
			if copyErr != nil {
				return copyErr
			}
		}
		count++
		return nil
	})
	if err != nil {
		_ = tw.Close()
		_ = gz.Close()
		return ArchiveResult{}, err
	}
	if err := tw.Close(); err != nil {
		_ = gz.Close()
		return ArchiveResult{}, err
	}
	if err := gz.Close(); err != nil {
		return ArchiveResult{}, err
	}

	return ArchiveResult{
		BytesWritten: cw.n,
		Sha256:       hex.EncodeToString(hasher.Sum(nil)),
		FilesCount:   count,
	}, nil
}

// UnpackWorkspace restores a gzip tar archive into workspaceDir while guarding
// against zip-slip path traversal.
func UnpackWorkspace(workspaceDir string, r io.Reader) error {
	wsClean := filepath.Clean(workspaceDir)
	if err := os.MkdirAll(wsClean, 0o755); err != nil {
		return err
	}
	gz, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		dest := filepath.Clean(filepath.Join(wsClean, filepath.FromSlash(hdr.Name)))
		if !strings.HasPrefix(dest, wsClean+string(os.PathSeparator)) {
			return fmt.Errorf("archive entry %q escapes workspace", hdr.Name)
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dest, os.FileMode(hdr.Mode)&0o777); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				return err
			}
			f, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(hdr.Mode)&0o777)
			if err != nil {
				return err
			}
			if _, err := io.Copy(f, tr); err != nil {
				_ = f.Close()
				return err
			}
			if err := f.Close(); err != nil {
				return err
			}
		case tar.TypeSymlink:
			_ = os.Remove(dest)
			if err := os.Symlink(hdr.Linkname, dest); err != nil {
				return err
			}
		}
	}
}

// UploadPresigned PUTs a checkpoint file to a DO-minted R2 presigned URL.
func UploadPresigned(client *http.Client, presignedURL string, filePath string) error {
	f, err := os.Open(filePath)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPut, presignedURL, f)
	if err != nil {
		return err
	}
	req.ContentLength = info.Size()
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("R2 presigned upload failed with status %d", resp.StatusCode)
	}
	return nil
}

type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}
