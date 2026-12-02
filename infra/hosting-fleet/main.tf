# Hosting fleet hosts (the VM tiers' serving runtime, hosting-runtime/),
# provisioned over SSH. README.md has the design; in short: Terraform
# installs and configures, one host per site, each behind its site's
# Cloudflare Tunnel, and every restart drains (requests in flight finish)
# instead of killing.

locals {
  hosts = { for h in var.hosts : h.name => h }
  sites = { for s in var.sites : s.id => s }

  uses_ch = anytrue([for h in var.hosts : h.vmm == "cloud-hypervisor"])
  uses_fc = anytrue([for h in var.hosts : h.vmm == "firecracker"])

  # The agent's configuration (hosting-runtime/crates/iwh-agent/src/config.rs).
  config = { for name, h in local.hosts : name => jsonencode({
    site = h.site
    sites = [for s in var.sites : {
      id               = s.id
      label            = s.label
      country          = s.country
      lat              = s.lat
      lon              = s.lon
      metro            = s.metro
      workersPlacement = s.workers_placement
      origin           = trimsuffix(s.origin, "/")
      controlUrl       = trimsuffix(s.control_url, "/")
    }]
    controlListen        = "127.0.0.1:8650"
    proxyListen          = "127.0.0.1:8651"
    dataDir              = "/var/lib/iwh"
    vmm                  = h.vmm
    cloudHypervisorBin   = "/opt/iwh/bin/cloud-hypervisor"
    firecrackerBin       = "/opt/iwh/bin/firecracker"
    kernel               = "/var/lib/iwh/guest/vmlinux"
    baseImage            = "/var/lib/iwh/guest/base.erofs"
    memoryRestore        = h.memory_restore
    ingestUrl            = var.ingest_url == "" ? null : trimsuffix(var.ingest_url, "/")
    shutdownDrainSeconds = var.shutdown_drain_seconds
  }) }

  # Quoted for systemd's EnvironmentFile.
  quote = { for k, v in {
    IWH_FLEET_TOKEN  = var.fleet_token
    IWH_ROUTER_TOKEN = var.router_token
    IWH_INGEST_TOKEN = var.ingest_token
  } : k => "${k}=\"${replace(replace(v, "\\", "\\\\"), "\"", "\\\"")}\"" }
  env = join("\n", [for k in sort(keys(local.quote)) : local.quote[k]])

  unit = templatefile("${path.module}/files/iwh-agent.service.tftpl", {
    stop_timeout_seconds = var.shutdown_drain_seconds + 60
  })

  ch_path = var.cloud_hypervisor_binary_path == "" ? "${path.module}/files/empty" : var.cloud_hypervisor_binary_path
  fc_path = var.firecracker_binary_path == "" ? "${path.module}/files/empty" : var.firecracker_binary_path
}

resource "terraform_data" "host" {
  for_each = local.hosts

  # Re-run when anything installed changes. Secrets are hashed so the state
  # only ever holds a digest of them.
  triggers_replace = sha256(join("\n", [
    local.config[each.key],
    sha256(local.env),
    local.unit,
    file("${path.module}/files/install.sh"),
    filesha256(var.agent_binary_path),
    filesha256(var.kernel_path),
    filesha256(var.base_image_path),
    var.cloud_hypervisor_sha256,
    var.firecracker_sha256,
    sha256(lookup(var.tunnel_tokens, each.key, "")),
  ]))

  lifecycle {
    precondition {
      condition     = contains(keys(local.sites), each.value.site)
      error_message = "Each host's site must be one of `sites`."
    }
    precondition {
      condition     = each.value.vmm != "cloud-hypervisor" || (var.cloud_hypervisor_binary_path != "" && can(regex("^[0-9a-f]{64}$", var.cloud_hypervisor_sha256)))
      error_message = "A host on Cloud Hypervisor needs cloud_hypervisor_binary_path and its cloud_hypervisor_sha256."
    }
    precondition {
      condition     = each.value.vmm != "firecracker" || (var.firecracker_binary_path != "" && can(regex("^[0-9a-f]{64}$", var.firecracker_sha256)))
      error_message = "A host on Firecracker needs firecracker_binary_path and its firecracker_sha256."
    }
    precondition {
      condition     = !local.uses_ch || filesha256(local.ch_path) == var.cloud_hypervisor_sha256
      error_message = "cloud_hypervisor_binary_path is not the build cloud_hypervisor_sha256 names."
    }
    precondition {
      condition     = !local.uses_fc || filesha256(local.fc_path) == var.firecracker_sha256
      error_message = "firecracker_binary_path is not the build firecracker_sha256 names."
    }
    precondition {
      condition     = var.ingest_url == "" || length(var.ingest_token) >= 32
      error_message = "ingest_url needs ingest_token (at least 32 characters)."
    }
  }

  # How to reach the host. Read through `self` because the destroy
  # provisioner below may not read anything else.
  input = {
    host     = each.value.ssh_host
    user     = each.value.ssh_user
    port     = each.value.ssh_port
    key_path = var.ssh_private_key_path
  }

  connection {
    type        = "ssh"
    host        = self.input.host
    user        = self.input.user
    port        = self.input.port
    private_key = self.input.key_path == "" ? null : file(self.input.key_path)
    agent       = self.input.key_path == ""
  }

  provisioner "file" {
    source      = var.agent_binary_path
    destination = "/tmp/iwh-agent.upload"
  }
  provisioner "file" {
    source      = var.kernel_path
    destination = "/tmp/iwh-vmlinux.upload"
  }
  provisioner "file" {
    source      = var.base_image_path
    destination = "/tmp/iwh-base.upload"
  }
  # The VMM this host uses, checked on the host against its pin.
  provisioner "file" {
    source      = each.value.vmm == "cloud-hypervisor" ? local.ch_path : "${path.module}/files/empty"
    destination = "/tmp/iwh-cloud-hypervisor.upload"
  }
  provisioner "file" {
    content     = each.value.vmm == "cloud-hypervisor" ? var.cloud_hypervisor_sha256 : ""
    destination = "/tmp/iwh-cloud-hypervisor.sha256"
  }
  provisioner "file" {
    source      = each.value.vmm == "firecracker" ? local.fc_path : "${path.module}/files/empty"
    destination = "/tmp/iwh-firecracker.upload"
  }
  provisioner "file" {
    content     = each.value.vmm == "firecracker" ? var.firecracker_sha256 : ""
    destination = "/tmp/iwh-firecracker.sha256"
  }
  provisioner "file" {
    content     = local.config[each.key]
    destination = "/tmp/iwh-agent.json"
  }
  provisioner "file" {
    content     = local.env
    destination = "/tmp/iwh-agent.env"
  }
  provisioner "file" {
    content     = local.unit
    destination = "/tmp/iwh-agent.service"
  }
  provisioner "file" {
    content     = lookup(var.tunnel_tokens, each.key, "")
    destination = "/tmp/iwh-tunnel-token"
  }
  provisioner "file" {
    source      = "${path.module}/files/install.sh"
    destination = "/tmp/iwh-install.sh"
  }
  provisioner "remote-exec" {
    inline = ["sudo bash /tmp/iwh-install.sh"]
  }

  # Removing a host drains it first: SIGTERM, requests in flight finish,
  # then the machines stop. The control plane must have moved the site's
  # releases elsewhere before.
  provisioner "remote-exec" {
    when       = destroy
    on_failure = continue
    inline     = ["sudo systemctl disable --now iwh-agent || true"]
  }
}
