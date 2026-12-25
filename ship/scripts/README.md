# Desktop comparison on macOS

Run from the port worktree. Use the matching Electron checkout with pnpm dependencies installed. The example assumes Apple Silicon, the main Infrawrench checkout two directories above the worktree, and the compiler at ~/shipscript. Install Pillow in your Python environment. Allow Accessibility and Screen Recording for the terminal running the tests. Keep the desktop unlocked and avoid moving the mouse or typing during replay.

```sh
root="$PWD"
desktop="$(cd ../../app/packages/desktop && pwd)"
(cd "$desktop" && node_modules/.bin/electron-vite build --outDir .parity-out)
(cd ~/shipscript && cargo build && \
  CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER=/usr/bin/true \
  target/debug/shipc workspace run @infrawrench/ship-desktop "$root" --force)
python3 ship/scripts/compare.py ship/dist/comparison --desktop "$desktop" --build .parity-out
open ship/dist/comparison/index.html
```

The runner override lets Cargo build the native host without opening a normal session. The harness compiles an isolated copy of the generated desktop source with a startup route and fixture responses. It fails if the expected source patterns change. Electron uses a disposable profile and skips onboarding. Both applications run in dark mode with a 1280 × 820 capture area.

Use `--only electron` or `--only ship` to refresh route captures and `--screens home agents` to narrow them. Use `--only electron-events` and `--only events` for the Electron and native interaction sequences. Run `--only report` afterwards. Choose a fresh output directory for a clean full run.

For background comparisons, use `--only electron --background` and `--only ship --scene` separately. The Electron harness copies the main bundle into a temporary profile, verifies there is one matching window constructor and disables showing and focusing that window. It uses the installed desktop dependencies, preload and renderer. An unexpected visible window fails the run. The native scene drives its own offscreen window. Use the normal window suite when testing system focus, keyboard shortcuts or window chrome.

Each report row links to the full-size Electron, Ship and amplified difference images. The JSON scores use a pixel threshold and include text rendering differences. Check the screenshots and the Electron control lists before interpreting the scores. Reference errors and redirects get null scores.

## Comparing organization screens

Use the following commands after the local run. The second Electron build uses a temporary Vite configuration in the desktop package. The plugin supplies a simulated organization, the Settings responses in `organization.json`, and in-memory app policy changes. The build is for comparison only. Keep the normal Electron build separate.

```sh
python3 ship/scripts/build-fixture.py "$desktop"
python3 ship/scripts/compare.py ship/dist/comparison --desktop "$desktop" --only electron --organization
python3 ship/scripts/compare.py ship/dist/comparison --only ship --organization
python3 ship/scripts/compare.py ship/dist/comparison --only report
```

Run both organization captures with `--screens org-chat-list org-chat-empty` to exercise the ten-row sample and empty history. Use `--scene` on the Ship run. The replays archive the first chat, create an Opus chat, switch to Sonnet, return via All chats… and create a default chat from the sidebar. The final sidebar archive checks the Ship window against empty history below the title bar. The Electron fixture can leave the archived conversation URL selected, which the report excludes from pixel scores. Rebuild the fixture after editing `chat-list.json`.

The organization run covers Home, Chat, Costs and all 36 Settings sections. Run `--only ship --organization --screens org-chat settings-general` to open both panels from Home. The replay checks message block decoding, a submitted chat request, profile fields, a profile edit, a failed profile load after returning from Apps, and Retry. The Ship chat fixture posts to a loopback event stream. It pauses after the first Markdown section and again before saving history, using the same sample in `chat-reply.md` as the Electron fixture. The scene test checks that text appeared before completion, the completed reply stayed in place after reload and the transcript scrolls back to the top. The General scene also renders a synthetic avatar for spacing checks. It also exercises the Apps switches, Team → Apps → Back and the budget dialog. The Ship replay checks the focused accessibility element, Tab and Shift+Tab, and that reopening a cancelled dialog starts with an empty name. It verifies that entering 12.34 submits 1,234 cents with alerts at 80% and 100%. In Hosting it checks that Reset restores 300 seconds without sending an update and Save submits the edited timeout as a number. Use `--screens org-costs settings-team settings-hosting` to repeat these flows. The full Electron organization pass toggles each app off and back on. The corresponding Ship switches run under `--only events`.

