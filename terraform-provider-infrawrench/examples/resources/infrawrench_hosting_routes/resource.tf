resource "infrawrench_hosting_project" "shop" {
  name       = "Shop"
  repository = "acme/shop"
  location   = { metro = "london" }
}

resource "infrawrench_hosting_service" "web" {
  project_id = infrawrench_hosting_project.shop.id
  name       = "web"
  build      = { path = "apps/web" }
}

resource "infrawrench_hosting_service" "api" {
  project_id = infrawrench_hosting_project.shop.id
  name       = "api"
  build      = { path = "apps/api" }
}

data "infrawrench_hosting_placements" "aws" {
  plugin_id = "aws"
}

# Production's whole route table, in order. Order is the semantics: the
# first route that matches a request serves it.
resource "infrawrench_hosting_routes" "production" {
  project_id     = infrawrench_hosting_project.shop.id
  environment_id = infrawrench_hosting_project.shop.production_environment_id

  # The API, split 90/10 between Infrawrench and a Lambda in your own AWS
  # account, retried on Infrawrench if the Lambda fails.
  route {
    path    = "/api"
    methods = ["GET", "POST"]
    targets = [
      { service_id = infrawrench_hosting_service.api.id, weight = 90 },
      {
        service_id = infrawrench_hosting_service.api.id
        weight     = 10
        placement  = merge(data.infrawrench_hosting_placements.aws.placements[0].placement, { region = "eu-west-2" })
      },
    ]
    fallback = { kind = "infrawrench" }
  }

  # Everything else goes to the web service, and may hold WebSockets.
  route {
    path         = "/"
    targets      = [{ service_id = infrawrench_hosting_service.web.id }]
    requirements = { websockets = true }
  }
}
