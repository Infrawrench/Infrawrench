---
title: "Introducing Ombud Hosting: deploy from your Git repo"
description: Enable hosting when you create an Ombud repository, deploy with managed infrastructure, and move services to your own cloud accounts when you need to.
date: 2026-12-11
author: The Infrawrench team
---

Creating a Git repository takes seconds. Getting the project behind it onto a URL can mean setting up a database, choosing a runtime and wiring them together before anyone can try it.

With **Ombud Hosting**, you can enable deployment when you create the repository. Tick **Host on Ombud** on the new repository form. For an existing repository, start from the **Hosting** tab.

![The new repository form in Ombud, with hosting options visible](/blog/ombud-hosting/new-repository.png)

## What runs your project

Ombud inspects the repository and maps the deployment into `.infrawrench/deploy.yml`. A deployment can use Cloudflare Workers, Neon Postgres and AWS Lambda with SnapStart. Ombud manages those services by default. On Workers, skew protection helps keep an open page talking to the version that served it during a rollout.

## Move to your own cloud accounts

If you need a service in an account you control, open **Repository Settings**, then **Hosting**. You can move supported services to your own connected Neon, Cloudflare or AWS accounts and review the migration steps before confirming.

[Create a repository on Ombud](https://ombud.io) or [watch the walkthrough](https://x.com/just_some_dev/status/2131114154316685772).
