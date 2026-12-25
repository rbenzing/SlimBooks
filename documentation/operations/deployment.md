# Deployment guide

Slimbooks builds to a single artifact that runs unchanged on four kinds of
host. **They differ only in environment variables.** There is no host-specific
code path ([ADR-0002](../adr/0002-environment-driven-not-host-detected.md)),
which is what keeps development and production running the same thing.

| Host | Typical settings | Artifact |
|---|---|---|
| Docker (Linux/ARM) | `TLS_MODE=self` if exposed directly, `off` behind a mesh | `Dockerfile`, `docker-compose.yml` |
| Bare Linux (systemd) | `TLS_MODE=proxy` behind nginx or Caddy | `deploy/systemd/` |
| Windows IIS | `TLS_MODE=proxy`; IIS may supply `PORT` as a named pipe | `deploy/iis/web.config`, **untested** |
| Node PaaS (e.g. Hostinger) | `TLS_MODE=proxy`, `DB_DRIVER=mysql`, `STORAGE_DRIVER=database`, `FEATURE_PDF=off` | Documented variable set |

The artifacts are designed in
[spec 002](../specs/002-deployment-artifacts.md).

## How it runs

One process. `npm run build` produces `dist/client` (the SPA) and `dist/server`
(the compiled backend); `npm start` runs `node dist/server/index.js`, which
serves both the API and the SPA on one port. There is no second server and no
`vite preview` ([ADR-0004](../adr/0004-one-build-tree-one-process.md)).

At boot the process resolves every host-dependent fact once, prints what it
decided, and refuses to start if the configuration is wrong — a missing
`CLIENT_URL`, a required feature whose dependency is absent, or a database
found only at a legacy location. The same summary is available at
`/api/health`.

## What must survive a redeploy

Under the default drivers, exactly two directories. Everything else is rebuilt
from the environment.

- **`DATA_DIR`** (default `./data`) — the SQLite database and its backups
- **`UPLOAD_DIR`** (default `./uploads`) — uploaded logos

On a host with an ephemeral filesystem these must be on persistent storage, or
the install loses its books on the next deploy. **If the host cannot promise
that, use `DB_DRIVER=mysql` and `STORAGE_DRIVER=database` instead** — then
neither directory matters.

The process may be killed at any instant; nothing depends on a clean shutdown
for correctness.

## TLS

`TLS_MODE` decides how TLS reaches the process
([ADR-0005](../adr/0005-declared-tls-termination.md)):

- `off` — plain HTTP. Development, or a container behind a service mesh.
- `self` — this process terminates TLS using `TLS_KEY_PATH` and `TLS_CERT_PATH`.
- `proxy` — something in front terminates it. **Set `TRUST_PROXY_HOPS`**
  (normally `1`).

> `proxy` without a proxy that actually sends `X-Forwarded-For` is an outage,
> not a detail. Every request appears to come from one address, the rate limit
> is shared by all users at once, and the whole install locks out together.

For `TLS_MODE=self`, generate a certificate pair. The script can be run from
anywhere:

```bash
./scripts/generate-certificates.sh
```

It reads `scripts/cert.conf` and writes `certs/server.key` and
`certs/server.crt`, a self-signed RSA-2048 pair valid for 365 days.

## Feature toggles

Each is `auto | on | off`
([ADR-0003](../adr/0003-tri-state-feature-toggles.md)). `auto` enables the
feature when its dependency resolves; `on` requires it and **refuses to boot**
without it; `off` never mounts the routes.

Use `on` in production for anything you are certain the host provides — it
converts a silent degradation into a startup failure you cannot miss. Use
`auto` for the same image on a host that lacks the dependency.

