# Serve app.infrawrench.com through the Pog Worker. Keep the application secret,
# database and egress IP, but never share an image tag or a tunnel connector.
variable "pog_enabled" {
  description = "Provision the repositories for the production Pog web deployment. Requires the production AWS web stack."
  type        = bool
  default     = false
}

variable "pog_initial_image_tag" {
  description = "The web-deploy seed run's immutable Lambda tag. Leave empty until both images are published."
  type        = string
  default     = ""
  validation {
    condition     = var.pog_initial_image_tag == "" || can(regex("^pog-[0-9a-f]{40}-[0-9]+-[0-9]+$", var.pog_initial_image_tag))
    error_message = "Use the pog-<commit>-<run>-<attempt> tag printed by the Pog deployment."
  }
}

variable "pog_tunnel_token" {
  description = "Connector token for the private Pog VPC service tunnel to 127.0.0.1:3000."
  type        = string
  default     = ""
  sensitive   = true
}

locals {
  pog_name    = "${local.lambda_name}-pog"
  pog_serving = var.pog_enabled && var.pog_initial_image_tag != ""
}

# Bootstrap just these repositories and CI access before seeding the images.
resource "aws_ecr_repository" "pog" {
  for_each             = var.pog_enabled ? toset(["lambda", "session"]) : toset([])
  name                 = each.key == "lambda" ? local.pog_name : "${local.pog_name}-session"
  image_tag_mutability = each.key == "lambda" ? "IMMUTABLE" : "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  lifecycle {
    precondition {
      condition     = local.aws_web && local.lambda_functions
      error_message = "The Pog deployment requires the existing production Lambda and AWS session stack."
    }
  }
}

resource "aws_ecr_lifecycle_policy" "pog" {
  for_each   = aws_ecr_repository.pog
  repository = each.value.name
  policy = jsonencode({ rules = [{
    rulePriority = 1
    description  = "Keep the last 30 Pog releases"
    selection = {
      tagStatus   = "any"
      countType   = "imageCountMoreThan"
      countNumber = 30
    }
    action = { type = "expire" }
  }] })
}

resource "aws_iam_role_policy" "pog_ci" {
  count = var.pog_enabled && local.lambda_enabled ? 1 : 0
  name  = "pog-images-and-url"
  role  = aws_iam_role.lambda_ci[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:CompleteLayerUpload",
          "ecr:DescribeImages", "ecr:GetDownloadUrlForLayer", "ecr:InitiateLayerUpload",
          "ecr:PutImage", "ecr:UploadLayerPart",
        ]
        Resource = [for repo in aws_ecr_repository.pog : repo.arn]
      },
      {
        Effect   = "Allow"
        Action   = "lambda:GetFunctionUrlConfig"
        Resource = "arn:aws:lambda:${var.aws_region}:*:function:${local.pog_name}:live"
      }
    ]
  })
}

resource "aws_cloudwatch_log_group" "pog" {
  count             = local.pog_serving ? 1 : 0
  name              = "/aws/lambda/${local.pog_name}"
  retention_in_days = 30
}

# Read only the version labels. A targeted Pog rollout must never reconcile
# the shared application secret from an operator's local copy of app_env.
data "aws_secretsmanager_secret_versions" "pog_app_env" {
  count     = local.pog_serving ? 1 : 0
  secret_id = "${local.lambda_name}/app-env"
}

resource "aws_lambda_function" "pog" {
  count         = local.pog_serving ? 1 : 0
  function_name = local.pog_name
  role          = aws_iam_role.lambda[0].arn
  package_type  = "Image"
  image_uri     = "${aws_ecr_repository.pog["lambda"].repository_url}:${var.pog_initial_image_tag}"
  architectures = ["x86_64"]
  memory_size   = var.lambda_web_memory_mb
  timeout       = 900
  publish       = true
  environment {
    variables = {
      INFRAWRENCH_APP_ENV_SECRET_ARN = aws_secretsmanager_secret.app_env[0].arn
      INFRAWRENCH_APP_ENV_VERSION = one([
        for version in data.aws_secretsmanager_secret_versions.pog_app_env[0].versions :
        version.version_id if contains(version.version_stages, "AWSCURRENT")
      ])
      INFRAWRENCH_POLLER         = "off"
      INFRAWRENCH_AUTO_BOOTSTRAP = "false"
    }
  }
  vpc_config {
    subnet_ids         = aws_subnet.lambda_private[*].id
    security_group_ids = [aws_security_group.lambda[0].id]
  }
  lifecycle {
    ignore_changes = [image_uri]
  }
  depends_on = [aws_cloudwatch_log_group.pog, aws_iam_role_policy.lambda_app_env, aws_iam_role_policy_attachment.lambda_vpc]
}

