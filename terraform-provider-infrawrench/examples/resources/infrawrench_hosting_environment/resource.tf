resource "infrawrench_hosting_project" "shop" {
  name       = "Shop"
  repository = "acme/shop"
  location   = { metro = "london" }
}

# A long-lived preview environment that deploys every push to the staging
# branch. Production belongs to the project, not to this resource.
resource "infrawrench_hosting_environment" "staging" {
  project_id        = infrawrench_hosting_project.shop.id
  name              = "staging"
  branch            = "staging"
  skew_window_hours = 2
}
