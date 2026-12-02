# A project deployed from a forge repository. Its production environment is
# created with it: production_environment_id is what routes, domains and
# variables reference.
resource "infrawrench_hosting_project" "shop" {
  name              = "Shop"
  repository        = "acme/shop"
  production_branch = "main"

  # Metros and areas are listed by the infrawrench_hosting_locations data source.
  location = {
    metro        = "london"
    jurisdiction = "UK"
  }

  # Keep the previous release reachable for a day after each deploy.
  production_skew_window_hours = 24
}

output "shop_url" {
  value = infrawrench_hosting_project.shop.production_url
}
