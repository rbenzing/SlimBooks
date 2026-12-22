# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 3.2.x | Yes |
| ≤ 3.1.x | No |

Slimbooks is self-hosted, so "supported" means fixes are published — applying
them is the operator's job.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

Report it privately through
[GitHub Security Advisories](https://github.com/rbenzing/SlimBooks/security/advisories/new),
which lets us discuss and fix the issue before it is public.

Please include:

- what the vulnerability is, and what an attacker gains
- steps to reproduce, or a proof of concept
- the version and configuration you found it on — especially `DB_DRIVER`,
  `STORAGE_DRIVER`, `TLS_MODE` and which feature toggles are on
- anything you think we would get wrong about the impact

You will get an acknowledgement, and an assessment once we have reproduced it.
If we disagree about severity we will say so and explain why, rather than
quietly downgrading it.

This is a small project maintained by one person. Response times are best
effort, not contractual.

## Scope

**In scope:** the application, its default configuration, the deployment
artifacts in this repository, and the documented deployment paths.

**Out of scope:**

- Vulnerabilities in a deployment's own infrastructure — your reverse proxy,
  your OS, your network.
- Findings that require configuration the documentation tells you not to use.
  `FEATURE_DEBUG=on` in production and blank signing secrets are documented
  hazards, not vulnerabilities.
- Missing hardening headers on an install running `TLS_MODE=off`, which is
  documented as being for development or a service mesh.
- Automated scanner output with no demonstrated impact.

## For operators

The following are your responsibility, and getting one wrong is the most likely
way a Slimbooks install gets compromised.

### Set the three signing secrets

`JWT_SECRET`, `JWT_REFRESH_SECRET` and `SESSION_SECRET`. **The server refuses
to start without `JWT_SECRET`, or with any of the three set to a placeholder
published in this repository.**

```bash
./scripts/generate-secrets.sh
```

See [secrets](documentation/operations/secrets.md).

### Set `TRUST_PROXY_HOPS` correctly

With `TLS_MODE=proxy`, forwarded headers are trusted. If the proxy does not
actually send `X-Forwarded-For`, every request appears to come from one address
and the rate limiter attributes them all to one bucket — **the whole install
locks out together.**

If forwarded headers are trusted when nothing is in front of the process, any
client can spoof its own address and defeat the rate limiter entirely. This is
why `TRUST_PROXY_HOPS` is forced to `0` outside `proxy` mode.

### Turn off what you are not using

`ENABLE_SAMPLE_DATA=false` in production. Self-registration is closed unless
`FEATURE_SIGNUP=on`; anyone who registers can read all the records. A toggle set to `off` does not mount the
routes at all, rather than guarding them.

### Use TLS

The application handles financial data. Terminate TLS at the process
(`TLS_MODE=self`) or in front of it (`TLS_MODE=proxy`).

### Keep backups, and restore one

A backup that has never been restored is a hypothesis. See
[backup and restore](documentation/operations/backup-and-restore.md).

## What the application does by default

- **Bearer-token authentication** with silent refresh and refresh-token
  rotation
- **bcrypt** password hashing, cost configurable (default 12)
- **Account lockout** after repeated failed logins (default 5 attempts,
  30 minutes)
- **Rate limiting** globally and, more tightly, on login
- **Security headers** via Helmet
- **Server-side input validation**, with all queries parameterised
- **Storage keys validated before any path arithmetic**, so a user-influenced
  value cannot escape the storage root
- **PDF rendering restricted to this installation's own origin.** The renderer
  is a real browser running inside your network, so a caller-supplied URL would
  otherwise reach anything the host can — cloud instance metadata included
- **Outbound mail restricted to addresses this installation already holds**, so
  a signed-in account cannot use your domain and SMTP reputation as a relay
- **Stripe webhooks verified by signature** before anything is written
- **No telemetry.** Nothing phones home.

The Stripe secret key is read server-side only and never reaches the browser.
