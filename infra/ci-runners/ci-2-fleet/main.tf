# The parent root provisions hosts over SSH. This root owns only the
# existing maintain fleet, so an apply never restarts either runner.
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.68"
    }
  }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = ["664427478677"]
}

# Adopt the same fleet even on a fresh checkout. Two runners sharing
# ci-2's tunnel would split requests for the same run across machines.
import {
  to = aws_ec2_fleet.ci_2
  id = "fleet-7a1964ca-0a5e-4eac-9801-b41993700260"
}

locals {
  # One instance, even in a 31-day month. Reserve $46 for the 400 GiB gp3
  # root, the public IPv4 address and the image snapshot.
  max_price = format("%.6f", floor((500 - 46) * 100 / (31 * 24)) / 100)

  subnets = [
    "subnet-02542b781d930344d", # us-east-1a
    "subnet-06c75244578b5ca2e", # us-east-1b
    "subnet-0eee93661c3a5de01", # us-east-1c
    "subnet-08dbd4d16971d40a7", # us-east-1d
    "subnet-08ba99f6d9feaf926", # us-east-1f
  ]

  # Prefer 48 vCPUs with the most RAM for concurrent Linux jobs. The
  # 32-vCPU pools keep other zones available when 12xlarge is too costly.
  instance_types = [
    "r8i-flex.12xlarge",
    "m8i-flex.12xlarge",
    "c8i.12xlarge",
    "c8i-flex.12xlarge",
    "m8i-flex.8xlarge",
    "m7i-flex.8xlarge",
  ]
}

resource "aws_ec2_fleet" "ci_2" {
  type                        = "maintain"
  replace_unhealthy_instances = true
  tags                        = { role = "ci-runner" }

  target_capacity_specification {
    default_target_capacity_type = "spot"
    total_target_capacity        = 1
    spot_target_capacity         = 1
  }

  spot_options {
    allocation_strategy = "capacity-optimized-prioritized"
  }

  launch_template_config {
    # ci-2's baked runner image with nested virtualization for Linux jobs.
    launch_template_specification {
      launch_template_id = "lt-04847c3e4ce15edeb"
      version            = "6"
    }

    dynamic "override" {
      for_each = setproduct(local.instance_types, local.subnets)
      content {
        instance_type = override.value[0]
        subnet_id     = override.value[1]
        priority      = index(local.instance_types, override.value[0]) + 1
        max_price     = local.max_price
      }
    }
  }

  lifecycle {
    prevent_destroy = true
    # Only lowest-price uses a pool count. The provider defaults it to one
    # on import, while EC2 returns zero for capacity-optimized-prioritized.
    ignore_changes = [spot_options[0].instance_pools_to_use_count]
  }
}
