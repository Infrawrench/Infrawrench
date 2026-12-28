# terraform test -test-directory=pog-tests
# Plan only. Every provider and credential is synthetic.
mock_provider "google" {}
mock_provider "oci" {}
mock_provider "tls" {}
mock_provider "random" {}
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-2a", "us-east-2b"] }
  }
}

variables {
  # Keep local *.auto.tfvars out of the test topology.
  oci_enabled                  = false
  pog_enabled                  = false
  pog_initial_image_tag        = ""
  pog_tunnel_token             = ""
  pog_poller                   = null
  lambda_app_env               = {}
  project_id                   = "example-pog"
  app_env                      = {}
  cluster_name                 = "infrawrench-prod"
  lambda_enabled               = true
  lambda_vpc_enabled           = true
  lambda_initial_image_tag     = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  aws_web_enabled              = true
  session_gateway_tunnel_token = "production-placeholder"
}

run "opt_out" {
  command = plan
  assert {
    condition = (
      length(aws_ecr_repository.pog) == 0 &&
      length(aws_ecr_repository.pog_poller) == 0 &&
      aws_scheduler_schedule.poller[0].state == "ENABLED" &&
      length(aws_iam_role_policy.pog_ci) == 0 &&
      length(aws_instance.pog) == 0 &&
      length(aws_lambda_function.pog) == 0 &&
      length(aws_s3_object.pog_tunnel) == 0
    )
    error_message = "The default deployment must leave Pog disabled."
  }
}

run "bootstrap" {
  command = plan
  variables { pog_enabled = true }
  assert {
    condition = (
      length(aws_ecr_repository.pog) == 2 &&
      length(aws_iam_role_policy.pog_ci) == 1 &&
      length(aws_instance.pog) == 0 &&
      length(aws_lambda_function.pog) == 0
    )
    error_message = "Seed only the new registries and access."
  }
}

run "serving" {
  command = plan
  variables {
    pog_enabled           = true
    pog_initial_image_tag = "pog-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-123-1"
    pog_tunnel_token      = "parallel-placeholder"
  }
  override_data {
    target          = data.aws_secretsmanager_secret_versions.pog_app_env[0]
    override_during = plan
    values = {
      versions = [
        { version_id = "old", version_stages = ["AWSPREVIOUS"] },
        { version_id = "live", version_stages = ["AWSCURRENT"] },
      ]
    }
  }
  assert {
    condition     = aws_lambda_function.pog[0].environment[0].variables.INFRAWRENCH_APP_ENV_VERSION == "live"
    error_message = "The parallel Lambda must use the current production secret version."
  }
  assert {
    condition = (
      length(aws_instance.pog) == 1 &&
      aws_lambda_function.pog[0].architectures[0] == "x86_64" &&
      length(aws_lambda_function.pog) == 1 &&
      aws_lambda_function.pog[0].function_name == "infrawrench-prod-lambda-pog" &&
      aws_lambda_function.pog[0].environment[0].variables.INFRAWRENCH_POLLER == "off" &&
      aws_lambda_function.pog[0].environment[0].variables.INFRAWRENCH_AUTO_BOOTSTRAP == "false" &&
      aws_lambda_function_url.pog[0].invoke_mode == "RESPONSE_STREAM"
    )
    error_message = "Only request-serving resources should be enabled."
  }
  assert {
    condition = (
      aws_ecr_repository.pog["session"].name == "infrawrench-prod-lambda-pog-session" &&
      aws_ecr_repository.pog["lambda"].name == "infrawrench-prod-lambda-pog" &&
      aws_s3_object.pog_tunnel[0].key == "pog/tunnel.env" &&
      aws_s3_object.pog_agent[0].key == "pog/agent.sh"
    )
    error_message = "The session agent and image names must stay separate."
  }
}

run "reject_shared_tunnel" {
  command = plan
  variables {
    pog_enabled           = true
    pog_initial_image_tag = "pog-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-123-1"
    pog_tunnel_token      = "production-placeholder"
  }
  expect_failures = [aws_s3_object.pog_tunnel[0]]
}

