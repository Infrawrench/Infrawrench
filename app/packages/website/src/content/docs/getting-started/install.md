---
title: Install infrawrench
description: Choose the infrawrench desktop app or web app, install or sign up, and get to an empty workspace.
sidebar_order: 1
---

Infrawrench comes in three forms. Desktop and web have the same plugins, resource views and features. The difference is where your credentials live and how you sign in. Mobile is a companion to your cloud organization with a smaller set of features. For the full comparison, see [Desktop, web, and mobile](../core-concepts/desktop-vs-web.md).

- **Desktop app:** local-first. You can work locally without signing in to Infrawrench Cloud. When you connect a local account, your computer stores its credentials and contacts the provider directly.
- **Web app:** hosted and multi-user. Sign in with email or SSO, invite your team, share an organization.
- **[Mobile app](../features/mobile-app.md):** iOS and Android companion to your cloud org, with dashboards, resource browsing, chat, terminals and push notifications on the go.

You can start with either and link them later.

## Desktop app

### Download

Choose a download for your computer's processor.

- On **macOS 13 or later**, use the Apple silicon or Intel `.dmg`.
- On **Windows**, run the x64 or ARM64 `.exe` installer.
- On **Linux**, choose the x86-64 or ARM64 AppImage or Debian package. A snap is available for x86-64. Snap installs the shell command automatically. Open the app from the desktop menu or run `infrawrench --desktop`.

![Download page with platform buttons](https://agent-assets.infrawrench.com/docs-screenshots/getting-started/install/download-modal.png)

Infrawrench v3 saves local account credentials in the macOS Keychain, Windows Credential Manager or a Linux Secret Service such as GNOME Keyring. Keep that store available and unlocked when adding or using a local account.

### First run

The first time you open the app, choose how to start.

- **Sign in to Infrawrench Cloud** opens your browser. When you return, choose an organization to sync your workspace across devices. You can also choose **Use locally for now** to stay signed in and work locally.
- **Continue without an account** opens a local workspace. You can sign in later from the sidebar.

If you have no organizations, select **Create an organization** and finish setup in your browser. The desktop app keeps checking until your organization appears. Select it to continue.

If you started setup elsewhere, select **I created one, check again** once to start the same automatic checks. **Cancel** stops checking without signing you out. If the app couldn't load your organizations, select **Try again**.

![First-run welcome screen listing the cloud perks with Sign in and Continue without an account buttons](https://agent-assets.infrawrench.com/docs-screenshots/getting-started/install/welcome-screen.png)

Either way, next you click **Manage accounts**, then **Add account**, to connect your first cloud or service. See [Add your first account](./add-first-account.md).

### SSH keys

- **macOS / Linux:** keys in `~/.ssh/` are picked up automatically for the [SSH terminal](../features/ssh-terminal.md).
- **Windows:** Pageant is supported if it's running. Keys added to Pageant show up in the key picker.

### Updates

To upgrade from v2, choose **Restart now** when Infrawrench offers v3. If you installed the app through a package manager, use it to upgrade. Keep Infrawrench in the same location so the existing `infrawrench` command continues to work. You may need to sign in to the desktop again.

- On **macOS**, if Infrawrench closes without reopening, open it from Applications. Look for the red wrench icon. If the app still reports v2, quit it and use the [Mac download](https://github.com/Infrawrench/Infrawrench/releases/latest) for your processor to replace it in the same location.
- On **Windows ARM64**, v2.8.0 can fail to start or report a missing `@libsql/win32-arm64-msvc` module. Run the [v3 ARM64 installer](https://github.com/Infrawrench/Infrawrench/releases/latest/download/Infrawrench-setup-windows-arm64.exe) over the existing installation. Keep your profile and shell command in place.

Your v2 local accounts appear as **v2 snapshot** entries. Open a snapshot and choose **Reconnect in v3**. Confirm the provider and account name, then enter credentials for the new connection. The original inventory stays available alongside the live account. This step only applies to local connections.

On macOS, v3 checks for updates when it starts and every four hours. When a download is ready, Infrawrench asks if you want to restart.

- **Restart now:** quits and reopens on the new version.
- **Later:** the update is applied the next time you quit Infrawrench.

On Windows or with a Linux AppImage, choose **Download update** to open the matching installer in your browser. On Linux, quit Infrawrench, replace the previous AppImage at the same path and make it executable. This keeps the shell command working.

On macOS, the prompt can show up a little while after the download finishes. If an update can't be prepared (most often because the disk is full), Infrawrench tells you what went wrong and tries again at its next check.

![Update-ready dialog showing the version number with Later and Restart now buttons](https://agent-assets.infrawrench.com/docs-screenshots/getting-started/install/update-ready-dialog.png)

### Command line

The standalone CLI has its own cloud sign-in. Install it from the native app, npm, APT or a single executable. See [Command-line interface](../features/cli.md#install-without-the-desktop-app).

## Web app

### Create an account

1. Go to [app.infrawrench.com](https://app.infrawrench.com). There's no separate sign-up page. If you're signed out, you're sent straight to a hosted sign-in page on its own domain, where you choose email, Google or Microsoft.
2. Sign in or create your account there. You come back to Infrawrench when it's done.
3. On first sign-in you're asked to **Create your organization**. Pick a name you're happy with, since it shows in the workspace switcher.
4. Next you're asked **Which apps will you use?** Every [app](../features/home.md) is ticked to begin with. Untick the ones you don't expect to use and they are turned off for the organization: hidden from Home, the sidebar and spotlight, and their tools kept from chat and MCP. Leaving everything ticked changes nothing. An owner or admin can change it later under **Settings > Apps**.
5. Then **Choose your plan**: **Free** ($0) or **Pro** ($50 / seat / month, with a 1-month free trial). **Continue with Free** is fine. You can upgrade later from **Settings > Billing**. See [Billing and plans](../team-and-billing/billing-and-plans.md).

Finish sign-up in the same browser you started in. Verifying your email can send you to your inbox and back, and if you land in a different browser (say, a link opened inside a mail app), you'll see a **Sign-in could not be completed** page and have to start again. Taking your time is fine. Switching browsers halfway isn't.

![The "Create your organization" onboarding screen with a name typed in](https://agent-assets.infrawrench.com/docs-screenshots/getting-started/install/onboarding-1-create-dark.png)

![The "Which apps will you use?" onboarding screen, with Incident response and Automation unticked](https://agent-assets.infrawrench.com/docs-screenshots/getting-started/install/onboarding-3-apps-picked-dark.png)

### After sign-up

You land on an empty dashboard with no accounts in the sidebar yet. Next:

- **Add an account:** connect a cloud or service so infrawrench can list your resources. Start with [Add your first account](./add-first-account.md).
- **Invite your team** (optional): see [Organizations and invites](../team-and-billing/organizations-and-invites.md).

### Free vs paid

The free tier includes:

- 1 user
- Up to 3 connected accounts
- No audit log, no API keys

Paid ($50 / seat / month, starting with a 1-month free trial) removes those limits and adds the [audit log](../team-and-billing/audit-log.md) and [API keys](../team-and-billing/api-keys.md). See [Billing and plans](../team-and-billing/billing-and-plans.md).

## Use both together

You can link the two apps so the same workspace is available in both. Credentials stay encrypted at rest on both sides.

- **Desktop to web:** in the desktop app open **Settings > Cloud sync**, click **Link account**, sign in through your browser, and pick the organization to sync into.
- **Web to desktop:** install the desktop app, sign in to the same organization from **Settings > Cloud sync**, and your resources come down so you can work offline. Both stay in sync when you reconnect.

You can unlink any time. The desktop copy isn't deleted.
