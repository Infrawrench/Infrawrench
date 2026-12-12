// git-credential-proxy is a baked-in Git credential helper that supplies the
// container's short-lived wake-epoch `PROXY_TOKEN` (`wbt_...`) strictly to the
// configured Wakebox proxy host, so Git tokens never enter `.git/config` or
// the container filesystem.
package main

import (
	"bufio"
	"fmt"
	"net/url"
	"os"
	"strings"
)

func main() {
	if len(os.Args) < 2 || os.Args[1] != "get" {
		// Deliberately ignore `store` and `erase`: credentials live only in env.
		return
	}

	proxyBase := os.Getenv("PROXY_BASE_URL")
	proxyToken := os.Getenv("PROXY_TOKEN")
	if proxyBase == "" || proxyToken == "" {
		return
	}

	parsed, err := url.Parse(proxyBase)
	if err != nil || parsed.Host == "" {
		return
	}
	expectedHost := strings.ToLower(parsed.Host)

	var requestedHost string
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			break
		}
		if host, ok := strings.CutPrefix(line, "host="); ok {
			requestedHost = strings.ToLower(strings.TrimSpace(host))
		}
	}

	if requestedHost != expectedHost {
		return
	}

	fmt.Printf("username=x-wakebox-token\npassword=%s\n", proxyToken)
}