To check populated Roles, Team and API Keys, run the Electron and Ship organization commands with `--screens settings-roles settings-team settings-api-keys`. The Roles replay opens New role and Edit, then verifies the create and edit request bodies using a temporary directory. It cancels deletion and checks that no DELETE request was sent. Use `--only ship --organization --screens roles-readonly` for the view without editing permissions. The fixture uses a reduced permission catalog. The role descriptions follow the system role definitions, while permission counts and all account data are synthetic.

The fixtures have no real cloud session. Settings responses cover the fields used by the captured screens. The Costs and Approvals clients also use simulated data. The report flags cloud errors for layout review. Local Costs and Savings show Electron’s sign-in error and are excluded from scores. The comparisons do not establish populated-account behavior, persistence across sessions, real synchronization, parameterized resource screens or every shortcut.

Run `--only ship --organization --screens account-tree` to exercise the account arrows in isolation. The two synthetic accounts have one resource and no resources respectively. The replay checks that both can expand independently, that collapsing restores the original tree, and that only the account and resource labels navigate. See **Account arrows** in the report’s interaction sequences.

The local Quantum readiness check writes two files into the temporary profile and verifies the empty document and filename collision behavior. The screenshot comparison does not exercise a populated inventory.

## Rendering without macOS window capture

The GPUI test renderer can save the application's own frames when macOS window capture is unavailable. Run the regular build above first. Cache the extra test dependencies once before the offline fixture build.

```sh
(cd ~/shipscript/target/ship_gpui_runner && cargo tree --features gpui_platform/test-support >/dev/null)
python3 ship/scripts/compare.py ship/dist/comparison --only ship --scene --organization --screens settings-general settings-paging settings-git settings-cost-visibility settings-config settings-billing settings-tag-keys settings-tag-policy settings-currency settings-jira settings-linear settings-github-issues settings-apps account-tree settings-roles org-costs settings-approvals settings-ai-attribution settings-hosting org-chat
python3 ship/scripts/compare.py ship/dist/comparison --only report
```

The report uses the newer of each window and scene capture. The fixture composites visible AppKit text fields over each scene and skips populated secure fields. This omits the window chrome and system caret. Keep the regular window and accessibility checks for text editing. The scene runner dispatches pointer and scroll events inside the isolated fixture. Its text actions call the same change handlers as native fields.

Notifications captures cover Slack, Teams, email, mobile push, SMS and voice, routing, subscriptions, and alerts. The replay checks that every panel changes and verifies the push preference request. The scene suite also checks the automatic exchange rate request and the GitHub resolution menu. The Costs run compares spend, usage, custom cadence, explicit periods, and the scrolled footer. The profile fixture uses an example address and captures the confirmation step without changing any account.

The scene replay for Apps checks the saved policy and sidebar after each of the six switches. It checks Settings for the five apps with their own settings groups, then restores every switch and compares the result with the starting view. The account tree replay distinguishes the disclosure arrow from the row link. The roles replay verifies the edited and created permission sets against simulated requests.

The AI Attribution replay opens and cancels Add source, opens Add dimension, selects Team and checks the submitted label, key and metadata keys against the fixture.

The Approvals scene denies a simulated pending request by ID and records the refreshed inbox. The budget replay switches to a populated email picker for the save test. It checks that a member email resolves to the user ID and that a permitted extra address remains an address.

Use `--organization --only electron --screens settings-tag-policy` and `--organization --only ship --scene --screens settings-tag-policy allocation allocation-readonly` with the normal output and desktop paths. Both use `allocation.json` for a child centre listed before its parent, mixed string and labelled dimensions, and priorities 2 and 5. The replay exercises a single swap, a virtual tag condition, creation at priority 6 and removal. Both renderers try a rejected policy, correct the same draft and save it. Compare the inline error, retained enforcement checkbox, updated compliance score and save button. The Ship run removes the second tag and saves again, verifies both request bodies and captures a reader without write access. All changes use the disposable profiles.

The Notifications replay checks email domain validation, push preferences and the scrolled weekly digest. It submits a quota of 75 percent and verifies the API receives 0.75. It also checks the time zone and recipient requests. The Tag Policy replay adds a requirement, enables enforcement, and checks that the existing tag and allowed values survive the save. All these writes go to isolated test handlers.