The full list is in the [configuration reference](configuration.md#feature-toggles).

## Recurring invoices

They run inside the application on all four hosts — no crontab, no Task
Scheduler, no PaaS cron panel
([ADR-0006](../adr/0006-in-process-scheduler.md)). Set `FEATURE_SCHEDULER=off`
only if an external scheduler owns them; `/api/cron` is then mounted behind
admin authentication.

---

## Installing from a release

Each [release](https://github.com/rbenzing/SlimBooks/releases) carries a built
tarball. It needs Node.js 24 and no checkout.

```bash
gh attestation verify slimbooks-X.Y.Z.tar.gz --repo rbenzing/SlimBooks   # optional
mkdir slimbooks && tar -xzf slimbooks-X.Y.Z.tar.gz -C slimbooks
cd slimbooks
npm ci --omit=dev
sh scripts/generate-secrets.sh      # Windows: scripts\generate-secrets.bat
```

That creates `.env` with the three secrets filled in. In it, set
`NODE_ENV=production` and `CLIENT_URL` to the address people use. Then:

```bash
npm start
```

The log prints a **setup code**. Open the app and enter it to create the
administrator.

If `npm ci` fails building `better-sqlite3`, install `python3`, `make` and a C++
compiler. To upgrade, back up, stop the app, unpack the new tarball over the
folder, run `npm ci --omit=dev` again and start. `.env`, `data/` and `uploads/`
are not in the tarball, so they are left alone.

## Docker

```bash
git clone https://github.com/rbenzing/SlimBooks.git
cd SlimBooks

./scripts/generate-secrets.sh              # fills .env from .env.example
./scripts/generate-certificates.sh   # compose sets TLS_MODE=self

docker compose up -d
docker compose logs | grep "Setup code"   # to create the administrator
```

Compose maps `8080:3002`, so the application is reachable on port 8080 of the
host. `.env` is passed in at run time through `env_file`, never baked into the
image, so secrets never end up in a layer.

The container runs with a read-only root filesystem, all capabilities dropped
except `CHOWN`/`SETGID`/`SETUID`, `no-new-privileges`, and memory and CPU limits.
`./data` and `./uploads` are bind-mounted, and the certificate and key are
mounted read-only.

It runs as `DOCKER_UID`:`DOCKER_GID` from `.env` (1001 when unset). On Linux
`generate-secrets.sh` sets them to yours, so the books on disk belong to you. A
one-off `permissions` service hands `./data` and `./uploads` to that user before
the app starts.

The certificate script closes `certs/` to other accounts and leaves the two files
readable, so the container can open them whoever it runs as. If you supply your
own pair, do the same: `chmod 700 certs && chmod 644 certs/server.*`.

### Using MySQL or MariaDB

The compose file names no database — that is environment, and it lives in
`.env`. Set the credentials there:

```env
DB_DRIVER=mysql
DB_NAME=slimbooks
DB_USER=slimbooks
DB_PASSWORD=...
STORAGE_DRIVER=database
```

A container's view of the network is not the host's, so the *address* is set
separately from the credentials. `DOCKER_DB_HOST` and `DOCKER_DB_PORT` are the
container's route; `DB_HOST` and `DB_PORT` stay the host's, so `npm run dev`
and `docker compose up` can both reach the same server.

**Database container publishing a host port** — nothing else to do:

```env
DOCKER_DB_HOST=host.docker.internal
DOCKER_DB_PORT=3308
```

`extra_hosts` in the compose file makes that name work on Linux as well as
Docker Desktop.

**Database container reached by name** — no published port needed:

```bash
docker network connect slimbooks_default <db-container>
```

```env
DOCKER_DB_HOST=<db-container>
DOCKER_DB_PORT=3306
```

MariaDB is opened with `DB_DRIVER=mysql`; one driver serves both, and both are
verified — MariaDB 10.11.18 and MySQL 8.4.11 build a schema of 207 columns and
81 indexes that is identical bar each server's own metadata rendering.

Create the database and a user scoped to it before the first boot — the
application builds its own schema, but it will not create the database:

```sql
CREATE DATABASE slimbooks CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'slimbooks'@'%' IDENTIFIED BY '...';
GRANT ALL PRIVILEGES ON slimbooks.* TO 'slimbooks'@'%';
```

With `STORAGE_DRIVER=database` the container holds no state of its own and can
be destroyed and recreated freely.

Leave `DB_DRIVER` unset to use SQLite instead; the database is then a file in
`DATA_DIR`, which is a volume.

## Bare Linux (systemd)

The unit is [deploy/systemd/slimbooks.service](../../deploy/systemd/slimbooks.service),
in the release tarball and the repository. It expects Node 24 at
`/usr/bin/node`, the application in `/opt/slimbooks`, and nginx or Caddy in
front terminating TLS.

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin slimbooks
sudo mkdir -p /opt/slimbooks /var/lib/slimbooks/data /var/lib/slimbooks/uploads /etc/slimbooks
sudo chown -R slimbooks:slimbooks /var/lib/slimbooks

sudo tar -xzf slimbooks-X.Y.Z.tar.gz -C /opt/slimbooks
cd /opt/slimbooks
sudo env PUPPETEER_CACHE_DIR=/opt/slimbooks/.cache/puppeteer npm ci --omit=dev

sudo install -m 600 deploy/systemd/slimbooks.env.example /etc/slimbooks/slimbooks.env
sudo nano /etc/slimbooks/slimbooks.env      # CLIENT_URL and the three secrets
sudo cp deploy/systemd/slimbooks.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now slimbooks
sudo journalctl -u slimbooks | grep "Setup code"
```

The service can write to `DATA_DIR` and `UPLOAD_DIR` and nowhere else. Backups
go to `DATA_DIR/backups`. To send them elsewhere with `BACKUP_DIR`, add that
folder to `ReadWritePaths=` in the unit and give it to the `slimbooks` user.

The proxy must send `X-Forwarded-For`. Caddy does; in nginx add
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.

PM2 is deliberately not supported
([ADR-0016](../adr/0016-process-managers.md)).

## Windows IIS

> **Untested.** [deploy/iis/web.config](../../deploy/iis/web.config) has never
> been run against an IIS server. Treat it as a starting point.

1. Install Node 24, the
   [HttpPlatformHandler](https://www.iis.net/downloads/microsoft/httpplatformhandler)
   module and [URL Rewrite](https://www.iis.net/downloads/microsoft/url-rewrite).
2. Allow the rewrite rule to set the visitor's address, once per server, from an
   administrator prompt:

   ```bat
   %windir%\system32\inetsrv\appcmd.exe set config -section:system.webServer/rewrite/allowedServerVariables /+"[name='HTTP_X_FORWARDED_FOR']" /commit:apphost
   ```

3. Unpack the release into the site folder, copy `deploy\iis\web.config` to the
   top of it, and install from a command prompt in that folder:

   ```bat
   set PUPPETEER_CACHE_DIR=C:\slimbooks-puppeteer
   npm ci --omit=dev
   ```

   The variable puts Chrome, used for PDF export, where the application pool can
   read it. Without it Chrome goes into your own profile and PDF export is off.
4. Copy `.env.example` to `.env` in the same folder. Set `CLIENT_URL`, the
   three secrets, and `DATA_DIR` and `UPLOAD_DIR` to folders outside it.
5. Create `C:\slimbooks-logs`. Give the application pool's identity Modify on
   it, on the data folder and on the upload folder, and Read & execute on
   `C:\slimbooks-puppeteer`.
6. Set the application pool to **No Managed Code**, **Start Mode**
   `AlwaysRunning` and **Idle Time-out** `0`. Recurring invoices and backups run
   inside the process, so they stop while IIS has it shut down.

The setup code is in the log file under `C:\slimbooks-logs`.

> **URL Rewrite is a prerequisite, not an extra.** HttpPlatformHandler forwards
> to localhost without adding `X-Forwarded-For`, so the rule in `web.config`
> supplies it from `{REMOTE_ADDR}`. Without it the install locks out at around
> the tenth concurrent user
> ([ADR-0016](../adr/0016-process-managers.md)).

## Node PaaS (Hostinger and similar)

There is no file the platform reads — it takes a start command and panel-set
variables.

| Setting | Value |
|---|---|
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |

Four variables are **not optional**:

| Variable | Value | Why |
|---|---|---|
| `DB_DRIVER` | `mysql` | The disk is wiped on every redeploy; SQLite loses every invoice, client and payment |
| `STORAGE_DRIVER` | `database` | Otherwise every logo disappears on the next deploy |
| `TLS_MODE` | `proxy` | The platform terminates TLS |
| `FEATURE_PDF` | `off` | No Chromium available |

The first two are architectural. No start command or volume setting fixes them.

---

## Health checks

| Endpoint | Returns |
|---|---|
| `GET /api/health` | Status, database connectivity, version, resolved features and providers |
| `GET /api/health/detailed` | The above plus record counts, uptime, memory, Node version, platform (admin) |
| `GET /api/health/ready` | Readiness |
| `GET /api/health/live` | Liveness |

`/api/health` is the fastest way to answer "why is there no PDF button here" —
it reports what this instance actually resolved, without needing container
logs.

**`/api/health` and `/api/health/detailed` answer 503 when the database is
unreachable**; `/api/health/live` stays 200 while the process is alive. Point a
load balancer or an orchestrator's readiness probe at `/api/health` or
`/api/health/ready`, and its liveness probe at `/api/health/live` — a process
that cannot reach its database should be taken out of rotation, not restarted.

> **Before 3.0.0 these returned 200 even with the database down**, saying
> `"database": "disconnected"` in a body nothing was reading. If you built a
> monitor that parses the body to work around that, it keeps working; if you
> gave an instance a passing grade on the status code alone, it was lying to
> you.

## Going live

- [ ] `JWT_SECRET`, `JWT_REFRESH_SECRET` and `SESSION_SECRET` generated, not blank
- [ ] `CLIENT_URL` set to the address users actually reach
- [ ] `NODE_ENV=production`
- [ ] `FEATURE_DEBUG=off`, `ENABLE_SAMPLE_DATA=false`
- [ ] `TLS_MODE` correct for the topology, and `TRUST_PROXY_HOPS` set if `proxy`
- [ ] `DATA_DIR` and `UPLOAD_DIR` on storage that survives a redeploy — **or**
      `DB_DRIVER=mysql` with `STORAGE_DRIVER=database`
- [ ] Backups running and **restored once** to prove they work
- [ ] Firewall permits only what you intend to expose
- [ ] `/api/health` reachable and reporting the features you expect

## Updating

```bash
git pull
npm ci
npm run build
# restart the process

# Docker instead:
./scripts/deploy.sh
```

Migrations run automatically at boot. Take a backup first — see
[backup and restore](backup-and-restore.md) and [upgrading](upgrading.md).

## Related

- [Configuration reference](configuration.md) — every variable
- [Database backends](database-backends.md) — SQLite vs MySQL/MariaDB
- [Troubleshooting](troubleshooting.md) — boot failures and their causes
- [Raspberry Pi](raspberry-pi.md) — one host walked through end to end
