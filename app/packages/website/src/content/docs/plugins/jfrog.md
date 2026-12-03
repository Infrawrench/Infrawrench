---
title: JFrog
description: Manage a JFrog Platform (cloud or self-hosted), including Artifactory repositories with an artifact browser, builds, Xray watches, policies and violations, users, groups, permissions and access tokens, and chart its storage.
sidebar_order: 50
---

Connect a JFrog Platform, on JFrog Cloud or self-hosted, to manage its Artifactory repositories, security scanning and identities from one place.

## What you can manage

- **Platform**: the account opens on the platform itself, with the Artifactory version, license and add-ons, the storage summary (artifacts, binaries, deduplication savings, file store capacity and usage) and the largest repositories. **Refresh storage summary** asks Artifactory to recalculate it. The Metrics tab charts the same figures, and capacity runway tracks the file store's used space against its capacity.
- **Repositories**: local, remote, virtual and federated repositories with their package type, patterns, Xray indexing and storage use.
  - **Create** a repository: pick the class and package type. A remote one takes its upstream URL, a virtual one its member repositories from a list.
  - **Edit** its description, notes, include and exclude patterns, Xray indexing, blackout, upstream URL, offline mode, cache period, members and default deployment repository, or delete it.
  - The **Files** tab browses its artifacts and lets you upload files, create folders and delete paths (a remote repository shows its cache).
  - **Zap cache** clears a remote repository's cached metadata.
  - **Recalculate index** rebuilds the index of npm, PyPI, Helm, Debian, RPM, NuGet, Alpine, Cargo, Conda, CRAN, Conan, CocoaPods, Terraform, Pub, Swift and Opkg repositories.
  - The repository URL is an output you can export as `ARTIFACTORY_REPOSITORY_URL`.
- **Builds and build runs**: build info your CI publishes. Each build shows its 25 most recent runs. A run shows when it started, how long it took, the agent, the commit and branch, and its modules and artifacts. Delete a run or a whole build (artifacts are kept).
- **Xray watches**: the repositories and builds each watch scans and the policies it applies. **Enable**, **Disable**, edit the description or delete.
- **Xray policies**: security, license and operational-risk policies with each rule's criteria and actions (block downloads, fail builds, notify). Edit the description or delete. A policy no watch uses is flagged under potential savings, because it is never enforced.
- **Xray violations**: the 100 most recent violations with severity, issue, the watch that raised them, infected components and impacted artifacts.
  Past 50,000 matching violations, Xray can refuse the usual violations search. Infrawrench then reads the 100 most recently updated through the newer cursor search, which needs Xray 3.152.0 or later with the system property `server.api.v2.violations.enabled` set to `true` (self-hosted, in `system.yaml`). Without it, Infrawrench asks the usual search for the violations created in the last 30 days, then the last day, which match fewer violations. Only when those are refused too does the violations section show the error.
- **Access tokens**: every token (with an admin token) or just your own: subject, scope, issue, expiry and last use. **Create** a token for a user you pick, with a scope (user, admin, or one group's permissions), lifetime and refreshability. The value is shown once and kept as a secret output. **Revoke** a token. Expiring tokens appear on the expiry radar, and an admin token that never expires is flagged as a posture finding.
- **Users**: email, admin, realm, status, groups and last login. Create users, edit email, admin, groups, password, UI access and profile settings, or delete them.
- **Groups**: members, auto-join and admin privileges. Create, edit (including adding and removing members) or delete.
- **Permissions**: every permission target with its repository, build and release-bundle targets and the actions it grants to each user and group. Delete a permission.

## Connect your account

1. Copy the **Platform URL** from your browser, for example `https://acme.jfrog.io` (a trailing `/ui` or `/artifactory` is removed for you).
2. Create an access token. For full coverage, open **Administration** > **User Management** > **Access Tokens** > **Generate Token**, choose **Admin** as the scope and copy the token. A user's identity token (**Edit Profile** > **Generate an Identity Token**) also works but only sees what that user may see. Users, groups, permissions and the storage summary need an admin token.
3. For a self-hosted platform signed by a private CA, paste the CA certificate under **Advanced options**.

![JFrog Add-account form with the platform URL and access token filled in](https://agent-assets.infrawrench.com/docs-screenshots/plugins/jfrog/add-account.png)

**Check credentials** tests repositories, storage, builds, Xray, users and groups, permissions and tokens separately, so you can see which parts a narrower token reaches.

![JFrog platform detail page showing the storage summary and the largest repositories table](https://agent-assets.infrawrench.com/docs-screenshots/plugins/jfrog/platform.png)

![JFrog repository Files tab browsing a Maven repository's folders](https://agent-assets.infrawrench.com/docs-screenshots/plugins/jfrog/repository-files.png)

## Vulnerability findings

Infrawrench shows the CVEs JFrog Xray has found in your artifacts in the vulnerability inventory, whether or not a watch or policy covers them.

- **What is read**: for every local, remote and federated repository with **Xray Indexing** on, every scannable artifact, up to 1,000 repositories and 10,000 artifacts in total. Past either, the source shows an error and keeps the findings it last read. Scannable means Docker and OCI image manifests, and the package files of Maven, Gradle, npm, PyPI, NuGet, Go, RPM, Debian, Alpine, RubyGems, Composer, Cargo, Conda and Helm repositories. Each security issue shows its CVE (or Xray id), severity, CVSS score and vector, and, on newer Xray versions, the affected package, its installed version and the fixed version Xray reports. Generic and virtual repositories are skipped. Because of these limits the list is marked partial.
- **What you need**: Xray in your JFrog subscription, and a token with Read on the indexed repositories. An admin token reaches every repository. Without Xray, or when the token is refused, the inventory says so instead of showing an empty list.
- **How findings match running resources**: Docker and OCI images are reported as `<platform host>/<repository key>/<image>` with the manifest digest and tag, the way JFrog's default repository path method pulls them. So a Kubernetes pod or ECS task running `acme.jfrog.io/docker-local/team/api:1.4.0` is matched to the image's findings. A platform set up for the Docker subdomain method (`docker-local.acme.jfrog.io/team/api`) is not matched. Other packages are listed as packages in their repository.

## Tips and limits

- Artifactory only recalculates storage figures now and then, so the Metrics tab builds its history from Infrawrench's own readings.
- Folder sizes need Artifactory Pro or higher. On other editions the Files tab still lists folders and files, without sizes.
- Builds need Artifactory Pro or JFrog Container Registry, and Xray needs it in your subscription. Without them those sections are simply empty.
- JFrog never shows a token's value again after creation, so only tokens created from Infrawrench have a value to export.
- For watches and policies you can change the description and state here. Edit build rules and resource filters in JFrog.
- JFrog has no public billing API, so there is no cost data.
- Provider status comes from JFrog Cloud's status page and only concerns JFrog Cloud. A self-hosted platform is never affected by those incidents.
- A [bastion](../features/bastion-vms.md) can carry this account's calls to a public platform URL. A platform on a private address isn't reachable through one.
- [Export to Terraform](../features/terraform-export.md) writes repositories (as the per-package-type `artifactory_local_*`, `artifactory_remote_*` and `artifactory_virtual_*` resources) and internal users for the `jfrog/artifactory` provider, with import ids.

## Quantum readiness

Platform hostnames are listed as endpoints in the quantum readiness inventory.