The Tag Keys replay rejects a lone wildcard, hides and filters a discovered key, and verifies that Save preserves the preferred key and existing prefix. Billing runs with simulated free and prepaid plans and checks the selected quantity in the checkout request. No payment service is contacted.

Config as Code uses an isolated Downloads folder. The replay checks the exported section list and file contents, rejects invalid input, and verifies that editing or changing the import mode invalidates a plan. The simulated Apply request must match the replacement preview. The Electron replay requires the test-only settings client and refuses to run these controls against a normal build.

Git uses simulated namespace and repository data. The scene rejects invalid, reserved and short names and checks claim, rename and visibility requests. The comparison includes the Billing destination after Upgrade. The Cost Visibility replay selects a non-owner role, assigns a saved filter, verifies the exact scope payload, reopens the editor, cancels and removes the fixture scope. Electron only runs these flows with the test-only settings client.

The AI dimension replay also checks label-to-key normalization, lowercasing edited keys and adding a metadata key with Enter. For browser and native comparisons, select the Team preset in the form and avoid the Team navigation item.

For Agent Credentials, include `settings-agents` in both organization runs. The fixture starts with no platforms, then loads a linked agent and a separate claimed agent. The native replay chooses a provider and checks that the PATCH contains only the provider-specific resource scope. The Cost Visibility check also compares the saved and reopened form areas so a successful request with a stale editor fails the run.

The Change Freezes replay checks required-name validation, submits a local start time, checks its UTC representation and the absence of an end time, then ends and deletes the fixture window. The desktop currently uses typed ISO dates. Electron uses the platform date control.

In the report, enable Overlay and drag the Ship opacity slider to compare the screenshots in place. Timestamps under each pair show when each image was captured. Scene captures omit the system caret and window chrome. Use the separate macOS event replay for native editing.

### Workflow editor and runtime

Install workspace dependencies with pnpm and put Bun on PATH. Build both Ship targets before running the tests. The workflow editor, checker and execution host are in `ship/packages/providers/src/workflows/`. The generated native host loads the provider SDKs and QuickJS runtime. Run these checks from the worktree.

```sh
node ship/scripts/check-web-budget.cjs --dashboard
python3 ship/scripts/compare.py ship/dist/comparison --only ship --scene --screens workflows
python3 ship/scripts/compare.py ship/dist/comparison --only ship --screens workflows
```

For paired editor, schedule preview, invalid timezone and first-run references, run the following command with the local Electron build from the first section.

```sh
python3 ship/scripts/compare.py ship/dist/comparison --only electron --background --screens workflows --desktop "$desktop" --build .parity-out
python3 ship/scripts/compare.py ship/dist/comparison --only report
```

Electron loads the installed Monaco peer from the local workspace for these captures. The harness waits for highlighted starter code before running the bundled example in a fresh profile. Ship runs its own starter in a separate temporary database. Compare the editor, highlighted starter, first-run logs and history separately.

For paired organization workflow captures, build the simulated desktop with `build-fixture.py`, then run

```sh
python3 ship/scripts/compare.py ship/dist/comparison --only electron --background --desktop "$desktop" --organization --screens workflow-cloud
python3 ship/scripts/compare.py ship/dist/comparison --only ship --scene --organization --screens workflow-cloud
python3 ship/scripts/compare.py ship/dist/comparison --only report
```

The paired scenes cover list selection, pending approval, invalid secret name, assignment and rotation. The native replay also verifies metadata refusal before a value write, assignment removal, confirmed deletion, a synthetic denial followed by a failed inbox refresh and a source-only run. All values are synthetic. The editor and run history occupy different heights in Electron and Ship.

The organization fixture also selects a GitHub repository, verifies its default branch, saves another branch, rejects a zero budget threshold and saves an 80% forecast trigger. A rename must omit the trigger field. All requests stay inside the fixture.

