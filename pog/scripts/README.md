# Browser and native UI checks

Run these commands from the repository root after the [workspace setup](../README.md). All replays use synthetic accounts.

## Chromium

The browser suite runs the compiled web app in a temporary Playwright context. It serves fixture responses in memory, including streaming events, WorkOS redirects and terminal messages. It never needs a personal Chrome profile. Use the Playwright Chromium binary, installed Google Chrome, or set `CHROMIUM_PATH` to a Chromium executable.

```sh
VITE_POSTHOG_KEY=phc_test pnpm --filter @infrawrench/web build
VITE_POSTHOG_KEY=phc_test node --experimental-vm-modules --test pog/scripts/check-web-session.mjs
bun test ./pog/production ./pog/scripts/catalog.test.mjs
pnpm --filter @infrawrench/web test:browser
```

Run a smaller set when diagnosing a failure.

```sh
node pog/scripts/check-web-budget.cjs --components
node pog/scripts/check-web-budget.cjs --session
node pog/scripts/check-web-budget.cjs --agents,terminal
node pog/scripts/check-web-budget.cjs --account-new,account-detail
```

`--components` covers the account and budget forms, billing, workflow secrets, approvals and the provider picker. `--session` checks organization switching, workspace interactions and logout. Named replays run in suite order in one browser session. See `web-session.cjs` for the available names. A terminal replay deliberately tests a real pointer click, keyboard input and paste in the sandboxed frame.

## macOS

Use the current Pog compiler, Xcode command line tools, Rust and Python 3 with Pillow. Build the web target first for the database schema used to create temporary profiles. The native fixture uses Cargo offline, so fetch the desktop dependencies on the first run. Pass `--compiler /path/to/pog` to the Python commands if the compiler checkout is outside `~/pog`.

```sh
python3 pog/scripts/check_parity.py
python3 -m unittest discover -s pog/scripts
pog workspace build . --filter @infrawrench/pog-desktop --target rust --platform macos --force
cargo fetch --manifest-path pog/dist/infrawrench__pog-desktop/Cargo.toml
python3 pog/scripts/compare.py pog/dist/comparison --scene --screens home workflows
python3 pog/scripts/compare.py pog/dist/comparison --scene --organization --screens org-dashboard org-costs settings-team
```

A scene renders the GPUI window and its AppKit controls in the background. Add `--accessibility` to collect role, name and bounds for native controls. Use `--scrollbars always` for permanent scrollbars or `--scrollbars system` to inherit the system setting. The default requests overlay scrollbars for this process only. Use `--keep-going` to collect failures across independent scenes.

Omit `--scene` to use a normal window when testing system focus, shortcuts or window chrome. macOS may require Screen Recording and Accessibility access for that mode. Use `python3 pog/scripts/preview.py --screen /home` for interactive inspection. The fixture has its own HOME, database and password store.

```sh
python3 pog/scripts/compare.py pog/dist/comparison --only events --scene
python3 pog/scripts/compare.py pog/dist/comparison --organization --tools --scene --accessibility --keep-going
python3 pog/scripts/compare.py pog/dist/comparison --organization --scene --screens workflow-cloud
python3 pog/scripts/compare.py pog/dist/comparison --scene --screens workflow-pins
```

The event replay has a fixed set of local and organization interactions. The tools replay derives its list from the product catalog and the active routes. Synthetic data for the screens live in this directory. Rebuild the macOS target after changing Pog code. Rebuild the web target after changing the shared database schema.

## Saved comparisons

Capture screens without a baseline to exercise the assertions and inspect `*.scene.png` or `*.pog.png`. The optional HTML report compares captures with saved references in the same output folder.

For each screen named `home`, for example, provide `home.reference.png` and `home.reference.json`. The JSON contains the expected hash route and text, such as `{"route":"#/home","text":"Home"}`. Control, request and popup checks use additional reference data when available. Keep the same viewport and scrollbar setting for both captures. Use the same screen and organization flags for the report as for the capture.

```sh
python3 pog/scripts/compare.py pog/dist/comparison --only report --screens home
open pog/dist/comparison/index.html
```

`coverage.json` records missing pairs and unregistered states. The replay index marks a stale or interrupted capture so it cannot count as a new pass.
