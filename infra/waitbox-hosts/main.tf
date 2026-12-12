# Standalone Terraform root for Waitbox's managed bare-metal Firecracker fleet
# (follows the exact zero-provider SSH provisioning pattern of infra/ci-runners).

locals {
  hosts = { for h in var.hosts : h.name => h }

  env = { for name, h in local.hosts : name => join("\n", [
    "WAITBOX_RUNNER_BACKEND=\"firecracker\"",
    "WAITBOX_CONTROL_URL=\"${var.control_url}\"",
    "WAITBOX_RUNNER_TOKEN=\"${replace(replace(var.runner_token, "\\", "\\\\"), "\"", "\\\"")}\"",
    "WAITBOX_RUNNER_LISTEN=\"${h.listen}\"",
    "WAITBOX_NVME_DIR=\"${h.nvme_dir}\"",
    "WAITBOX_PROXY_IPS=\"${var.proxy_ips}\"",
    "WAITBOX_REGION=\"${h.region}\"",
    "WAITBOX_MAX_MICROVMS=\"${h.max_microvms}\"",
  ]) }

  unit = { for name, h in local.hosts : name => templatefile("${path.module}/files/waitbox-runner.service.tftpl", {
    nvme_dir = h.nvme_dir
  }) }
}

resource "terraform_data" "host" {
  for_each = local.hosts

  # Secrets are hashed so Terraform state never carries plaintext tokens.
  triggers_replace = sha256(join("\n", [
    local.env[each.key],
    local.unit[each.key],
    file("${path.module}/files/install.sh"),
  ]))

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
    source      = var.runner_binary_path
    destination = "/tmp/waitbox-runner.upload"
  }

  provisioner "file" {
    content     = local.env[each.key]
    destination = "/tmp/waitbox-runner.env"
  }

  provisioner "file" {
    content     = local.unit[each.key]
    destination = "/tmp/waitbox-runner.service"
  }

  provisioner "file" {
    source      = "${path.module}/files/install.sh"
    destination = "/tmp/waitbox-install.sh"
  }

  provisioner "remote-exec" {
    inline = [
      "chmod +x /tmp/waitbox-install.sh",
      "/tmp/waitbox-install.sh",
      "rm -f /tmp/waitbox-install.sh /tmp/waitbox-runner.env /tmp/waitbox-runner.service",
    ]
  }
}