The scene replay uses the actual workflow schema in a temporary home. It waits for the active cron draft to resolve and checks the hourly UTC preview, a rejected timezone, the unchanged saved trigger and three 09:00 London runs. It saves the weekday schedule and a metric, advances the fixture to a due run, checks the cron output and switches back to manual. Only the scene fixture shortens the polling interval to 250 ms. It runs the starter manually, checks stored logs and output, checks an invalid draft without saving it, and covers failure, history, Stop, breakpoints, Step, Resume, a numeric prompt and delete confirmation. The native replay also clicks the line-number gutter to pause the actual worker before checking its result. A second profile exercises the organization save and run routes with mocked HTTP. Its runs arrive out of order and include a Git failure with warning logs, a duration inferred from timestamps and a budget run lasting over two minutes. Check the older logs under the current result in both profiles. The window replay uses macOS Accessibility to select, replace, undo and save multiple lines in the native editor. Keep that window in front during the replay.

### Scrolling and allocation rules

Run the organization scene with `--screens settings-tag-policy allocation allocation-readonly org-chat-list org-chat`. The Tag Policy replay drags the native scrollbar down and back up. It checks that the image changes during the drag and returns byte for byte to its initial state. The interaction report includes both intermediate images. The chat replay checks the position of earlier messages while the streamed reply grows past the viewport.

The allocation fixture exercises rule ordering with gaps in priority, dependent tag values, creation and removal. The read-only profile uses the same rules so the absence of editing controls can be compared directly.

The AI attribution fixture includes a LiteLLM proxy with a 30-day history limit. Both renderers open the provider form. The native replay also verifies a blocked 31-day save, switches off daily collection, and checks all fields of the 14-day request against the local fixture. The proxy URL and key are synthetic.

For currency and cost visibility, add `--organization --screens settings-currency settings-cost-visibility` to the Electron and Ship captures above. Use the organization build for Electron and `--scene` for Ship. The currency replay changes the automatic rate basis, checks an inverted date range, retries a rejected rate edit, changes the pair and confirms deletion. Both apps receive the same synthetic CSV in `currency.json`. Ship substitutes the file selection result, so this exercises preview and import without opening a system dialog. The replay checks that mixed rows require explicit consent before importing valid rows. All writes stay in the fixture.

The visibility replay supplies a child cost centre before its parent, selects it alongside a connected account, rejects the first save and retries with both selections intact. Check the saved role summary against the full parent and child path.

The organization scene for `org-costs` scrolls the dialog to its lower limit in both renderers. The Ship replay switches the first threshold to Forecast, checks the 1–1000 bounds, submits two invalid addresses, adds the same member twice with Enter and adds an external address with the button. It checks that only the two intended recipients and the chosen threshold types reach the fixture. The report includes the menu, error and recipient states under Budget thresholds and recipients.

The macOS date fields in `org-costs` and `settings-currency` include their calendar buttons in the scene bitmaps. Run the compiler's `tests/fields.m` using its first-line command to exercise the live AppKit field editor and popover. Repeat with `/tmp/ship-fields -AppleLocale en_US` to cover a different display order. A scene input command sets the ISO model value directly and does not exercise the calendar popover.

### Budget cost filters

Rebuild the comparison Electron bundle with `build-fixture.py` after changing the cost client or `allocation.json`. Capture `--organization --screens org-costs` for both hosts, adding `--scene` for Ship. The Ship query parser has its own tests in `ship/packages/ui/src/components/dashboard/query/`. Run them with `shipc test`.

Both fixtures enter an incomplete query, correct it, switch to rows, open the provider picker and save the rows as Cloud scope. Electron's prompt gets a synthetic answer. Ship types into the inline form. The native replay additionally exercises picker keys, checks the normalized query, reopens the dialog, reapplies the saved filter and checks that a failed parse cannot submit the previous valid scope. The final request must contain the saved ID alongside a service value containing a comma and a virtual tag presence condition. All fixture changes are local to the test.

### Browser budget and secret editor replays

Build the workspace with `shipc workspace build . --force` from the worktree. With the desktop dependencies installed in the main checkout, run

```sh
node ship/scripts/check-web-budget.cjs
```

An optional PNG path captures the final modal. The replay uses a temporary Electron profile and blocks HTTP and HTTPS. It checks that the production web bundle mounts, then mounts the compiled budget modal with local account and filter callbacks. It checks invalid and pending submissions, keyboard selection, tag selection preservation, saved filter creation and reuse, and the exact inline filter payload. A second view mounts the compiled workflow secrets editor with synthetic callbacks. It checks password masking, validation, rotation cancellation and explicit deletion confirmation. Neither replay contacts live services.
