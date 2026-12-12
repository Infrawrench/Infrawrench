// Package egress generates host-level nftables egress isolation rules for
// Wakebox Firecracker TAP interfaces.
//
// Policies:
//   - `public_internet` (default): permits public internet traffic while strictly
//     blocking host loopback, RFC1918 private ranges, CGNAT, link-local / cloud
//     metadata (`169.254.169.254`), and IPv6 ULA/link-local.
//   - `proxy_only` (opt-in): drops all outbound traffic except HTTPS to the
//     configured `proxy.wakebox.io` endpoints.
package egress

import (
	"fmt"
	"net/netip"
	"strings"
)

type Policy string

const (
	PolicyPublicInternet Policy = "public_internet"
	PolicyProxyOnly      Policy = "proxy_only"
)

var BlockedCIDRsV4 = []string{
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.0.2.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"198.51.100.0/24",
	"203.0.113.0/24",
	"224.0.0.0/4",
	"240.0.0.0/4",
}

var BlockedCIDRsV6 = []string{
	"::1/128",
	"fc00::/7",
	"fe80::/10",
	"ff00::/8",
	"2001:db8::/32",
}

// RenderNftables renders an isolated nftables chain for a microVM TAP device.
func RenderNftables(tapDevice string, policy Policy, proxyIPs []string) (string, error) {
	if tapDevice == "" || strings.ContainsAny(tapDevice, " \t\n;\"") {
		return "", fmt.Errorf("invalid tap device name %q", tapDevice)
	}
	var b strings.Builder
	chain := "wb_" + strings.ReplaceAll(tapDevice, "-", "_")
	fmt.Fprintf(&b, "table inet wakebox_egress {\n")
	fmt.Fprintf(&b, "  chain %s {\n", chain)
	fmt.Fprintf(&b, "    ct state established,related accept\n")

	switch policy {
	case PolicyProxyOnly:
		for _, ipStr := range proxyIPs {
			addr, err := netip.ParseAddr(ipStr)
			if err != nil {
				return "", fmt.Errorf("invalid proxy IP %q: %w", ipStr, err)
			}
			if addr.Is4() {
				fmt.Fprintf(&b, "    ip daddr %s tcp dport 443 accept\n", addr.String())
			} else {
				fmt.Fprintf(&b, "    ip6 daddr %s tcp dport 443 accept\n", addr.String())
			}
		}
		fmt.Fprintf(&b, "    drop\n")
	case PolicyPublicInternet, "":
		fmt.Fprintf(&b, "    ip daddr { %s } drop\n", strings.Join(BlockedCIDRsV4, ", "))
		fmt.Fprintf(&b, "    ip6 daddr { %s } drop\n", strings.Join(BlockedCIDRsV6, ", "))
		fmt.Fprintf(&b, "    accept\n")
	default:
		return "", fmt.Errorf("unknown egress policy %q", policy)
	}

	fmt.Fprintf(&b, "  }\n}\n")
	return b.String(), nil
}
