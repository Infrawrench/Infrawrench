resource "infrawrench_hosting_project" "shop" {
  name       = "Shop"
  repository = "acme/shop"
  location   = { metro = "london" }
}

variable "stripe_secret_key" {
  type      = string
  sensitive = true
}

# A plain value for every environment and service of the project.
resource "infrawrench_hosting_variable" "log_level" {
  project_id = infrawrench_hosting_project.shop.id
  name       = "LOG_LEVEL"
  value      = "info"
}

# A secret for production only. The server never returns it, so Terraform
# sends what is configured and does not detect drift on it.
resource "infrawrench_hosting_variable" "stripe_key" {
  project_id     = infrawrench_hosting_project.shop.id
  environment_id = infrawrench_hosting_project.shop.production_environment_id
  name           = "STRIPE_SECRET_KEY"
  value          = var.stripe_secret_key
  secret         = true
}

# A reference to one of a database's outputs. Adding a database in the app
# already creates a variable for its connection string; this exposes another
# output, resolved for whichever environment the variable is read in. Output
# names are the database's resource type's, as its page in the app lists them.
resource "infrawrench_hosting_variable" "database_host" {
  project_id      = infrawrench_hosting_project.shop.id
  name            = "DATABASE_HOST"
  database_id     = "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a"
  database_output = "host"
}
