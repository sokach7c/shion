# syntax=docker/dockerfile:1
# Shion controller image: API + console + subscription portal on one port (29880).
# Base images are pinned by digest; update them by hand.

FROM ghcr.io/astral-sh/uv:0.12.1@sha256:cf4eedcaa81655197f625739489effcbe71b61ceb1506f332c3facae5deceded AS uv

# ---------------------------------------------------------------- API deps --
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS api-build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1
# Compilers only for dependencies without a wheel on the target architecture; not in the runtime image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build/shion-api
COPY shion-api/pyproject.toml shion-api/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

# ------------------------------------------------------------------ console --
# Static assets are architecture independent: build once on the native platform.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS ui-build
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
WORKDIR /build/shion-ui
COPY shion-ui/package.json shion-ui/pnpm-lock.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY shion-ui/index.html shion-ui/vite.config.ts shion-ui/tsconfig*.json ./
COPY shion-ui/src/ ./src/
COPY shion-ui/public/ ./public/
ARG UI_BUILD_THREADS=2
RUN VITE_APP_TITLE=Shion ROLLDOWN_WORKER_THREADS=$UI_BUILD_THREADS RAYON_NUM_THREADS=$UI_BUILD_THREADS pnpm build

# ------------------------------------------------------------------ runtime --
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS runtime
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Shion" \
      org.opencontainers.image.description="Shion management API, console and subscription portal" \
      org.opencontainers.image.version=$VERSION \
      org.opencontainers.image.revision=$REVISION
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    SHION_CONFIG=/app/shion-api/config.yml \
    SHION_REQUIRE_UI=1 \
    TZ=Asia/Shanghai
# PostgreSQL 18 client tools (pg_dump / pg_restore) back the online backup and restore features.
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini bash ca-certificates curl tzdata \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc \
       -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && echo 'deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main' \
       > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/shion-api/data /app/shion-api/logs /opt/shion
COPY --from=api-build /opt/venv/ /opt/venv/
COPY shion-api/app/ /app/shion-api/app/
COPY shion-api/migrations/ /app/shion-api/migrations/
COPY shion-api/alembic.ini shion-api/run.py /app/shion-api/
COPY --from=ui-build /build/shion-ui/dist/ /app/shion-ui/dist/
COPY deploy/healthcheck.py /opt/shion/healthcheck.py
COPY --chmod=755 deploy/entrypoint.sh /opt/shion/entrypoint.sh
# Runs as root: setup.sh writes the bind-mounted config.yml as 0600 owned by the host user,
# which a fixed non-root UID could not read without changing ownership on the host.
WORKDIR /app/shion-api
EXPOSE 29880
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["python", "/opt/shion/healthcheck.py"]
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/shion/entrypoint.sh"]
CMD ["serve"]
