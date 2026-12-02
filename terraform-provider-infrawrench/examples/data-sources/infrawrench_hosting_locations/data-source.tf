data "infrawrench_hosting_locations" "all" {}

output "european_metros" {
  value = [for m in data.infrawrench_hosting_locations.all.metros : m.id if contains(["GB", "DE", "FR", "NL", "IE"], m.country)]
}
