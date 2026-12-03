# Probe the organization's endpoints, and make newly introduced RSA or
# elliptic-curve cryptography block a merge rather than only raise a note.
resource "infrawrench_crypto_settings" "this" {
  probing_enabled                = true
  default_new_classical_severity = "must-fix"
}
