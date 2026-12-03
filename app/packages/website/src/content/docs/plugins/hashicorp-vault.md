---
title: HashiCorp Vault
description: Manage a self-hosted or HCP Vault cluster, including secrets engines, KV v2 secrets with versions, auth methods, ACL policies, PKI roles and certificates, Transit keys, leases, tokens and audit devices, and chart its seal state, leases, tokens and monthly clients.
sidebar_order: 50
---

Connect a Vault cluster, self-hosted or HCP Vault Dedicated, to browse and manage its secrets and everything around them.

## What you can manage

- **Cluster**: the account opens on the cluster, with its version, seal state and type, unseal threshold, storage, HA leader, standby state and replication modes. **Step down** hands leadership to another node, and **Seal** seals Vault in an emergency. The Metrics tab charts seal and standby state, clock skew, leases, tokens, KV secrets and memory, plus the last twelve months of client counts.
- **Secrets engines**: every mount with its type (KV v1 and v2 shown separately), TTLs, visibility and plugin version. **Enable** an engine (KV, PKI, Transit, databases, cloud credentials, SSH and more), **Edit** its description, TTLs and UI visibility, or **disable** it, which deletes its data. Deprecated engine plugins are flagged.
- **KV secrets**: every secret in each KV version 2 engine, listed under its engine.
  - The **Versions** tab lists every version. Reveal one, add a new version (a JSON object or `KEY=value` lines, typed or uploaded), and soft-delete, restore or destroy versions.
  - **Edit** the number of versions kept, check-and-set, automatic version deletion and custom metadata, or delete the secret with all its versions.
  - **Create** a secret by picking its engine.
- **Auth methods**: path, type, token TTLs and token type. Enable one (AppRole, OIDC, JWT, Kubernetes, userpass, LDAP, GitHub, cloud IAM, TLS certificates and more), tune it, or disable it.
- **Policies**: every ACL policy with its HCL. **Edit policy** opens it in a code editor. Create policies from a starter template or delete them (root and default are built in).
- **PKI roles**: allowed domains and name rules, key type and TTLs. Create, edit or delete. A role that can issue certificates for any name is flagged.
- **PKI certificates**: every certificate each PKI engine stored, with common name, issuer and validity. They show on the expiry radar. **Revoke** a certificate.
- **Transit keys**: every named key in each Transit engine, listed under its engine, with its type, parameter set, versions, when the latest version was made, automatic rotation and what the key may be used for.
  - **Create** a key by picking its engine and type. The post-quantum types (ML-DSA, SLH-DSA and the hybrid of ML-DSA with an elliptic curve key) need Vault Enterprise, and each asks for its parameter set from a list.
  - **Rotate** adds a new version. **Edit** the minimum decryption and encryption versions, automatic rotation and whether deletion is allowed.
  - **Delete** works once **Deletion Allowed** is on. Data encrypted with a deleted key can't be decrypted again.
  - An exportable key is flagged, since the setting can't be turned off.
- **Leases**: every lease on dynamic secrets, with issue and expiry times. **Renew** or revoke.
- **Tokens**: every token by accessor, with policies, the auth path that issued them and expiry. **Renew** or revoke. Root tokens are flagged as a critical posture finding.
- **Audit devices**: file, syslog and socket devices. Enable or disable.

## Connect your cluster

1. Enter the **Vault address** with its port, for example `https://vault.example.com:8200`. For HCP Vault Dedicated, copy the public (or private) cluster address from the cluster's Overview page in the HCP portal.
2. On Vault Enterprise or HCP Vault, enter the **Namespace** (`admin` on HCP Vault).
3. Paste a **Token**. Or fill in **AppRole Role ID** and **AppRole Secret ID** instead, and Infrawrench logs in and renews the login for you. A periodic token (`vault token create -policy=<policy> -period=768h`) works well for a long-lived connection. Listing tokens, leases and audit devices needs a policy with `sudo` on those paths. Without it, those tabs keep what they last showed instead of failing on every refresh on the web, and show the refusal in the desktop app.
4. If Vault's certificate is signed by a private CA, paste the CA certificate under **Advanced options**.

