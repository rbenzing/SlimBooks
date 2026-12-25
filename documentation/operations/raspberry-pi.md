# Raspberry Pi

One host, walked through end to end. This is a worked example of the Docker
target from the [deployment guide](deployment.md), not a separate way of
running Slimbooks — a Pi runs the same artifact as everything else.

## Prerequisites

- A Raspberry Pi running Raspberry Pi OS
- SSH access
- An internet connection

## Automated setup

```bash
curl -fsSL https://raw.githubusercontent.com/rbenzing/slimbooks/main/scripts/setup-raspberry-pi.sh | bash
sudo reboot
```

`scripts/setup-raspberry-pi.sh` installs Docker and Docker Compose and Node.js,
creates `/opt/slimbooks`, configures the `ufw` firewall if it is present, adds
a systemd unit and sets up logrotate. It installs no backup job: the
application [backs itself up](#backups).

Then:

```bash
cd /opt/slimbooks
git clone https://github.com/rbenzing/slimbooks.git .

./scripts/generate-secrets.sh
nano .env                                            # review CLIENT_URL, CORS_ORIGIN

./scripts/generate-certificates.sh     # compose sets TLS_MODE=self

./scripts/deploy.sh
```

The application is then reachable at `https://your-pi-ip:8080`.

## Manual setup

If you would rather not run the script.

### 1. System preparation

```bash
sudo apt update && sudo apt upgrade -y

# Docker
curl -fsSL https://get.docker.com -o get-docker.sh
sh get-docker.sh
sudo usermod -aG docker $USER

# Node.js 24 — required by package.json
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
```

Modern Docker includes Compose as `docker compose`; no separate install is
needed.

### 2. Application

```bash
sudo mkdir -p /opt/slimbooks
sudo chown $USER:$USER /opt/slimbooks
cd /opt/slimbooks

git clone https://github.com/rbenzing/slimbooks.git .
```

### 3. Secrets

The server will not start without these.

```bash
./scripts/generate-secrets.sh
```

This creates `.env` from `.env.example` with all three secrets filled in,
backing up any existing `.env` first. Full detail, including doing it by hand,
is in [secrets](secrets.md).

### 4. Build and run

```bash
npm ci
npm run build

./scripts/generate-certificates.sh   # compose sets TLS_MODE=self
# set DOCKER_CLIENT_URL in .env to the https address users will reach

docker compose up -d
```

`npm ci --omit=dev` is the production install; the full `npm ci` above is
needed because `npm run build` uses dev dependencies. The Docker image does
both stages itself, so building on the host is only necessary if you intend to
run `npm start` directly.

## Firewall

```bash
sudo ufw enable
sudo ufw allow 22/tcp      # SSH
sudo ufw allow 8080/tcp    # Slimbooks
```

## Monitoring

```bash
curl -k https://localhost:8080/api/health   # -k because the cert is self-signed
docker compose logs -f
docker compose ps
```

Container logs are capped by the json-file driver at 3 files × 10 MB.

## Backups

The application backs itself up daily while it is running, into
`/opt/slimbooks/data/backups` on the Pi. A dump there holds the whole database;
receipts and logos are copied into `receipts/` and `uploads/` beside it.
**Settings → Backup & Restore** shows the date of the last one.

That folder is on the same SD card as the database, so copy it to another
machine. Run this from that machine, not from the Pi:

```bash
rsync -a pi@<pi-address>:/opt/slimbooks/data/backups/ ./slimbooks-backups/
```

"Permission denied" means the dumps belong to another user: the container runs as
1001 unless `.env` sets `DOCKER_UID` and `DOCKER_GID`. On an older install, set
them as [upgrading to 4.0.0](upgrading.md#to-400) describes.

The dumps contain password hashes and mail and payment keys, so keep the copy
somewhere private. `.env` is not in them; keep a copy of it too. See
[backup and restore](backup-and-restore.md).

### Installed before 4.1?

Earlier versions of the setup script added their own cron job. It only copied
the database and `uploads/`, not receipts. To remove it:

```bash
crontab -l | grep -v slimbooks-backup | crontab -
sudo rm /usr/local/bin/slimbooks-backup
```

Its old copies stay in `/opt/slimbooks-backups`.

## Troubleshooting

**The container will not start.**

```bash
docker compose logs
docker compose config
```

**Port already in use.**

```bash
sudo netstat -tulpn | grep 8080
```

Change the host side of the mapping in `docker-compose.yml`.

**Data directory permissions.** Compose hands `./data` and `./uploads` to the
user the container runs as. See
[troubleshooting](troubleshooting.md).

General boot failures and their causes are in
[troubleshooting](troubleshooting.md).

## Updating

```bash
cd /opt/slimbooks
git pull
./scripts/deploy.sh
```

Migrations run automatically at boot. Back up first — see
[upgrading](upgrading.md).
