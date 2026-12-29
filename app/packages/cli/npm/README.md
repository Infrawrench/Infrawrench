# @infrawrench/cli

The `infrawrench` command without the desktop app. It talks to Infrawrench
Cloud, so you can read costs, resources, dashboards, alerts and environment
files from a terminal, a CI job or a server.

```sh
npm install -g @infrawrench/cli
infrawrench login
infrawrench costs
```

Or run it once without installing anything:

```sh
npx @infrawrench/cli whoami
```

It needs Node.js 22 or newer and has no dependencies. If you don't want Node,
the same CLI comes as a single executable and as a Debian package:

```sh
curl -fsSL https://infrawrench.com/cli/install.sh | sh
```

See the [CLI documentation](https://infrawrench.com/docs/features/cli) for
every command, and `infrawrench help` for the full list.

## Sign-in

Run `infrawrench login` to sign in to your Infrawrench Cloud organizations.
The CLI keeps its own session in `~/.config/infrawrench-cli` on Linux,
`~/Library/Application Support/infrawrench-cli` on macOS and
`%APPDATA%\infrawrench-cli` on Windows. Set `INFRAWRENCH_CONFIG_DIR` to use a separate profile.

## License

Business Source License 1.1. See `LICENSE`.
