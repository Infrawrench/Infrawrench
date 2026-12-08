---
title: Quantum readiness
description: An inventory of the RSA and elliptic-curve cryptography in your infrastructure, with each asset's quantum status and priority, endpoint probes for hybrid key exchange, and a CycloneDX CBOM export.
sidebar_order: 12
---

A large enough quantum computer breaks RSA, Diffie-Hellman and elliptic-curve cryptography. Moving off them starts with knowing where they are used. Quantum readiness lists the public-key cryptography in your infrastructure, says which of it is vulnerable, and orders it by what to move first.

It reads what your accounts already sync, so it makes no extra provider API calls. The one thing it does over the network is the [endpoint probe](#endpoint-probes), which you can turn off.

<insert [Quantum readiness tab showing the summary: counts by status (vulnerable, hybrid, post-quantum, unknown), counts by priority, and the NIST timeline with its source line] here>

## What is inventoried

Three sources feed the inventory. Every asset names its source, and one source never changes another's result.

| Source         | What it reads                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Infrastructure | Fields of your synced resources that say which cryptography a resource uses: a certificate's key algorithm, a key management key's type, a load balancer's TLS policy, an SSH key's type. |
| Endpoints      | What an endpoint negotiates in a TLS or SSH handshake. See [Endpoint probes](#endpoint-probes).                                                                                           |
| Held keys      | Keys Infrawrench holds for your organization: your [SSH keys](../team-and-billing/ssh-keys.md), the SSH host keys you trusted, and SSH tunnel keys.                                       |

Which fields count is decided by each provider's plugin, so coverage grows as plugins do. A named TLS policy is read as the key exchange groups it offers, so a policy that adds a hybrid group shows as hybrid and one that does not shows as vulnerable.

No key, certificate or secret is stored for the inventory. A certificate or public key is read for its algorithm and size and nothing else is kept. Held keys are described by what is already stored about them (a type and a fingerprint), and nothing is decrypted to classify them. That is also why a trusted SSH host key shows as unknown until its host is probed: only its fingerprint is stored.

## Statuses

| Status       | Meaning                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Vulnerable   | RSA, DSA, Diffie-Hellman, ECDSA, ECDH, Ed25519, Ed448, X25519 or X448.                                                  |
| Hybrid       | A classical and a post-quantum algorithm together, such as `X25519MLKEM768` for TLS or `mlkem768x25519-sha256` for SSH. |
| Post-quantum | ML-KEM, ML-DSA, SLH-DSA, LMS or XMSS on their own.                                                                      |
| Not affected | Symmetric ciphers and hashes.                                                                                           |
| Unknown      | The algorithm could not be read.                                                                                        |

Unknown is not safe. A value that could not be read, a policy the plugin has no entry for, and a field the provider did not report all count as unknown. They are shown and counted on their own, never folded into another status.

## Priorities

| Priority | What                                          | Why                                                            |
| -------- | --------------------------------------------- | -------------------------------------------------------------- |
| 1        | Key exchange and encryption                   | Traffic and data recorded today can be decrypted later.        |
| 2        | Certificates, SSH host keys and stored keys   | Long-lived keys that other things trust.                       |
| 3        | Short-lived signatures, such as SSH user keys | They matter only once an attacker can forge them in real time. |
| 4        | Everything already hybrid or post-quantum     | Nothing to migrate.                                            |

The list is sorted by priority, then by status with vulnerable and unknown first.

## Reading the tab

Click **Quantum readiness** in the sidebar, on web or the desktop app. From top to bottom the tab has:

- **Summary**: a count for every status, zero or not, then a count for each priority. Dismissed assets are counted on their own chip and in no other.
- **Timeline**: the published deadlines, each with a link to its source. See [Timeline](#timeline).
- **Infrastructure assets**: one row for each place a synced resource or a probed endpoint uses public-key cryptography. A row shows where the asset is, its algorithm, usage, status, priority, how confident the reading is, and its source. A resource's name opens the resource. Under the algorithm the row prints what else is known: the provider's own name for a policy, the groups a policy offers, a fingerprint, when an endpoint was last checked.
- **Endpoints**: see [Endpoint probes](#endpoint-probes).
- **Held keys**: the same table for the keys Infrawrench holds for you.
- **GitHub repositories**: the repositories you listed for scanning, with what each scan found. See [Code on GitHub](#code-on-github).
- **Repositories**: a link to your organization's Cryptography page on ombud.io, when you have a namespace there.
- **Settings**: for people with `org:settings:write`.

The filters above each table narrow it by status and priority. The infrastructure table can also be narrowed by source (synced resource or endpoint probe) and by account. **Show dismissed** swaps the table to the assets you dismissed. When a table has more rows than it shows, a line under it says how many there are.

<insert [Infrastructure assets table of the Quantum readiness tab with the status, priority, source and account filters above it, rows showing a load balancer TLS policy (vulnerable, priority 1, source "Synced resource") and an endpoint (hybrid, source "Endpoint probe"), each with a Dismiss button] here>

## Timeline

The summary prints the published deadlines with the document each comes from:

- **NIST IR 8547** (final, 27 October 2026): quantum-vulnerable public-key cryptography is deprecated after 2030 and disallowed after 2035, whatever the key size. [Source](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf).
- **US federal high value and high impact systems** (Executive Order 14412 and OMB M-26-15, as cited in NIST IR 8547 section 4): post-quantum key establishment by 31 December 2030 and signatures by 31 December 2031.
- **CNSA 2.0** (FAQ version 2.2, October 2026), for US National Security Systems: required in new acquisitions from 1 January 2027, equipment that cannot support it phased out by 31 December 2030, mandated by 31 December 2031.

NIST's dates bind US federal systems. For everyone else they are the reference schedule.

## Endpoint probes

No provider API reliably says what an endpoint negotiates, so Infrawrench asks the endpoint. A probe runs a handshake and records the result:

- **TLS**: the TLS version, the key exchange group, whether the server accepts a hybrid group, and the certificate's key algorithm and size.
- **SSH**: the server's banner and the key exchange and host key algorithms it lists. No authentication is attempted.

<insert [Endpoints section of the Quantum readiness tab: a table of hosts with protocol, origin (discovered or manual), status chips (hybrid, vulnerable, unreachable), last checked time and a "Probe now" button] here>

### Which endpoints

Only your organization's own:

- Hostnames your synced resources expose, such as a load balancer's DNS name or an app's default domain.
- SSH hosts you already connect to: hosts whose key you trusted, and SSH tunnel hosts.
- Endpoints someone with the `org:settings:write` permission adds by hand.

Discovered endpoints follow your resources: one appears when a resource does and goes when nothing names it any more. You can turn a discovered endpoint off. Endpoints added by hand stay until you remove them. At most 500 discovered endpoints are kept per organization; the page says how many were left out.

**Add endpoint** takes a hostname, a host and port, or an `https://` address, with the protocol (TLS or SSH) and an optional port. The port defaults to 443 for TLS and 22 for SSH. A wildcard or a plain `http://` address is refused, because there is nothing to probe. You can add up to 100 endpoints by hand. Each row has **Turn off** and **Turn on**; an endpoint added by hand also has **Edit** and **Remove**. Pointing an endpoint at another host, port or protocol drops what was seen at the old one.

Each row shows the endpoint's status, when it was last checked, and what the probe saw: the TLS version, the key exchange group and whether a hybrid group was accepted, the certificate's key, and for SSH the first key exchange methods the server lists.

### Safety rules

- A probe connects only to public addresses, checked on the address it actually connects to. A private or internal address is refused.
- No credentials are sent and nothing is requested past the handshake.
- Nothing of the reply is stored except the fields above.
- Each endpoint is probed on schedule at most once a day, with a daily cap per organization. **Probe now** runs one probe at once, at most once a minute per endpoint, and needs `resources:write`.

An endpoint a probe cannot reach (a private address, a refused connection, a timeout) shows as **Unreachable**. That says nothing about its cryptography, so it never counts as vulnerable. To check an internal host, run the probe from your own machine with the CLI.

A server that answers a hybrid offer with a classical group has not ruled a hybrid out, so it shows as unknown, not vulnerable.

### Turning probes off

**Settings** in the tab has a switch for probing, for people with `org:settings:write`. With it off, no scheduled probe runs and **Probe now** is refused. Results from earlier probes stay in the inventory.

After a probe, **Probe now** on that endpoint waits out the minute before it can be pressed again. If the server refuses a probe (probing is off, the endpoint is off, or the minute is not up), the tab shows the reason it gave.

## Dismissing an asset

Some classical cryptography is staying for now, and you know it. **Dismiss** takes an asset off the list and out of the counts, with an optional note. It needs `resources:write`.

A dismissal is not a delete. The asset keeps being computed. Tick **Show dismissed** above a table to see the dismissed assets with the note and who dismissed each, and **Restore** puts one back. A dismissal is tied to the asset's location and algorithm, so a key rotated to a different algorithm is a new asset and shows again.

<insert [Dismissed section of the assets list with one RSA-2048 certificate row, its note "Rotates with the March renewal", the name of who dismissed it and a Restore button] here>

## CBOM export

**Download CBOM**, at the top of the tab, saves `cbom.cdx.json`: the inventory as a [CycloneDX](https://cyclonedx.org/capabilities/cbom/) 1.7 cryptography bill of materials, for a compliance tool or an auditor. Every asset is in it, dismissed ones included, and so is what the scans of your [GitHub repositories](#code-on-github) found, with each file named `github.com/<owner>/<name>/<path>`. It carries algorithms, sizes and where each was found, and no key or certificate.

## Code on ombud.io

Repositories on [ombud.io](./git.md) have their own cryptography inventory, shown on the forge. The tab links to your organization's Cryptography page there and shows no counts of its own, because the forge decides who can read each repository.

**Settings** in the tab also sets how severe RSA or elliptic-curve cryptography that a change introduces is in a review, unless a repository says otherwise: a note, should fix or must fix. It needs `org:settings:write`.

On the forge, three things read a repository's code, and their results are kept apart and labelled:

- **The cryptography check** reads every version of every branch with no model and reports what the version introduces, under **Static checks** on the branch's page. See [Static checks](https://docs.ombud.io/collaboration/branches#static-checks).
- **The Cryptography tab** of a repository is the same scanner over the default branch: the inventory, with dismissals, a CBOM download and **Scan now**. See [Cryptography](https://docs.ombud.io/collaboration/branches#cryptography).
- **AI** works on top of both and never replaces either. The [cryptography reviewer](https://docs.ombud.io/collaboration/branches#the-cryptography-reviewer) assesses a version's findings and looks for uses the check missed, and [Assess with AI](https://docs.ombud.io/collaboration/branches#assess-with-ai) does the same reading for the inventory: whether a use is real code or a test, what its key protects and for how long, and a step to migrate it. A model's assessment is shown beside the static result, marked AI. It cannot change, downgrade or dismiss one.

## Code on GitHub

Repositories on GitHub are scanned through the same **GitHub App** your organization connected for [pull request checks](./pr-checks.md) and [GitHub issues](./github-issues.md). There is no token to paste. The app needs **Contents: read**, which pull request checks already ask for.

<insert [GitHub repositories section of the Quantum readiness tab: two repositories with their default branch, "Scanned 3f9c2ab on ..." line, vulnerable and unknown count chips, a "Partial scan" badge on one, and Scan now, Turn off and Remove controls; one repository expanded to show its assets table with file path and line, algorithm, usage, status, priority and a "Static analysis" source chip] here>

### Choosing repositories

In the **GitHub repositories** section of the tab, pick a repository under **Add a repository** and choose **Scan this repository**. The list offers the repositories your GitHub App installations can see. It needs `org:settings:write`, and an organization can list up to 100 repositories. The first scan starts within a minute.

After that, a repository is scanned again whenever its default branch moves. **Scan now** asks for a scan without waiting for a push; it needs `resources:write`, and is refused while a scan is waiting or running and within a minute of the last one. **Turn off** stops the scans and keeps what the last one found. **Remove** takes the repository and its scans off the list. Press **Refresh** to read the result of a scan you asked for.

### What a scan does

The scan reads the default branch's files as text, with the same static scanner that runs on ombud.io and in `infrawrench crypto scan`. Nothing from the repository is run.

- **Source code**: calls into the cryptography libraries of JavaScript and TypeScript, Python, Go, Java and Kotlin, Rust, C and C++, C#, Ruby, PHP and Swift. A call counts only when the file also imports the library, and commented-out code never counts.
- **Keys and certificates**: PEM and DER certificates and public keys, OpenSSH public keys, `authorized_keys` and `known_hosts`.
- **Configuration**: `sshd_config` and `ssh_config`, nginx, HAProxy, Envoy and OpenSSL group lists, `openssl` and `ssh-keygen` commands in scripts and Dockerfiles, and cert-manager certificates.
- **Terraform**: the attributes each provider's plugin marks as carrying an algorithm, such as a key's type or a load balancer's TLS policy.
- **Dependencies**: a cryptography library named in `package.json`, `go.mod`, `requirements.txt`, `Cargo.toml` or `pom.xml`, as a low-confidence signal at priority 4.

Every asset found this way is labelled **Static analysis**. A model's opinion is never mixed into it.

What is kept for each asset is its algorithm, the file and line, and the matched call, at most 200 characters. File contents are not stored. A scan remembers its result for each unchanged file, so a push only reads the files it changed.

### What a scan leaves out

A scan says what it did not read. Files in `node_modules`, `vendor` and similar directories, lockfiles, binary files, generated files and files over 1 MB are skipped, and a scan reads at most 20,000 files and 256 MB. When a scan hits one of those limits its row shows **Partial scan**; hover it for the limits it hit and how many files were skipped for each reason. A partial scan is not a clean one.

### A private key in a repository

A private key committed to a repository is listed with **Private key committed**, by its type and its place. The scanner reads the key's first line to learn its type and nothing after it, so no part of the key is stored. Replace the key and take it out of the repository's history.

### Dismissing code assets

Open a repository's row to see its assets, most urgent first. **Dismiss** and **Restore** work as they do for infrastructure and need `resources:write`. A dismissal follows the code, not the line: moving the code inside its file keeps it dismissed, and so does removing the repository and adding it again. Changing the algorithm, or adding a second identical call, is a new asset.

### In pull request checks

When [pull request checks](./pr-checks.md) are on for a repository, each check also reports the RSA and elliptic-curve cryptography the pull request introduces. See [Cryptography in a pull request](./pr-checks.md#cryptography-in-a-pull-request). The checkbox under the repository list turns that off for the organization.

## Desktop local mode

Signed out, the desktop app computes the same inventory from the resources synced to this machine, using the same rules. It covers synced resources and the keys the local workspace holds. Local SSH keys and SSH tunnel keys are stored encrypted and are not read, so they show as unknown.

There are no endpoints, probes, settings or forge link in local mode: those belong to an organization in Infrawrench Cloud. Dismissals are kept in the local workspace and are not shared. **Download CBOM** works the same way.

## Mobile

The mobile app has a read-only **Quantum readiness** screen under **Accounts**: the counts by status and priority, the timeline with its sources, the most urgent vulnerable assets, and each endpoint's status. Dismissing an asset, editing endpoints, probing and the settings are on web and desktop.

## From the CLI

`infrawrench crypto` prints the inventory, most urgent first, with the same counts and filters as the tab. `crypto summary`, `crypto cbom`, `crypto dismiss`, `crypto restore` and `crypto endpoints` cover the rest of what the tab does.

Two commands run on your own machine and need no sign-in:

- `infrawrench crypto scan [path]` scans a working tree with the scanner ombud.io runs, and can fail a CI job with `--fail-on vulnerable`.
- `infrawrench crypto probe <host[:port]>` probes one endpoint from where you are, so it reaches the internal hosts Infrawrench Cloud will not connect to. Add `--ssh` for an SSH server.

See [Quantum readiness in the CLI](./cli.md#quantum-readiness).

## For AI agents

Four tools on the [MCP server](./mcp.md) and in the in-app chat read and act on the inventory:

| Tool                    | What it does                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `list_crypto_assets`    | The inventory, filterable by source, status, priority and account, with the counts for the whole of it |
| `list_crypto_endpoints` | The endpoints and what each last negotiated, filterable by status and protocol                         |
| `dismiss_crypto_asset`  | Accept an asset, by its key, with an optional reason                                                   |
| `restore_crypto_asset`  | Undo a dismissal                                                                                       |

They use the same permissions as the tab, and a dismissal made by an agent is recorded in the audit log like one made by hand. Reading always reports how many assets are dismissed, so an agent can tell a clean inventory from a quiet one. No tool starts a probe.

## Compliance evidence

The inventory is the **Cryptography inventory** evidence source on the [Compliance](./compliance.md#cryptography-inventory) tab, mapped to ISO 27001 control 8.24 and SOC 2 CC6.1 and CC6.7.

## Terraform

The [Terraform provider](./terraform-provider.md) manages the two parts of this that are configuration: `infrawrench_crypto_settings` (whether probing runs, and the default review severity) and `infrawrench_crypto_endpoint` (an endpoint added by hand).

## Permissions

| Action                                               | Permission           |
| ---------------------------------------------------- | -------------------- |
| Read the inventory, the endpoints and the CBOM       | `resources:read`     |
| Dismiss and restore an asset, probe an endpoint now  | `resources:write`    |
| Add, edit or remove an endpoint, change the settings | `org:settings:write` |

Your organization's SSH keys appear in the inventory only for people who also have `ssh-keys:read`.
