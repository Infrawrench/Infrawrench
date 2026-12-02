# A project created in the app, reached by its slug.
data "infrawrench_hosting_project" "shop" {
  slug = "shop"
}

output "shop_production_environment" {
  value = data.infrawrench_hosting_project.shop.production_environment_id
}
