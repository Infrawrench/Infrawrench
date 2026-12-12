// Package masker implements Wakebox's streaming secret redactor inside the container
// supervisor, mirroring @infrawrench/wakebox-core's raw/base64/URL-encoded rules.
package masker

import (
	"encoding/base64"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

const Redacted = "[REDACTED]"

var patternRules = []*regexp.Regexp{
	regexp.MustCompile(`\bsk-ant-[A-Za-z0-9_-]{16,}\b`),
	regexp.MustCompile(`\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b`),
	regexp.MustCompile(`\brk_(?:live|test)_[A-Za-z0-9]{16,}\b`),
	regexp.MustCompile(`\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b`),
	regexp.MustCompile(`\bwbk_[A-Za-z0-9_-]{16,}\b`),
	regexp.MustCompile(`\bwbt_[A-Za-z0-9_.-]{20,}\b`),
	regexp.MustCompile(`\biwg_[A-Za-z0-9_-]{16,}\b`),
}

type Masker struct {
	variants []string
}

func New(secretValues []string) *Masker {
	seen := make(map[string]struct{})
	for _, raw := range secretValues {
		if len(raw) < 4 {
			continue
		}
		seen[raw] = struct{}{}
		b64 := base64.StdEncoding.EncodeToString([]byte(raw))
		if len(b64) >= 6 {
			seen[b64] = struct{}{}
		}
		b64NoPad := strings.TrimRight(b64, "=")
		if len(b64NoPad) >= 6 {
			seen[b64NoPad] = struct{}{}
		}
		enc := url.QueryEscape(raw)
		if enc != raw && len(enc) >= 4 {
			seen[enc] = struct{}{}
		}
	}
	variants := make([]string, 0, len(seen))
	for v := range seen {
		variants = append(variants, v)
	}
	sort.Slice(variants, func(i, j int) bool {
		return len(variants[i]) > len(variants[j])
	})
	return &Masker{variants: variants}
}

func (m *Masker) Mask(input string) string {
	out := input
	for _, v := range m.variants {
		if strings.Contains(out, v) {
			out = strings.ReplaceAll(out, v, Redacted)
		}
	}
	for _, re := range patternRules {
		out = re.ReplaceAllString(out, Redacted)
	}
	return out
}
