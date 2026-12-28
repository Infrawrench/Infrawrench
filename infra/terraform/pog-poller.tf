# The scheduler has one owner. First seed an image with pog_poller = {}.
# A handoff always goes through paused, allowing earlier invocations to drain.
variable "pog_poller" {
  description = "Immutable scheduler image and production clock owner. Use paused for both handoff directions."
  type = object({
    image_digest = optional(string, "")
    owner        = optional(string, "lambda")
  })
  default = null
  validation {
    condition = var.pog_poller == null ? true : (
      contains(["lambda", "paused", "pog"], var.pog_poller.owner) &&
      (var.pog_poller.image_digest == "" ? var.pog_poller.owner == "lambda" : can(regex("^sha256:[0-9a-f]{64}$", var.pog_poller.image_digest)))
    )
    error_message = "Use lambda, paused or pog. Supply a published sha256 image digest before retiring Lambda."
  }
}

locals {
  pog_poller_name    = "${local.lambda_name}-pog-poller"
  pog_poller_enabled = var.pog_poller != null
  pog_poller_ready   = try(var.pog_poller.image_digest, "") != ""
  poller_owner       = try(var.pog_poller.owner, "lambda")
  pog_poller_health  = ["CMD", "/bin/bash", "-ec", trimspace(file("${path.module}/pog-poller-health.sh"))]
}

resource "aws_ecr_repository" "pog_poller" {
  count                = local.pog_poller_enabled ? 1 : 0
  name                 = local.pog_poller_name
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  lifecycle {
    precondition {
      condition     = local.lambda_functions && local.lambda_vpc
      error_message = "The Pog poller requires the Lambda app secret, private subnets and fixed egress."
    }
  }
}

# Publishing an image alone cannot change which scheduler runs.
resource "aws_iam_role_policy" "pog_poller_ci" {
  count = local.pog_poller_enabled && local.lambda_enabled ? 1 : 0
  name  = "publish-pog-poller"
  role  = aws_iam_role.lambda_ci[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:CompleteLayerUpload",
        "ecr:DescribeImages", "ecr:GetDownloadUrlForLayer", "ecr:InitiateLayerUpload",
        "ecr:PutImage", "ecr:UploadLayerPart",
      ]
      Resource = aws_ecr_repository.pog_poller[0].arn
    }]
  })
}

resource "aws_ecs_cluster" "pog_poller" {
  count = local.pog_poller_ready ? 1 : 0
  name  = local.pog_poller_name
}

resource "aws_cloudwatch_log_group" "pog_poller" {
  count             = local.pog_poller_ready ? 1 : 0
  name              = "/ecs/${local.pog_poller_name}"
  retention_in_days = 30
}

resource "aws_security_group" "pog_poller" {
  count       = local.pog_poller_ready ? 1 : 0
  name        = local.pog_poller_name
  description = "Pog background work in private subnets, outbound only"
  vpc_id      = aws_vpc.lambda[0].id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# Only the ECS agent can use this role. The application gets no AWS task
# credentials. Updated app-env values take effect on task replacement.
resource "aws_iam_role" "pog_poller_execution" {
  count = local.pog_poller_ready ? 1 : 0
  name  = "${local.pog_poller_name}-execution"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "pog_poller_execution" {
  count = local.pog_poller_ready ? 1 : 0
  role  = aws_iam_role.pog_poller_execution[0].id
  name  = "start-poller"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
        Resource = aws_ecr_repository.pog_poller[0].arn
      },
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.app_env[0].arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.pog_poller[0].arn}:*"
      }
    ]
  })
}

resource "aws_ecs_task_definition" "pog_poller" {
  count                    = local.pog_poller_ready ? 1 : 0
  family                   = local.pog_poller_name
  execution_role_arn       = aws_iam_role.pog_poller_execution[0].arn
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  # The scheduler and sandbox processes share the task. Two concurrent
  # production workflows saturated one CPU even with the scheduler mostly idle.
  cpu    = "2048"
  memory = "4096"

  runtime_platform {
    cpu_architecture        = "X86_64"
    operating_system_family = "LINUX"
  }
  container_definitions = jsonencode([{
    name      = "poller"
    image     = "${aws_ecr_repository.pog_poller[0].repository_url}@${var.pog_poller.image_digest}"
    essential = true
    user      = "1000:1000"
    linuxParameters = {
      initProcessEnabled = true
      # ECS returns an empty add list. Match it to avoid replacing an
      # unchanged task on every plan, including a change of owner.
      capabilities = { add = [], drop = ["ALL"] }
    }
    readonlyRootFilesystem = true
    stopTimeout            = 120
    secrets = [{
      name      = "INFRAWRENCH_POLLER_APP_ENV"
      valueFrom = aws_secretsmanager_secret.app_env[0].arn
    }]
    healthCheck = {
      # Both the native image and the rollback image have Bash. Check the
      # actual lease-aware HTTP status, including the 503 while on standby.
      command     = local.pog_poller_health
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 90
    }
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.pog_poller[0].name
        awslogs-region        = var.aws_region
        awslogs-stream-prefix = "pog"
      }
    }
  }])
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_ecs_service" "pog_poller" {
  count           = local.pog_poller_ready ? 1 : 0
  name            = local.pog_poller_name
  cluster         = aws_ecs_cluster.pog_poller[0].id
  task_definition = aws_ecs_task_definition.pog_poller[0].arn
  launch_type     = "FARGATE"
  desired_count   = local.poller_owner == "pog" ? 1 : 0

  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  wait_for_steady_state              = true
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = aws_subnet.lambda_private[*].id
    security_groups  = [aws_security_group.pog_poller[0].id]
    assign_public_ip = false
  }
  timeouts {
    create = "10m"
    update = "10m"
  }
  depends_on = [
    aws_iam_role_policy.pog_poller_execution,
    aws_route_table_association.lambda_private,
    aws_scheduler_schedule.poller,
  ]
}
