variable "sites" {
  description = <<-EOT
    Every site of the hosting fleet: what `GET /v1/sites` answers, and how
    each site's agent reaches the others (the control plane talks to one
    site, which forwards what belongs to another).

    - id: the site id the control plane places releases on (lowercase,
      digits, `-`), such as `lhr-1`.
    - label, country (ISO 3166-1 alpha-2), lat, lon: shown in the app.
    - metro: optional metro code; workers_placement: optional Workers
      placement hint (a cloud region) for the router.
    - origin: the site's public origin for requests, the Cloudflare Tunnel
      hostname routed to the agent's proxy port, such as
      `https://lhr-1.fleet.example.net`.
    - control_url: the tunnel hostname routed to the agent's control port,
      such as `https://control-lhr-1.fleet.example.net`. The control plane's
      `HOSTING_FLEET_URL` is one of these.
  EOT
  type = list(object({
    id                = string
    label             = string
    country           = string
    lat               = number
    lon               = number
    metro             = optional(string)
    workers_placement = optional(string)
    origin            = string
    control_url       = string
  }))

  validation {
    condition     = alltrue([for s in var.sites : can(regex("^[a-z0-9][a-z0-9-]{0,39}$", s.id))])
    error_message = "Site ids are lowercase letters, digits and `-`, up to 40, starting with a letter or digit."
  }
  validation {
    condition     = length(distinct([for s in var.sites : s.id])) == length(var.sites)
    error_message = "Each site needs its own id."
  }
  validation {
    condition     = alltrue([for s in var.sites : can(regex("^https://[^/@]+/?$", s.origin)) && can(regex("^https://[^/@]+/?$", s.control_url))])
    error_message = "origin and control_url are https base URLs with no path or credentials."
  }
}

variable "hosts" {
  description = <<-EOT
    The machines that run `iwh-agent`, one per site in this version (the
    agent holds its site's releases on its own disk). They need KVM: bare
    metal, or an instance type that exposes it (on AWS a `.metal` type).
    Terraform connects to each over SSH to install and, when something
    changes, restart the agent, which drains first (see files/install.sh).

    - name: the host's name (lowercase, digits, `-`).
    - site: the id of the site it serves, from `sites`.
    - ssh_host / ssh_user / ssh_port: how Terraform reaches it; the user
      needs passwordless sudo.
    - vmm: `cloud-hypervisor` (default) or `firecracker`.
    - memory_restore: `copy-on-write` (default) or `userfault`.
  EOT
  type = list(object({
    name           = string
    site           = string
    ssh_host       = string
    ssh_user       = optional(string, "root")
    ssh_port       = optional(number, 22)
    vmm            = optional(string, "cloud-hypervisor")
    memory_restore = optional(string, "copy-on-write")
  }))

  validation {
    condition     = alltrue([for h in var.hosts : can(regex("^[a-z0-9][a-z0-9-]{0,39}$", h.name))])
    error_message = "Host names are lowercase letters, digits and `-`, up to 40, starting with a letter or digit."
  }
  validation {
    condition     = length(distinct([for h in var.hosts : h.site])) == length(var.hosts)
    error_message = "One host per site: the agent keeps its site's releases on its own disk."
  }
  validation {
    condition     = alltrue([for h in var.hosts : contains(["cloud-hypervisor", "firecracker"], h.vmm)])
    error_message = "vmm is `cloud-hypervisor` or `firecracker`."
  }
  validation {
    condition     = alltrue([for h in var.hosts : contains(["copy-on-write", "userfault"], h.memory_restore)])
    error_message = "memory_restore is `copy-on-write` or `userfault`."
  }
}

variable "tunnel_tokens" {
  description = <<-EOT
    Each host's Cloudflare Tunnel token, by host name: one remotely managed
    tunnel per site, so the agent needs no open port. Configure two public
    hostnames on the tunnel: the site's `origin` to http://127.0.0.1:8651
    (the request proxy) and its `control_url` to http://127.0.0.1:8650 (the
    control API). A host without a token gets no cloudflared.
  EOT
  type        = map(string)
  default     = {}
  sensitive   = true
}

variable "ssh_private_key_path" {
  description = "The private key Terraform connects with (the SSH agent is used when this is empty)."
  type        = string
  default     = ""
}

variable "agent_binary_path" {
  description = "A local iwh-agent built for the hosts (`cargo build --release --target x86_64-unknown-linux-musl -p iwh-agent` in hosting-runtime/)."
  type        = string
}

variable "kernel_path" {
  description = "The guest kernel, an uncompressed `vmlinux` with virtio-blk, virtio-net, vsock and erofs built in (hosting-runtime/README.md, \"Guest image\")."
  type        = string
}

variable "base_image_path" {
  description = "The guest's base root file system (erofs) with iwh-guest at /sbin/iwh-guest (hosting-runtime/README.md, \"Guest image\")."
  type        = string
}

variable "cloud_hypervisor_binary_path" {
  description = "A local Cloud Hypervisor static binary from its GitHub releases. Required when any host uses it."
  type        = string
  default     = ""
}

variable "cloud_hypervisor_sha256" {
  description = "The SHA-256 the Cloud Hypervisor binary must have, from the release's published checksums; checked here and on the host."
  type        = string
  default     = ""
}

variable "firecracker_binary_path" {
  description = "A local Firecracker binary from its GitHub releases. Required when any host uses it."
  type        = string
  default     = ""
}

variable "firecracker_sha256" {
  description = "The SHA-256 the Firecracker binary must have, from the release's published checksums; checked here and on the host."
  type        = string
  default     = ""
}

variable "fleet_token" {
  description = "IWH_FLEET_TOKEN: the control API's bearer, the control plane's HOSTING_FLEET_TOKEN. At least 32 characters."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.fleet_token) >= 32
    error_message = "fleet_token must be at least 32 characters."
  }
}

variable "router_token" {
  description = "IWH_ROUTER_TOKEN: the `x-iw-router-token` the router Worker sends (its FLEET_ROUTER_TOKEN). At least 32 characters."
  type        = string
  sensitive   = true

  validation {
    condition     = length(var.router_token) >= 32
    error_message = "router_token must be at least 32 characters."
  }
}

variable "ingest_url" {
  description = "The control plane's origin; usage and logs go to <ingest_url>/api/hosting-ingest. Empty to report nothing (no billing)."
  type        = string
  default     = ""
}

variable "ingest_token" {
  description = "IWH_INGEST_TOKEN: the bearer of usage reports, the control plane's HOSTING_INGEST_TOKEN. Required with ingest_url."
  type        = string
  default     = ""
  sensitive   = true
}

variable "shutdown_drain_seconds" {
  description = "On a restart or stop, how long requests in flight (WebSockets included) get before machines stop. The unit's TimeoutStopSec is this plus a minute."
  type        = number
  default     = 300

  validation {
    condition     = var.shutdown_drain_seconds >= 0 && var.shutdown_drain_seconds <= 3600
    error_message = "shutdown_drain_seconds is between 0 and 3600."
  }
}