resource "aws_lambda_alias" "pog" {
  count            = local.pog_serving ? 1 : 0
  name             = "live"
  function_name    = aws_lambda_function.pog[0].function_name
  function_version = aws_lambda_function.pog[0].version
  # CI owns the alias after bootstrap. In particular,
  # a later apply must not revive the last version after a rollback.
  lifecycle {
    ignore_changes = [function_version]
  }
}

resource "aws_lambda_function_url" "pog" {
  count              = local.pog_serving ? 1 : 0
  function_name      = aws_lambda_function.pog[0].function_name
  qualifier          = aws_lambda_alias.pog[0].name
  authorization_type = "NONE"
  invoke_mode        = "RESPONSE_STREAM"
}

# The API authenticates the Worker before handing a request to any route.
resource "aws_lambda_permission" "pog_url" {
  count                  = local.pog_serving ? 1 : 0
  statement_id           = "PogFunctionURL"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.pog[0].function_name
  qualifier              = aws_lambda_alias.pog[0].name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "pog_url_invoke" {
  count                    = local.pog_serving ? 1 : 0
  statement_id             = "PogInvokeViaURL"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.pog[0].function_name
  qualifier                = aws_lambda_alias.pog[0].name
  principal                = "*"
  invoked_via_function_url = true
}

# A separate prefix lets the standard minute-by-minute agent keep its own
# configuration. Its tunnel token never goes into instance user data.
resource "aws_s3_object" "pog_agent" {
  count  = local.pog_serving ? 1 : 0
  bucket = aws_s3_bucket.session_runtime[0].id
  key    = "pog/agent.sh"
  source = "${path.module}/../vm/agent.sh"
  etag   = filemd5("${path.module}/../vm/agent.sh")
}

resource "aws_s3_object" "pog_tunnel" {
  count   = local.pog_serving ? 1 : 0
  bucket  = aws_s3_bucket.session_runtime[0].id
  key     = "pog/tunnel.env"
  content = "TUNNEL_TOKEN=${var.pog_tunnel_token}\n"
  lifecycle {
    precondition {
      condition     = can(regex("^[A-Za-z0-9+/=_-]+$", var.pog_tunnel_token)) && var.pog_tunnel_token != var.session_gateway_tunnel_token
      error_message = "Supply a separate Cloudflare Tunnel token for the private Pog session service."
    }
  }
}

resource "aws_iam_role_policy" "pog_session" {
  count = local.pog_serving ? 1 : 0
  name  = "pull-pog-session"
  role  = aws_iam_role.session[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
      Resource = aws_ecr_repository.pog["session"].arn
    }]
  })
}

resource "aws_instance" "pog" {
  count                  = local.pog_serving ? 1 : 0
  ami                    = data.aws_ssm_parameter.al2023_arm64[0].insecure_value
  instance_type          = var.aws_web_instance_type
  subnet_id              = aws_subnet.lambda_private[0].id
  vpc_security_group_ids = [aws_security_group.lambda[0].id]
  iam_instance_profile   = aws_iam_instance_profile.session[0].name
  metadata_options {
    http_tokens   = "required"
    http_endpoint = "enabled"
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 20
    encrypted   = true
  }

  user_data = templatefile("${path.module}/../vm/cloud-init-aws.yaml", {
    aws_region     = var.aws_region
    app_env_secret = aws_secretsmanager_secret.app_env[0].arn
    runtime_bucket = "${aws_s3_bucket.session_runtime[0].id}/pog"
    image          = "${aws_ecr_repository.pog["session"].repository_url}:pog-session-arm64"
    registry_host  = split("/", aws_ecr_repository.pog["session"].repository_url)[0]
    deploy_delay   = 0
  })

  tags = { Name = "${local.pog_name}-session" }
  lifecycle {
    ignore_changes = [ami]
  }
  depends_on = [aws_s3_object.pog_agent, aws_s3_object.pog_tunnel, aws_iam_role_policy.pog_session]
}

output "pog_lambda_url" {
  description = "Dedicated Pog Function URL. Only the gateway should call this."
  value       = one(aws_lambda_function_url.pog[*].function_url)
}
