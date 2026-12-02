resource "infrawrench_hosting_project" "shop" {
  name       = "Shop"
  repository = "acme/shop"
  location   = { metro = "london" }
}

resource "infrawrench_hosting_domain" "www" {
  project_id     = infrawrench_hosting_project.shop.id
  environment_id = infrawrench_hosting_project.shop.production_environment_id
  hostname       = "www.example.com"
}

# Create the records it asks for with your DNS provider's own resource. This
# uses Cloudflare's; any DNS provider's record resource works the same way.
# The records are only known once the domain exists, so the first time, apply
# the domain on its own (terraform apply -target=infrawrench_hosting_domain.www)
# and then apply everything.
resource "cloudflare_dns_record" "www" {
  for_each = {
    for record in infrawrench_hosting_domain.www.dns_records : "${record.type} ${record.name}" => record
  }

  zone_id = var.cloudflare_zone_id
  type    = each.value.type
  name    = each.value.name
  content = each.value.value
  ttl     = 1
}

variable "cloudflare_zone_id" {
  type = string
}
