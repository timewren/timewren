# Install TimeWren

All methods use `ghcr.io/timewren/timewren:<version>`; the Docker Hub mirror name
is `docker.io/mahoje/timewren:<version>`. Images must be published before use.
Pin a release for controlled upgrades.
All app services set `MIGRATE_ON_START=1`. PostgreSQL is required; Valkey is
optional for one replica. Local file storage needs a persistent volume.

| Method          | Files                                      | Notes                                                                                          | Guide                                                               |
| --------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| One line        | `scripts/install.sh`                       | Downloads release files, generates secrets, pulls images; Docker required                      | [Quick install](https://timewren.com/docs/install/quick)            |
| Docker Compose  | `docker-compose.yml`, `.env.example`       | App, PostgreSQL, scheduler; optional Valkey profile                                            | [Compose](https://timewren.com/docs/install/docker-compose)         |
| Automatic HTTPS | `docker-compose.caddy.yml`                 | Overlay; `CADDY_DOMAIN`, public DNS and TCP 80/443 required                                    | [Reverse proxy](https://timewren.com/docs/operations/reverse-proxy) |
| Coolify         | [coolify/](coolify/)                       | Generated secrets and service domain; root Compose file is a compatibility symlink             | [Coolify](https://timewren.com/docs/install/coolify)                |
| Dokploy         | [dokploy/](dokploy/)                       | Compose, template variables, generated domain and volumes                                      | [Dokploy](https://timewren.com/docs/install/dokploy)                |
| Railway         | [railway/](railway/), `railway.json`       | Repository button needs manual database, volume and scheduler setup until template publication | [Railway](https://timewren.com/docs/install/railway)                |
| Render          | [render/](render/), `render.yaml`          | Paid web disk, scheduler worker and managed PostgreSQL; encryption key entered at deployment   | [Render](https://timewren.com/docs/install/render)                  |
| Kubernetes      | [../charts/timewren/](../charts/timewren/) | Helm; external or simple bundled PostgreSQL/Valkey, PVC, CronJobs                              | [Kubernetes](https://timewren.com/docs/install/kubernetes)          |

Configure mail, integrations and S3 with the names in [`.env.example`](../.env.example).
The scheduler uses `APP_URL` internally to reach the app; public links and auth
use `NEXT_PUBLIC_APP_URL`. Keep exactly one scheduler (or one set of Helm
CronJobs). The image includes `scripts/cron.mjs`, which reads the existing cron
schedule without executing shell commands and runs as the app's unprivileged user.
The old source-built `cron/` container remains available for source deployments.

## Upgrades and persistence

`/api/health` reports the running `version` next to `status`, so one request
shows whether an upgrade is live and healthy:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Back up PostgreSQL, uploaded files and `.env`/the platform secrets before an
upgrade. Preserve `ENCRYPTION_KEY`: replacing it makes saved integration tokens
unreadable. Keep one app replica when using local storage. The templates
here set `MIGRATION_FAILURE=stop`: when a migration fails, the app does not
start and its log says why. Set the previous version back to run again (the
failed migration was rolled back), or set `MIGRATION_FAILURE=continue` to start
on the old schema. Set `HEALTH_SCHEMA_CHECK=off` with it: the health check can
otherwise report the old schema as an error, and `cron` waits for a healthy app.
With `continue` and the check on, `/api/health` answers 503 with
`"schema": { "status": "behind" }`. Platforms that wait for the health check
(Swarm, Kubernetes) then keep the previous version running; with plain Compose the
container shows as `unhealthy`. Traefik's Docker provider, which Dokploy and
Coolify use, normally sends no traffic to an unhealthy container, so the site can
be unreachable until the migration is fixed. Read the startup log for the error,
fix it and restart. A database that is newer than the image, as after a rollback,
stays healthy.

For Compose, run `scripts/upgrade.sh` in the installation directory: it backs up,
replaces the stack files and the `TIMEWREN_VERSION` line in `.env`, and goes back
if the new version does not start. The installer never overwrites an existing `.env`.
The installer rebuilds on each run when the installation directory contains
`Dockerfile` and `package.json`; standalone installations only pull images.
Cron schedules always use Europe/Copenhagen, independently of the app's `TZ`.

For source builds, use the commented build block in `docker-compose.yml` or
the [development instructions](../README.md#local-development).

## Maintainer publication

The files here do not publish or deploy anything. The maintainer must publish
the release images and tags, enable public pulls for the GHCR/Docker Hub
organisation, publish Railway's multi-service template and update its button,
and submit the Coolify/Dokploy templates. Validate an actual deployment on each
platform after publication. Render's button uses the repository Blueprint.

Template sources and schemas are linked in each platform README; these files
are staging artifacts for upstream submission, not claims of marketplace listing.
