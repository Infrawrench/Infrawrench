package egress

import (
	"strings"
	"testing"
)

func TestRenderNftablesPolicies(t *testing.T) {
	pub, err := RenderNftables("tap-wb_1", PolicyPublicInternet, nil)
	if err != nil {
		t.Fatalf("public_internet failed: %v", err)
	}
	for _, mustBlock := range []string{"169.254.0.0/16", "127.0.0.0/8", "10.0.0.0/8", "192.168.0.0/16", "fc00::/7"} {
		if !strings.Contains(pub, mustBlock) {
			t.Fatalf("public_internet policy must block %s, got:\n%s", mustBlock, pub)
		}
	}

	proxyOnly, err := RenderNftables("tap-wb_1", PolicyProxyOnly, []string{"104.21.10.20"})
	if err != nil {
		t.Fatalf("proxy_only failed: %v", err)
	}
	if !strings.Contains(proxyOnly, "ip daddr 104.21.10.20 tcp dport 443 accept") || !strings.Contains(proxyOnly, "    drop\n") {
		t.Fatalf("unexpected proxy_only rules:\n%s", proxyOnly)
	}
}
