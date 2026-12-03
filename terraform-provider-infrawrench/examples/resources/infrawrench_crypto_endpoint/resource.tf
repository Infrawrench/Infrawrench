# An API behind a CDN: no synced resource names its hostname, so it is added
# by hand. TLS on 443 unless told otherwise.
resource "infrawrench_crypto_endpoint" "api" {
  host = "api.example.com"
}

# An SSH host on a port of its own.
resource "infrawrench_crypto_endpoint" "bastion" {
  host     = "bastion.example.com"
  port     = 2222
  protocol = "ssh"
}

# Listed, but not probed until the migration window opens.
resource "infrawrench_crypto_endpoint" "legacy" {
  host    = "legacy.example.com"
  port    = 8443
  enabled = false
}
