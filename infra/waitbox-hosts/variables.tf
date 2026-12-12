variable "hosts" {
  description = "Managed bare-metal KVM/NVMe Firecracker hosts running waitbox-runner."
  type = list(object({
    name         = string
    ssh_host     = string
    ssh_user     = optional(string, "root")
    ssh_port     = optional(number, 22)
    region       = optional(string, "us-east-2")
    listen       = optional(string, "127.0.0.1:4098")
    max_microvms = optional(number, 128)
    nvme_dir     = optional(string, "/var/lib/waitbox/workspaces")
  }))
}

variable "ssh_private_key_path" {
  description = "Path to SSH key used for provisioning hosts (empty to use ssh-agent)."
  type        = string
  default     = ""
}

variable "runner_binary_path" {
  description = "Local path to compiled static Linux waitbox-runner binary."
  type        = string
}

variable "control_url" {
  description = "Waitbox control plane URL."
  type        = string
  default     = "https://api.waitbox.io"
}

variable "runner_token" {
  description = "Fleet enrollment bearer token for Waitbox managed runners."
  type        = string
  sensitive   = true
}

variable "proxy_ips" {
  description = "Comma-separated proxy.waitbox.io IPs permitted under proxy_only egress."
  type        = string
  default     = "104.21.0.1"
}