![HashiCorp Vault Add-account form with the address, namespace and token filled in](https://agent-assets.infrawrench.com/docs-screenshots/plugins/hashicorp-vault/add-account.png)

Transit keys need `list` on `<mount>/keys` and `read` on `<mount>/keys/*` for each Transit engine. To manage them, add `create` and `update` on `<mount>/keys/*` (which covers `/config` and `/rotate`) and `delete` to remove a key:

```hcl
path "transit/keys" {
  capabilities = ["list"]
}

path "transit/keys/*" {
  capabilities = ["read", "create", "update", "delete"]
}
```

Infrawrench never calls `export`, `backup` or any path that returns key material, so the policy doesn't need them.

**Check credentials** tests secrets engines and auth methods, policies, tokens, leases and audit devices one by one, and lists the policy path each missing capability needs.

![Vault KV secret detail page with the Versions tab listing versions and the + Add version button](https://agent-assets.infrawrench.com/docs-screenshots/plugins/hashicorp-vault/kv-versions.png)

![Vault policy Edit policy dialog showing the HCL editor](https://agent-assets.infrawrench.com/docs-screenshots/plugins/hashicorp-vault/edit-policy.png)

## Tips and limits

- KV version 1 engines are listed, but you can only browse secrets in KV version 2 engines, since version 1 keeps no versions or metadata.
- Every secret in a KV engine is listed, with metadata for the first 200. Open a secret to load the rest.
- Vault has no paged listing, so each folder costs a request. A poll lists up to 1,000 folders and up to 100,000 secrets, leases, certificates or tokens. Past 100,000 the list fails with an error rather than showing part of it. Folders a poll doesn't reach, and folders the token may not list, keep what was last read.
- Certificates, Transit keys, leases and tokens each take a read to fill in, so a poll reads up to 2,000 of each. On a cluster with more, the rest keep their last values and are read on a later poll, starting from a different place each time.
- The full Metrics tab needs a token allowed to read `sys/metrics` (or unauthenticated metrics access). Without it, you only see seal and standby state and client counts.
- Client counts need Vault 1.6 or later. On Vault Community, they're tracked once client counting is enabled.
- Provider status comes from HashiCorp's status page and only covers HCP Vault. A self-hosted cluster is never affected by those incidents.
- A [bastion](../features/bastion-vms.md) can carry this account's calls to a public address. A cluster on a private address isn't reachable through one.
- [Export to Terraform](../features/terraform-export.md) writes secrets engines, auth methods, policies, audit devices, PKI roles and Transit keys for the `hashicorp/vault` provider, with import ids. Secret values and key material are never exported. A Transit key backed by a managed key is left out.

## Quantum readiness

The quantum readiness inventory reads the key each PKI role issues with (from its key type and bits) and the public key algorithm of each stored PKI certificate. The Vault address is listed as an endpoint.

Each Transit key is read as a stored key, named by the type of its newest version:

- `rsa-2048`, `rsa-3072`, `rsa-4096`, `ecdsa-p256`, `ecdsa-p384`, `ecdsa-p521` and `ed25519` are quantum-vulnerable.
- `ml-dsa` and `slh-dsa` are post-quantum, shown with their parameter set (`ml-dsa-65`, `slh-dsa-sha2-128s`).
- `hybrid` is shown with both halves (`hybrid-ml-dsa-65-ecdsa-p256`) and counts as hybrid.
- The AES, ChaCha20-Poly1305 and HMAC types are symmetric and not affected.
- A `managed_key` lives in an external KMS or HSM and Vault doesn't say what it is, so it shows as unknown. So does a key the token may list but not read.

The post-quantum and hybrid types exist on Vault Enterprise only, and Transit has no post-quantum encryption type yet, so an RSA key used for encryption has nothing to move to inside Transit. After a rotation that changes a key's algorithm, older versions still verify and decrypt with the old one until you raise the minimum decryption version. Infrawrench reads a key's type and settings only. Public keys aren't stored, and private keys never leave Vault.
