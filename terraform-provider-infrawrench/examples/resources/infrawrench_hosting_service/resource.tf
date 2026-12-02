resource "infrawrench_hosting_project" "shop" {
  name       = "Shop"
  repository = "acme/shop"
  location   = { area = "western-europe" }
}

# A request-driven web service built from apps/web, scaled on demand.
resource "infrawrench_hosting_service" "web" {
  project_id = infrawrench_hosting_project.shop.id
  name       = "web"
  shape      = "request"
  port       = 3000

  build = {
    path    = "apps/web"
    command = "pnpm build"
    start   = "node server.js"
  }

  health_check = {
    path            = "/healthz"
    timeout_seconds = 5
  }

  scaling = {
    policy             = "fluid"
    min_instances      = 0
    max_instances      = 20
    target_concurrency = 80
    memory_mb          = 1024
    cpus               = 1
  }
}

# A nightly job on the same project.
resource "infrawrench_hosting_service" "cleanup" {
  project_id = infrawrench_hosting_project.shop.id
  name       = "cleanup"
  shape      = "cron"
  schedule   = "0 3 * * *"

  build = {
    path  = "jobs/cleanup"
    start = "node index.js"
  }
}
