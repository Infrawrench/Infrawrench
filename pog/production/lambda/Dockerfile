# Compile the native binary on the matching Ubuntu 24.04 x86-64 CI runner.
FROM public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 AS adapter
FROM ubuntu:24.04
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libssl3t64 libsqlite3-0 libgcc-s1 tzdata \
 && rm -rf /var/lib/apt/lists/*
COPY --from=adapter /lambda-adapter /opt/extensions/lambda-adapter
WORKDIR /app
COPY --chmod=755 pog_native /app/pog-lambda
RUN ! ldd /app/pog-lambda | grep 'not found'
ENV PORT=8080 AWS_LWA_PORT=8080 AWS_LWA_READINESS_CHECK_PROTOCOL=tcp \
    AWS_LWA_INVOKE_MODE=response_stream AWS_LWA_ASYNC_INIT=true
ENTRYPOINT ["/app/pog-lambda"]
