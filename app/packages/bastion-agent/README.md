# `@infrawrench/bastion-agent`

Tiny outbound agent that lets Infrawrench route a cloud account's control-plane API traffic through your own infrastructure.

The agent **dials outbound** over WSS to the Infrawrench backend, so it works behind NAT and doesn't need any inbound firewall changes. The backend multiplexes per-request TCP streams over the single WebSocket; the agent opens each stream against the allowlisted destination it was told about at connect time and forwards bytes both ways.

End-to-end TLS terminates between the backend (TLS client) and the cloud provider's API (TLS server). The agent only sees opaque encrypted bytes — it never holds or inspects cloud credentials.

## Running it

In the Infrawrench web app go to **Settings → Bastions → New Bastion**. You'll receive a one-time enrollment token and a `docker run` command:

```
docker run -d \
  --name infrawrench-bastion \
  --restart unless-stopped \
  -e BASTION_TOKEN=iwb_… \
  -e INFRAWRENCH_URL=wss://app.infrawrench.com/api/bastions/agent \
  registry.infrawrench.com/bastion-agent:latest
```

The token cannot be recovered after the modal closes — copy it now. To rotate, revoke the bastion in the UI and create a new one.

## What it does (and doesn't)

- ✅ Opens TCP streams **only to hostnames the backend allowlists** at handshake time. The allowlist is derived from the providers of accounts bound to this bastion, and from the hosts those accounts configured, such as a self-hosted Vault's address.
- ✅ Refuses a configured host unless every address it resolves to on the agent's network is public, checked on the connection it dials. Loopback, link-local (cloud metadata) and private addresses are not reachable that way.
- ✅ A configured host is exact, or for a field that asks for it (an S3-compatible endpoint, whose virtual-hosted buckets are `<bucket>.<endpoint>`), also the names exactly one label under it, and only under a name of three labels or more. Those names are held to public addresses the same way. Agents before 0.3.0 refuse them.
- ✅ Forwards bytes; lets the backend handle TLS to the cloud API.
- ✅ Reconnects with exponential backoff if the WebSocket drops.
- ❌ Does not accept inbound connections.
- ❌ Does not see or store credentials.
- ❌ Does not need disk — restart-safe, stateless.

## Development

The [agent](src/index.pog) and [API](../../../pog/packages/api/src/bastion.pog) compile the same [destination policy](../../../pog/packages/api/src/bastion_policy.pog). The agent installs its DNS check directly on the TCP connection. It requires every answer for a customer-specified hostname to be public.

From the repository root, with Pog and the workspace dependencies installed, run

```sh
pnpm --filter @infrawrench/bastion-agent test
docker build -f app/packages/bastion-agent/Dockerfile -t bastion-agent:test .
```

Tests start both ends of a WebSocket and an echo server on loopback. On a Linux Docker host, set `BASTION_AGENT_TEST_IMAGE=bastion-agent:test` when running the tests to exercise the image against the same fixtures. The image runs as the unprivileged Node user.

## Environment

| Variable               | Required | Default | Notes                                          |
| ---------------------- | -------- | ------- | ---------------------------------------------- |
| `BASTION_TOKEN`        | yes      |         | The `iwb_…` token from the UI.                 |
| `INFRAWRENCH_URL`      | yes      |         | `wss://…/api/bastions/agent`                   |
| `HEARTBEAT_TIMEOUT_MS` | no       | `60000` | Force-close the WS if the backend goes silent. |
| `VERBOSE`              | no       | `0`     | Set to `1` for per-stream open/close logs.     |
