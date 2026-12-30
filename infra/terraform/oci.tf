# Existing states still need the provider to decommission the former watcher.
# Review the plan against the dedicated compartment after the poller cutover.
variable "oci_region" {
  description = "Home region of the tenancy; Always Free compute exists only there."
  type        = string
  default     = "us-ashburn-1"
}

variable "oci_config_profile" {
  description = "Profile in ~/.oci/config that terraform signs requests with."
  type        = string
  default     = "DEFAULT"
}

provider "oci" {
  region              = var.oci_region
  config_file_profile = var.oci_config_profile
}