run "reject_shared_image" {
  command = plan
  variables {
    pog_enabled           = true
    pog_initial_image_tag = "session-arm64"
  }
  expect_failures = [var.pog_initial_image_tag]
}

run "reject_missing_tunnel" {
  command = plan
  variables {
    pog_enabled           = true
    pog_initial_image_tag = "pog-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-123-1"
  }
  expect_failures = [aws_s3_object.pog_tunnel[0]]
}

run "reject_missing_aws_stack" {
  command = plan
  variables {
    pog_enabled     = true
    aws_web_enabled = false
  }
  expect_failures = [aws_ecr_repository.pog]
}

run "poller_seed" {
  command = plan
  variables { pog_poller = {} }
  assert {
    condition = (
      length(aws_ecr_repository.pog_poller) == 1 &&
      length(aws_iam_role_policy.pog_poller_ci) == 1 &&
      length(aws_ecs_service.pog_poller) == 0 &&
      aws_scheduler_schedule.poller[0].state == "ENABLED"
    )
    error_message = "Publishing an image must leave the existing scheduler in charge."
  }
}

run "poller_standby" {
  command = plan
  variables {
    pog_poller = {
      image_digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
  assert {
    condition = (
      aws_ecs_service.pog_poller[0].desired_count == 0 &&
      aws_scheduler_schedule.poller[0].state == "ENABLED" &&
      !contains(keys(aws_lambda_function.poller[0].environment[0].variables), "INFRAWRENCH_POLLER")
    )
    error_message = "Standby keeps the Lambda clock enabled and the ECS service stopped."
  }
}

run "poller_paused" {
  command = plan
  variables {
    pog_poller = {
      owner        = "paused"
      image_digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
  assert {
    condition = (
      aws_ecs_service.pog_poller[0].desired_count == 0 &&
      aws_scheduler_schedule.poller[0].state == "DISABLED" &&
      aws_lambda_function.poller[0].environment[0].variables.INFRAWRENCH_POLLER == "off"
    )
    error_message = "Neither scheduler can claim during the handoff, including queued Lambda retries."
  }
}

run "poller_active" {
  command = plan
  variables {
    pog_poller = {
      owner        = "pog"
      image_digest = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }
  assert {
    condition = (
      aws_scheduler_schedule.poller[0].state == "DISABLED" &&
      aws_lambda_function.poller[0].environment[0].variables.INFRAWRENCH_POLLER == "off" &&
      !contains(keys(aws_lambda_function.web[0].environment[0].variables), "INFRAWRENCH_POLLER") &&
      aws_ecs_service.pog_poller[0].desired_count == 1 &&
      local.pog_poller_health[1] == "/bin/bash" &&
      strcontains(local.pog_poller_health[3], "/healthz") &&
      aws_ecs_service.pog_poller[0].deployment_maximum_percent == 100 &&
      aws_ecs_service.pog_poller[0].deployment_minimum_healthy_percent == 0 &&
      !aws_ecs_service.pog_poller[0].network_configuration[0].assign_public_ip
    )
    error_message = "Only the private Pog service should schedule work. Leave the web role alone."
  }
}

run "reject_missing_poller_digest" {
  command = plan
  variables { pog_poller = { owner = "pog" } }
  expect_failures = [var.pog_poller]
}

run "reject_invalid_poller_owner" {
  command = plan
  variables { pog_poller = { owner = "both" } }
  expect_failures = [var.pog_poller]
}

run "reject_unpinned_poller_image" {
  command = plan
  variables { pog_poller = { owner = "pog", image_digest = "latest" } }
  expect_failures = [var.pog_poller]
}

run "reject_poller_without_private_network" {
  command = plan
  variables {
    pog_poller         = {}
    lambda_vpc_enabled = false
    aws_web_enabled    = false
  }
  expect_failures = [aws_ecr_repository.pog_poller]
}
