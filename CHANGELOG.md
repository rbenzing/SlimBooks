# Changelog

All notable changes to Slimbooks are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [semantic versioning](https://semver.org/spec/v2.0.0.html)
as [documentation/development/releasing.md](documentation/development/releasing.md)
defines it for a self-hosted application.

Upgrade instructions live in
[documentation/operations/upgrading.md](documentation/operations/upgrading.md).

## [Unreleased]

## [4.1.0] — 2026-12-25

### Upgrading

- Check the tax ID and notes of clients you added or imported. They were not saved.
- On a Raspberry Pi set up before 4.1, remove the old backup cron job. See
  [the Pi guide](documentation/operations/raspberry-pi.md#installed-before-41).

### Added

- Expense categories **Owner's Draw / Personal** and **Income Tax Payment**,
  neither deducted nor counted against profit, with hints on Wages, Rent and
  Utilities.
- The tax year summary opens lines 1 and 2 to show what is in them, and its CSV
  names receipt files and payment methods.
- The audit log records payments Stripe books or takes back and invoices raised
  by recurring billing.
- CSV exports carry every column that changes money or tax: a payment's invoice
  number and **Not a sale**, an expense's status, notes and billable flag, and a
  client's tax ID and notes. Importing a payment links it to the invoice with
  that number.
- A systemd unit in `deploy/systemd/` and a `web.config` for IIS in
  `deploy/iis/`. The IIS one has not been run on an IIS server.
- The release tarball carries the licence, `deploy/` and the secret generators.

### Changed

- New installs start on the cash basis. Existing installs keep their setting.
- **Settings > Backup & Restore** shows row counts the server takes, including
  receipts, and says when logos are not part of the database download.
- The Raspberry Pi script no longer installs its own nightly copy, which missed
  receipts. The app's backups do the job. To remove the old cron job, see
  [the Pi guide](documentation/operations/raspberry-pi.md#installed-before-41).
- Saving changed amounts on a sent or overdue invoice asks first.
- The dashboard's revenue follows your accounting method, without sales tax and
  net of refunds, as the reports count it.
- The tax year summary offers 2023 onward. Earlier forms number lines
  differently and had another limit on meals.

- A payment can no longer be saved as refunded without a refund date, unless it
  was received, when today is used. This includes CSV imports.
- The API refuses an invoice status of `refunded` or any other unknown value,
  and a recurring template date that is not a real `YYYY-MM-DD` day.

### Fixed

- The tax year summary printed "other expenses" as line 27b for 2024 and 2025,
  where the form has 27a.
- A part-paid invoice counted as wholly unpaid in the profit and loss, invoice
  and client reports.
- CSV exports of accented text opened garbled in some spreadsheets.
- The due date of an invoice with money against it could not be changed,
  including on invoices saved with "No Tax" or "No Shipping".
- Adding a pending or failed payment to an invoice marked paid with no payment
  on record removed its income from cash-basis reports.
- A Stripe refund that arrived before its payment was lost. Stripe is now asked
  to send it again.
- `db:import` of a 3.x export now makes the repairs an upgrade makes, such as
  marking fully paid invoices paid.
- Uploading a database with missing columns is refused and the current books are
  kept. Before, it reported success.
- A new client's tax ID and notes were not saved. Both were dropped when the
  client was created, including by CSV import; editing saved them. Check the
  clients you added.
- Importing a CSV broke on line breaks inside a quoted field.
- CSV import skipped expenses with no description, which the expense form allows.
- "Add your first client" on the invoice screen did nothing.

## [4.0.0] — 2026-12-24

### Upgrading

- Accrual figures now deduct refunds. If you adjusted a sale by hand to make up
  for this, check that year.
- Mark owner transfers and loans recorded as payments as **Not a sale**.
- API: expenses and payments are stored to the cent, and unknown expense
  statuses and dates that are not `YYYY-MM-DD` are refused.
- Expenses that record paying sales tax to your state should use the new
  **Sales Tax Remitted** category. Filed under Taxes & Licenses they are
  deducted, although the tax was never counted as income.
- `.env.example` set `HOST=localhost`, which lets only the server itself reach
  the app. Remove the line unless a proxy on the same machine is the only client.
- Docker behind a proxy: set `DOCKER_TLS_MODE=proxy`. `TLS_MODE` in `.env` is
  overridden by the compose file.
- Bulk deletes and edits of expenses made before this release kept no earlier
  values in the audit trail.
- Check **Settings > General > Time Zone**. It was saved but never used, and now
  decides the day the server writes on money. A saved `America/New_York` may be
  only the old default.
- A new install asks for the setup code printed in the server log before it
  creates the administrator. Scripts that call `POST /api/setup` must send it as
  `setupCode`.
- `GET /api/settings/company` now needs a signed-in user.
- API: `POST /api/email/send` takes `invoiceId` and `kind` (`invoice` or
  `reminder`). It no longer sends a subject or body you supply.
- Failed sign-ins lock an account only for the address they came from. Locks in
  place before the upgrade are dropped.
- `JWT_REFRESH_SECRET` is now required. The server refuses to start without it.
  Generate one with `scripts/generate-secrets.sh`.
- `.env.example` set `NODE_ENV=development`. Set `production` on a live install.
- `/api/health/detailed` now needs an administrator.
- Scheduled backups are now on unless `BACKUP_ENABLED=false`. An `.env` copied
  from an earlier example sets it to `false`.
- Docker: run `chmod 700 certs && chmod 644 certs/server.*` once, or the
  container cannot read your key. To have the books in `./data` belong to you, add
  `DOCKER_UID` and `DOCKER_GID` (from `id -u` and `id -g`) to `.env`.
- Stripe: add `charge.refunded`, `charge.dispute.funds_withdrawn` and
  `charge.dispute.funds_reinstated` to your webhook endpoint, or refunds and
  disputes still go unrecorded. Past ones are not picked up; record them by hand.
- The API now refuses an invoice whose total is not its subtotal plus tax and
  shipping, or whose line items do not add up to the subtotal.
- Self-registration is now closed by default. If people should be able to
  create their own accounts, set `FEATURE_SIGNUP=on`. Existing accounts are not
  affected; check the Users screen for any you do not recognise.
- **Report figures from 3.x were wrong.** Profit and loss, invoice and client
  reports counted drafts, cancellations and rejected expenses, and the cash
  basis ignored payments. Run any report you have relied on again.
- Migration 020 marks fully paid invoices as paid. Read the boot log: it names
  invoices with more money recorded than they total, which may be double
  entries, and Stripe payment links to deactivate. No payment is removed.
- Revenue is now the invoice total less sales tax, so shipping charged to a
  customer counts. Reports and the dashboard agree.
- Only draft invoices can be deleted. Cancel an issued invoice instead.
- An invoice with money recorded against it can no longer have its figures
  changed, and a paid invoice cannot change status while its payments stand.

### Changed

- **`POST /api/email/send` takes `{ invoiceId, kind }`** in place of a recipient,
  subject and body. `kind` is `invoice` or `reminder`.
- A tab left open stays signed in while its refresh token lasts. The "session
  will expire" warning is gone.
- The public invoice page and its PDF use the chosen invoice template.
- Payments now set invoice status: paid once received in full, owed again when a
  payment is refunded, reduced or deleted.
- "Mark as Paid" books only the outstanding balance, once.
- The cash basis counts money received on the day it arrived, without its sales
  tax, and takes a refund out on the day it was refunded.
- A Stripe payment link charges the balance owed, and is retired when money
  received against the invoice changes.
- A recurring invoice caught up late is issued on the date of its period.
- The server takes "today" from the Time Zone setting, or its own zone when none
  is saved, for payments and refunds sent without a date, overdue invoices,
  recurring invoices and invoice numbers.
- Invoice and reminder emails are written by the server, go to the client's
  current address and use the total. Links in them use `CLIENT_URL`, so check it
  is the address your clients can reach.
- The invoice email no longer includes the invoice's notes. The linked page still
  shows them, so anything a client must read without opening it, such as how to
  pay, is no longer in the message.
- MySQL installs, and those with database administration off, no longer show
  the database download and restore that could not work there.
- **Settings > Notifications** now controls the popups. Before, it changed
  nothing.
- PDF counts as available only if Chromium starts. With `FEATURE_PDF=on`, a
  browser that cannot start stops the boot.
- A database restore takes files up to 1 GB (was 100 MB) and says why it refused
  one. Only the three newest copies of replaced databases are kept; **older ones
  are deleted at the next restore**.
- Editing an invoice keeps the tax and shipping it was issued with.
- A sent invoice is marked overdue the day after it is due.

### Added

- **Books closed through:** nothing may change a figure dated on or before it.
- **Refund** all or part of a payment.
- **Revoke shared links**, on the invoice preview, stops every link to that
  invoice already sent. Restoring a backup taken before the revocation brings
  those links back until they expire.
- **Not a sale:** record your own money, loans and transfers without counting
  them as income.
- Admins are warned on the dashboard when backups are off, failing or stale.
- Tax year summary report: income and expenses by Schedule C line, the expenses
  and receipts behind each line, and every transaction as CSV.
- Issue date on the invoice editor and the public invoice and its PDF.
- Refund date on a refunded payment.
- Expense categories map to 2026 Schedule C lines, shown on the expense form.
  "Meals & Entertainment" is split, and nine categories are new.
- Expense receipts: several JPEG, PNG or PDF files per expense, kept in the
  database, included in backups and locked once the expense is approved.
- Changes to invoices, payments, expenses and clients are recorded in the audit
  trail, which keeps them past the retention period.

### Security

- A password change now ends sessions already open, and signing out ends them
  on the server, on every device.
- Changing your own email address or password asks for the current password.
- Nobody can register on an install before setup has created its administrator.
- The public invoice sends only what the document shows, and a deleted invoice
  no longer opens.
- A public PDF link is checked before a browser is started.
- Link tokens and SQL parameters are no longer written to the log.
- Sent email is audited and rate limited, and a look-alike accented address is
  not taken for a known one.
- `npm run user:unlock -- <email>` clears a lockout from the server.
- Creating the first administrator needs the setup code from the server log.
- Guessing a password locks that account only for the address guessing.
- A reset link stops working once the password or email address changes.
- Company details need a signed-in user, and error responses carry detail only
  when `NODE_ENV` is `development`.
- Only an admin can change company details, the logo, appearance and the PDF
  format, or restart the PDF renderer.
- A blank `JWT_REFRESH_SECRET` let anyone mint an administrator session. Set it
  on any 3.x install now.
- A failed-login lockout no longer signs out sessions that are already open, and
  an expired lockout starts the count again.
- Database upload refuses a file that is not a SlimBooks database with an
  administrator, and keeps the current books if the upload cannot be opened.

### Fixed

- A payment can no longer exceed what an invoice owes, or be recorded on a
  cancelled one. Marking a cancelled invoice sent no longer revives it.
- "Mark as Paid" and refunds are dated by your own day, not the UTC day.
- Expense and client imports list every row they skip. A credit or deposit in a
  file of expenses is no longer imported as a cost, and you can say which sign
  means money spent.
- Accrual reports deduct a refund in the year it was paid back, unless it only
  handed back an overpayment or the money arrived again.
- A draft dated in a closed year is refused before it is emailed.
- The payments screen says why the server refused a change.
- A busy or restarting server no longer signs you out, and failed sign-ins no
  longer block a signed-in browser from renewing its session.
- Bulk deletes and bulk edits of expenses now keep each row as it was in the
  audit trail, and a bulk edit is recorded as an update.
- `db:export`, `db:import` and `user:unlock` read `.env`, as the server does.
- Sales tax paid to the state can be recorded without being deducted or reducing
  profit.
- The payments guide no longer suggests leaving a held cheque as pending.
- The date format, currency and invoice template settings take effect, without a
  reload.
- A refused sign-in says why, and "Resend verification" works.
- Saved reports can be opened. They show the figures as saved.
- The public invoice page no longer shows an empty logo box or a stray comma.
- On MariaDB, attaching a receipt larger than about 8 MB failed at the default
  `max_allowed_packet` of 16 MB.
- `docker compose up` now works on Linux: folders and certificate are readable
  by the container, the scripts are executable, and PDFs render.
- Scheduled backups include uploaded logos.
- A database download or export is one moment of the books, even while they are
  being changed.
- An invoice number already in use is skipped. Before, it stopped all recurring
  billing. A template that fails to bill is now named in the log.
- Invoice amounts are stored to the cent. A total that was not sent includes tax
  and shipping.
- Payment CSV import no longer books "unpaid", "incomplete" or negative amounts
  as money received, reports every row it leaves out, and keeps refund dates.
- Stripe refunds and disputes are recorded.
- A cancelled invoice can no longer be given a payment link.
- A payment with an unknown status or method is refused.
- A settings screen that fails to load says so and will not save, instead of
  showing defaults that replaced the stored values.
- A refused save is reported as a failure, not as "saved".
- A second click no longer saves a second client, expense, payment, invoice,
  template, user or report.
- Sending an invoice that fails after saving it opens the saved invoice, so a
  retry does not create another.
- A screen or report that fails to load says so, instead of showing zeroes, an
  empty list or the figures for another date range.
- Changing a client's first or last name changes the displayed name.
- The Clients screen no longer shows invented "Active This Month" and "Response
  Rate" figures, and "New This Month" is counted from the records.
- PDF was reported as unavailable on every install.
- A public invoice PDF link worked only once.
- The Docker image did not build, and had no usable browser for PDF.
- `db:export` and `db:import` could not run from the release tarball or the
  Docker image, so scheduled backups could not be restored there.
- A JSON import that failed partway left a partial database.
- A half-written scheduled backup counted as that day's backup.
- Report, dashboard and list totals counted drafts, cancellations, rejected
  expenses and payments that never arrived.
- Impossible dates such as 30 February were accepted.
- Renaming or moving a client rewrote the invoices already issued to them.
- The public invoice page and its PDF counted tax and shipping twice on an
  invoice without line items.
- Nothing marked an invoice overdue.
- The expense list could not filter by most categories.
- A CSV export broke a row apart when a value contained a line break.
- Attaching a receipt saved a made-up file name and discarded the file.
- A Stripe payment could not be edited, so could not be marked refunded.
- The invoice editor reported success when the server had refused the change.

## [3.2.0] — 2026-12-22

### Upgrading

- Migration 018 runs on the next boot: it decodes text that had been stored
  HTML-escaped, lowercases stored email addresses and repairs the user id
  counter. It also decodes an entity someone typed on purpose, such as `&amp;`.
- `JWT_REFRESH_SECRET` is now used. Existing sessions keep working but cannot be
  refreshed until the next sign-in.
- If your `.env` sets `RATE_LIMIT_MAX_REQUESTS=100`, raise it. Normal use
  reaches that within a few pages.

### Security

- `POST /api/pdf/page` could write a file anywhere the server could, through the
  `path` option. Only layout options are accepted now.
- Settings responses no longer return the SMTP password or other stored secrets.
  A blank secret field keeps the saved value.
- Refresh tokens are separate from access tokens, and are refused after a
  password change, lockout or removal of the user. Lockout applies to signed-in
  sessions too.
- A feature toggled `off` no longer mounts its routes.
- The PDF renderer only visits this installation's own host unless
  `PDF_ALLOWED_HOSTS` says otherwise.
- Checking an email address no longer takes quadratic time.

### Changed

- Public invoice links are valid for 30 days instead of one.
- The default `RATE_LIMIT_MAX_REQUESTS` is 1000, and only API requests count.
- A client with active recurring templates cannot be deleted.
- Email addresses are only trimmed and lowercased; dots in Gmail addresses are
  kept.
- Report "Export PDF" buttons use the browser's print dialog.
- Removed `cookie-parser`: nothing read a cookie.
- The CI workflow now runs with a read-only token.

### Fixed

- Sign-in and account: forgot-password and verification emails are now sent;
  session refresh works; changing your profile email asks you to verify it when
  verification is required; a partial project settings save no longer resets the
  other sections.
- Invoices: emailed links open; "Save" then "Send" no longer creates two
  invoices; a failed send no longer marks an invoice sent; emailing a paid
  invoice no longer reopens it; dates use your local day; the saved PDF format
  and company details are used; links work when `CLIENT_URL` ends in a slash.
- Recurring invoices: numbering no longer collides with manual invoices; 15, 60
  and 90 day terms and month-end schedules are correct; deleted clients are not
  billed.
- Stripe: stale payment links are retired, a webhook cannot book a payment
  twice, and payments carry the client's name.
- Amounts, tax and shipping rates and your currency setting are shown correctly
  across invoices, emails, reports and the public invoice page.
- Expenses and payments: bulk actions work, lists are no longer cut off at 50 or
  100 rows, a description is optional and optional fields can be cleared.
- Clients: search and CSV export no longer fail, and a deleted client's email
  can be used again.
- MySQL: simultaneous requests no longer fail with a deadlock, such as when
  creating the first invoice, client, expense or payment, or saving settings.
- Untouched invoice forms no longer warn about unsaved changes.
- `scripts/deploy.sh` and the Raspberry Pi setup script work.

## [3.1.3] — 2026-12-22

Nothing here needs an operator to do anything: no environment variable changed,
no migration was added, and no manual upgrade step applies.

### Changed

- All dependencies moved to their latest releases, apart from TypeScript, which
  stays on 6.0.x until typescript-eslint supports 7. That includes helmet 9,
  nodemailer 11 and puppeteer 26. `npm audit` is clean.
- **Email addresses are checked more strictly.** nodemailer 11 refuses malformed
  addresses that it used to repair, so sending to a client whose address has
  stray text around it now reports an error. Correct the address on the client.
- Removed the `minimatch` override: ESLint now requires a patched release itself.

### Fixed

- A sender name containing quotes lost them, and one ending in a backslash would
  have stopped email from sending under nodemailer 11.

## [3.1.2] — 2026-11-09

Nothing here needs an operator to do anything: no environment variable changed,
no migration was added, and no manual upgrade step applies.

### Changed

- **Install fix.** Dependabot had bumped TypeScript to 7, which typescript-eslint
  cannot use (it needs the JavaScript API TS 7 does not ship), so `npm ci` failed
  in every CI job. TypeScript is back on 6.0.x and Dependabot now skips the
  TypeScript major until typescript-eslint supports it.
- All dependencies moved to their latest compatible releases. `minimatch` is
  overridden to 11 to clear the open advisory inside ESLint; `npm audit` is clean.
- Removed `tailwindcss-animate` (abandoned, Tailwind 3 plugin, none of its
  classes were used).

## [3.1.1] — 2026-11-02

Nothing here needs an operator to do anything: no environment variable changed,
no migration was added, and no manual upgrade step applies.

### Changed

- **TypeScript 6, Vite 8, Tailwind 4.** The Tailwind bump had landed without the
  migration and the client build was failing; it now builds through
  `@tailwindcss/vite` with the existing `tailwind.config.ts` linked via
  `@config`. `postcss` and `autoprefixer` are gone. `shadow-sm`/`shadow` and
  `outline-none` were renamed to keep their Tailwind 3 appearance, and buttons
  keep their pointer cursor. `@types/node` is held at 24 to match the runtime,
  `@eslint/js` moved to 10 to match ESLint, and `@types/nodemailer` was removed
  because nodemailer ships its own types.
- Rethrown errors now carry `{ cause }`, and effects flagged by the
  react-hooks 7 rules were rewritten rather than the rules disabled.

## [3.1.0] — 2026-09-21

Nothing here needs an operator to do anything: no environment variable changed,
no migration was added, and no manual upgrade step applies.

### Changed

- **React upgraded to 19.** Every React-coupled dependency already declared
  support for it, so nothing else had to move. `@types/express` also moved from
  4 to 5, matching the Express 5.2.1 runtime the server has actually been
  running since 3.0.0 — the v4 types were the thing that was wrong.
- **Every dialog in the application is now a real one.** All thirteen modals
  were rebuilt on the browser's native `<dialog>` element, which means each one
  now traps focus, closes on Escape, renders in the top layer above the rest of
  the page, makes the content behind it inert, and returns focus to whatever
  opened it. Eleven of the thirteen previously had none of that — they were
  plain overlays a keyboard user could tab straight out of, with no way to
  dismiss them from the keyboard at all. The connection-lost dialog is the one
  deliberate exception to Escape: it stays put, because a dropped connection is
  not a state a user can dismiss their way out of.
- **Route parameters are read through a single narrowing helper.** Express 5
  supports wildcard segments, so a parameter can legitimately be an array; the
  code now handles that in one place rather than assuming a string at fifty
  call sites.

### Fixed

- **A clean checkout could not install.** `react-dom` and `@types/react-dom`
  had been raised to 19 while `react` stayed at 18, which is an unsatisfiable
  peer dependency — `npm ci` failed outright, breaking CI, the release workflow
  and both Docker builds. Completing the upgrade repairs it.
- The recurring-template editor's tests clicked Save before the editor was
  ready to save, so a lost click looked like a passing suite under load.

### Removed

- **Five frontend dependencies**, about 1.1 MB: the four `@radix-ui` packages
  and `class-variance-authority`. Their only remaining job was two dialogs and
  a handful of wrappers, all of which the native `<dialog>` work replaced.
  `@radix-ui/react-slot` existed solely for an `asChild` prop nothing used.
- `forwardRef` throughout. React 19 passes `ref` as an ordinary prop, so the
  wrapper is redundant; removing it clears deprecated API ahead of React 20.

## [3.0.0] — 2026-09-16

### Breaking

- **The three signing secrets must be set, or the process refuses to start.**
  `JWT_SECRET`, `JWT_REFRESH_SECRET` and `SESSION_SECRET` may no longer be blank
  or left at the placeholder values published in this repository, and the check
  now runs in **every** environment rather than only under
  `NODE_ENV=production`. An install that has been running on a blank
  `JWT_SECRET` will not start after this upgrade until one is generated:
  `./scripts/generate-secrets.sh`.

  This is the only reason the release is a major; everything else in it is a fix
  or an addition. Rotating `JWT_SECRET` invalidates existing sessions, so
  everyone signs in once more — which is the point, since a session signed with
  a published secret could have been minted by anyone. See
  [upgrading](documentation/operations/upgrading.md#to-300).

### Security

These were found by an audit of the whole codebase and each was verified against
a running server before and after the fix. **An install exposed to an untrusted
network should upgrade.**

- **Anyone could mint an administrator session.** `POST /api/auth/refresh-token`
  is unauthenticated by design — an expired token is the credential — but it
  called `jwt.decode()`, which parses a payload without verifying the signature.
  A token assembled by hand claiming `userId: 1` was answered with a genuinely
  signed administrator token. It now verifies the signature.
- **Any signed-in account could download or replace the entire database.**
  `/api/db/export` and `/api/db/import` required only a session, not admin.
  Export returns every password hash and stored credential; import replaces the
  database, so a low-privilege user could upload one in which they were the
  administrator. Both now require admin.
- **Any signed-in account could read stored credentials in plaintext.**
  `GET /api/settings` and `GET /api/settings/:key` returned the raw value, so
  the Stripe secret key, webhook secret and SMTP password were readable by any
  user, bypassing the redaction the project-settings endpoint does deliberately.
  Credentials now read back as null. Writing them still requires admin, as before.
- **Anyone could clear any account's lockout.** Four user endpoints
  (`update-login-attempts`, `update-last-login` and their by-id forms) carried
  no authentication, which made the brute-force protection decorative and let
  login history be forged. They had no caller and are removed.
- **Anyone could read the administrator's password hash.**
  `GET /api/users/email/admin@slimbooks.app` was answered without a token and
  returned the full row — `password_hash`, `two_factor_secret` and
  `backup_codes` included. The route is now admin-only. **If your administrator
  account uses that address and the server was reachable by anyone else, rotate
  that password.**
- **The published default signing secret could not be caught.** `validateConfig`
  collected the offending variable and then filtered its own list by "is the
  variable absent", so a secret explicitly set to the placeholder published in
  this repository passed the check that existed to catch it. It also only ran
  under `NODE_ENV=production`, while `.env.example` ships `development`. It now
  compares the resolved value and refuses to start in every environment.
- **Any signed-in account could read the host's cloud credentials.**
  `POST /api/pdf/page` pointed a real headless browser at a URL from the request
  body and returned what it rendered. The browser runs inside the network
  perimeter, so `http://169.254.169.254/…` came back as a PDF of the instance's
  own metadata, IAM credentials included, and any internal address the host
  could reach was reachable the same way. The endpoint now accepts only URLs on
  this installation's own origin, which is all the application ever sends.
- **Any signed-in account could send mail to anyone, as you.**
  `POST /api/email/send` took the recipient, subject and HTML body from the
  request, making it an open relay carrying your domain, SMTP credentials and
  sending reputation — reachable by anyone who could register, with
  `FEATURE_SIGNUP` on. It now delivers only to an address the installation
  already holds: a client that is not soft-deleted, or a user.
- **An unauthenticated file upload.** `POST /api/upload` accepted a file from
  anyone at all and wrote it into the data directory. It had no callers — logo
  uploads go through `/api/settings` and database import stages its own upload —
  so it is removed rather than guarded.
- Account lockout is now actually enforced. `getUserById` did not select
  `account_locked_until`, so every lockout check in the codebase read
  `undefined` and did nothing.
- The login rate limiter now covers registration, password reset, email
  verification and token refresh, not only `/login`.

### Added

- **An audit trail.** Logins (including failures), password changes, user and
  role changes, settings writes, database export/import and setup completion are
  recorded to a new `audit_log` table and readable by an administrator at
  `GET /api/audit`. Records carry the actor, outcome, target, source IP and a
  per-action payload. Settings changes record the key that changed, never the
  value. Retention is governed by the new `AUDIT_RETENTION_DAYS` (default 365).
  See ADR-0020.
- **Scheduled backups that actually run.** `BACKUP_ENABLED`, `BACKUP_SCHEDULE`,
  `BACKUP_RETENTION` and `BACKUP_DIR` were documented and wired to nothing — the
  functions reading them had no callers. The scheduler now writes a
  dialect-neutral JSON dump, which is why this works under `DB_DRIVER=mysql`
  too, restorable with `npm run db:import`. Files are written `0600`; pruning
  runs only after a successful write. See ADR-0021.
- Registration can be switched off. `FEATURE_SIGNUP` already existed with full
  tri-state resolution and had no consumer, so an operator who set
  `FEATURE_SIGNUP=off` still had an open registration form.

### Fixed

- **A failed backup reported success and then killed the process.**
  `SQLiteDatabase.backup()` was declared `void` and never awaited the promise
  better-sqlite3 returns, so it logged `✓ Database backed up` before the copy
  happened and its `try/catch` could not see the rejection. `IDatabase.backup`
  now returns a promise.
- **A database blip inside the scheduler took the whole server down.** Lease
  acquisition and release sat outside the job's `try`, and nothing awaited the
  promise `setInterval` discarded, so a transient database error there became an
  unhandled rejection — which Node turns into process exit. The lease calls are
  now inside the guard and the tick has a catch of its own.
- **`/api/health` reported 200 with the database down**, saying
  `"database": "disconnected"` in a body that container healthchecks, deploy
  scripts and load balancers do not read. It and `/api/health/detailed` now
  answer 503, so an instance that cannot serve a request stops being sent any.
  `/api/health/live` still answers 200 while the process is alive.
- **Graceful shutdown was being pre-empted.** `PdfService` registered its own
  SIGINT/SIGTERM handlers that closed the browser and then called
  `process.exit(0)`. Closing a browser finishes long before draining HTTP
  connections, so that handler won the race and the real shutdown never reached
  its WAL checkpoint — in-flight requests were dropped and every restart left
  SQLite recovering. The browser is now closed by the one shutdown path.
- Shutdown steps are guarded individually. Under a single `try`, a scheduler
  that failed to stop skipped the WAL checkpoint that came after it.
- **Recurring invoices charged tax and shipping twice.** The template editor
  saves a template's `amount` as the gross total — tax and shipping already
  included, since that table has no separate total column — while the processor
  that generates invoices from it computed
  `amount + tax_amount + shipping_amount` again. A template built as 1,100
  generated an invoice for 1,200, unattended, every cycle, from 2.2.0 onward.
  The generated invoice now bills the template's total exactly, and its `amount`
  is the subtotal, matching what `invoices.amount` means everywhere else.

  **Invoices already generated are not altered.** If you bill by recurring
  template, check invoices raised since 2.2.0 against what their template says:
  `total_amount` should equal the template's `amount`, and anything larger was
  overstated by its tax plus shipping.
- **Editing a client silently discarded `tax_id` and `notes`.** Both are real
  columns, `createClient` writes them, and the update validation checks their
  length — but the UPDATE whitelist left them out, so the API accepted the
  change, answered success and altered nothing.
- `toggleClientStatus` returned success without touching the database,
  explaining itself with "since we removed is_active column" — a column that is
  in the schema, carries its own index, is seeded, is validated on create and
  update, and is in the frontend's type. It now writes `is_active`. No route
  mounts this controller and no screen calls it, so nothing was visibly broken;
  what is fixed is that the method no longer reports work it did not do.
- The server's `Client` type now matches the table: `tax_id`, `notes` and
  `is_active` were missing, and `email` was required where the column is
  nullable. Both type declarations must agree (ADR-0014); nothing generates one
  from the other, so a half-updated one compiles and fails at runtime.

### Changed

- The invoice total calculation lives in one place again. `calculateInvoiceTotal`
  existed and was tested but had no caller, while the create, recurring-create
  and edit pages carried four copies of the same arithmetic — two of which had
  already drifted apart in how they spelled the tax step. Behaviour is unchanged.
- ESLint no longer walks `.claude`, which holds git worktrees — a second
  checkout of this repository. It was linting that copy as part of this one and
  reporting over a thousand problems from files nobody was editing, which buried
  the real count. `npm run lint` is now accurate without a manual ignore flag.
- **The release workflow runs the two-engine database job.** It gated on
  `npm test` alone, and the MySQL suites skip themselves when no server is
  configured — so a release could be published on a green run that never touched
  MySQL or MariaDB. Publishing now waits on both engines, with the same
  skip-detection CI uses.
- The release artifact carries a **build provenance attestation**, verifiable
  with `gh attestation verify slimbooks-X.Y.Z.tar.gz --repo <owner>/SlimBooks`.
- **Dependabot** watches npm dependencies and the workflows' own actions,
  weekly and grouped. CI gained a job that fails on a high or critical advisory
  in production dependencies, and reports the rest, on every push and weekly on
  a schedule — because an advisory is published against code that has not
  changed, and 21 of them accumulated unnoticed before this release.

## [2.5.0] — 2026-09-09

### Added

- **Register and Reset Password now show a live checklist of the
  admin-configured password requirements as you type**, instead of leaving
  you to guess and find out only after submitting.
- **The password policy is now exposed to unauthenticated visitors via the
  public project-settings endpoint**, so pre-login forms can check a
  password against the real, admin-configured requirements instead of a
  hardcoded guess.

### Changed

- **Stripe now charges in the same currency Settings → General displays**,
  instead of always USD. An install whose display currency was already set
  to something other than USD will begin charging Stripe in that currency —
  see ADR-0019. The separate Settings → Stripe currency field is removed;
  there is one currency setting now, not two that could disagree.

### Fixed

- **A setup install stranded by a deleted administrator now repairs
  itself.** If the `users` table was ever emptied while the database's
  record of setup completion survived, `/setup` would refuse to run again
  with no way through the UI. The next setup attempt now recognises this and
  proceeds.

### Removed

- **The Google Sign-In settings tab, login button, and `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI`.** No Google sign-in feature
  has ever existed behind this configuration — filling it in produced a
  working-looking toggle and a button that errored when clicked. Removing
  the environment variables from `.env.example` does not reject them at
  boot; an existing `.env` that still sets them keeps working, since
  anything set but not listed is already ignored.

## [2.4.0] — 2026-09-07

### Added

- **Two company settings: fiscal year start month and accounting basis**
  (cash or accrual), in Settings → Company & Tax. The fiscal year drives
  every "This Quarter" and "This Year" (and their "Last" counterparts) across
  Expenses, Payments, Invoices, all four reports and the dashboard, including
  which months a report's quarterly columns cover. Accounting basis is a fact
  about the business, not a per-report choice, so the profit & loss report
  now reads it from settings instead of resetting to accrual on every visit;
  a single run can still be switched on the report itself. Note what "cash"
  currently means: *invoices issued within the period that are right now
  marked paid*. The period bounds the issue date, never the payment, so an
  invoice issued 20 January and paid 3 March is absent from a January cash
  report run in February and present in the same report run in April.
  Recognising revenue on the date the payment arrived — bucketing by
  `paid_date` — is a separate change.
- **An import result panel**, shown after a bulk import of expenses,
  payments or clients. It reports how many rows landed and how many failed,
  the per-row reason for each failure the API returned, the date span of the
  rows that landed, and a button that widens the list's date filter to show
  them.
- **A setup wizard on first boot.** An empty install no longer seeds an
  administrator from `ADMIN_PASSWORD` (which defaulted to the literal
  password `"password"` when that variable was left unset) — it shows a
  guided flow instead: create the administrator account, enter company
  information, then optionally connect Email, Stripe and Google Sign-In.
  Each optional step can be skipped and configured later from Settings.
- **A configurable password policy** (minimum length, and whether an
  uppercase letter, lowercase letter, number or special character is
  required), in Settings → Security. Applies to every new or changed
  password, including the one the setup wizard creates.
- **`GOOGLE_REDIRECT_URI` and `DEFAULT_CURRENCY`** can now also be stored in
  Settings → Google and Settings → Stripe respectively, and are resolved
  through the same settings-precedence system as every other field on those
  tabs. Neither value is read by anything at runtime yet — Stripe still
  takes its currency from the invoice being charged, and the Google Sign-In
  flow does not yet consume the stored redirect URI — so today this only
  changes where the value can be stored and read back, not behavior.

### Changed

- **Expenses, Payments and Invoices open on the fiscal year to date**
  instead of the current month, and each screen remembers the period you
  last chose.
- **The dashboard follows the configured fiscal year** instead of always
  starting "This Year" and "Last Year" on 1 January, and its period
  selector now offers the same eleven presets as the reports and lists.
- **Tax Rates moved from its own settings tab into Company & Tax.**

### Removed

- **Forty shadcn/ui components that nothing imported**, along with three barrel
  files (`src/utils/index.ts` and the `business` and `validation` equivalents)
  that no module imported either — `src/utils/index.ts` opened by instructing
  readers to import through it, which nothing in the codebase did.
- **Thirty-six packages that existed only to serve them**: twenty-three
  `@radix-ui/*`, `react-hook-form` with `@hookform/resolvers`,
  `react-day-picker`, `react-resizable-panels`, and `@radix-ui/react-toast`
  (the app uses `sonner`). Also `crypto-js` and `@react-oauth/google`, neither
  of which any module imports, `jsdom` (the suite runs on `happy-dom`),
  `@tailwindcss/typography` (not in the Tailwind plugin list), `nodemon` and
  `ts-node` (dev runs on `tsx watch`), and three `@types/*` packages whose
  runtimes now ship their own declarations. The vestigial `ts-node` block in
  `server/tsconfig.json` went with them.

  The built bundle is byte-identical, so none of this ever reached a browser —
  it was install size, audit surface and search noise. `npx shadcn@latest add
  <name>` brings any component back.

### Fixed

- **`scripts/generate-certificates.sh` failed on a fresh clone**, which broke
  the documented Docker quick start at its second step. It wrote the key pair
  into `../certs/`, a directory `.gitignore` keeps empty and a clone therefore
  does not have, and it read `cert.conf` from the working directory, so it only
  worked when invoked from inside `scripts/`. It now locates itself, creates
  `certs/`, and stops on error. The docs drop the `cd scripts && … && cd ..`
  dance for a plain `./scripts/generate-certificates.sh`. This is the same
  fresh-clone assumption 2.3.0 removed from the `Dockerfile`; the script kept
  it.
- **The API reference described `GET /api/users/email/:email` as admin-only.**
  It is not: a request for `admin@slimbooks.app` is answered without a token,
  and the handler returns what `SELECT *` produced — `password_hash` included.
  Documented as it behaves.
- **"This Year" ended on 31 December in the profit & loss report but today
  in the expense report**, so the two could never be reconciled for the year
  in progress. Every report, list and the dashboard now end a current period
  today, never in the future.
- **Report and list date ranges shifted a day for anyone east of UTC.**
  Ranges were built with `toISOString()`, which converts to UTC before
  taking the date, so a local midnight became the previous day — a Berlin
  user's "This Year" started 31 December. Ranges are now built from local
  date parts by `toCalendarDay` in `src/utils/data/period.util.ts`.
- **Invoices and expenses were dated by when their row was entered
  (`created_at`) rather than when they were issued or incurred.** A
  historical import landed entirely on the day it was imported, not the
  dates on its rows. This was wrong in three places that disagreed with each
  other on the same data: the invoice list, every report in
  `server/services/ReportService.ts` — profit & loss, invoice and client —
  and the dashboard, which also disagreed with the Expenses screen, since
  Expenses already filtered on `date`. Invoices now file by `issue_date` and
  expenses by `date` everywhere.
- **A fiscal year starting in any month but January, April, July or October
  produced a malformed report column.** A quarter's end month was computed
  by adding to its start month without wrapping past December, so a fiscal
  year starting in November produced a column dated `2026-13-01`.
- **An import where every row failed showed only "Failed to import
  expenses"**, with no counts and no indication of which rows were wrong or
  why. The bulk-import endpoints answered `422` in that case, and the
  client's fetch helper throws on any non-2xx response after consuming the
  body to build its error message — so the explanation the panel exists to
  show never arrived. They now answer `200` with `success: false`, and the
  import result panel shows the counts and every per-row error.

### Migration

**A report run after this upgrade can return different totals than the same
report run before it.** That is the point of the fixes above, but it will
look like a discrepancy to whoever meets it first. **Saved reports are not
affected** — a saved report keeps the range and figures it was generated
with and is never recomputed, so an old saved report will not agree with a
freshly run report of the same name over the same period. Both are correct.

## [2.3.0] — 2026-08-23

An install can no longer be left without an administrator, and the Docker
deployment builds and boots from a clean clone.

### Added

- **A Users screen**, administrator-only, for managing accounts: create, edit,
  reset another user's password, unlock a locked account, and delete. Roles
  offered are `admin` and `user`; `viewer` exists in the type union but no
  code treats it differently from `user`, so it is not offered.
- `POST /api/users/:id/password` — an administrator sets another user's
  password. Plaintext in, validated against the configured length bounds,
  hashed server-side.
- `POST /api/users/:id/unlock` — an administrator clears an account lockout.
- **The install can no longer be left without an administrator.** Deleting or
  demoting the last one is refused by the `DELETE`/`UPDATE` statement itself,
  so the check and the write are one statement and a concurrent pair cannot
  both pass it — see
  [ADR-0017](documentation/adr/0017-last-admin-invariant.md).

### Fixed

- **The Docker image could not be built from a fresh clone.**
  `COPY certs ./certs` referenced a directory holding no tracked files, so it
  did not exist after `git clone`; the build only ever succeeded on a machine
  where the directory happened to be on disk. Compose already bind-mounts
  `./certs`, and a TLS key does not belong in a shared, pushed, cached layer.
- **The compose health check could never execute.** It called `curl`, which is
  not in `node:24-alpine` and is not installed by the Dockerfile, so the
  container reported unhealthy indefinitely. It now runs the same `node` probe
  as the image's own `HEALTHCHECK`, honouring `TLS_MODE` and `PORT`.
- **The container crash-looped on a read-only filesystem.**
  `databaseController` created a multer instance at module load with a relative
  `dest: 'temp/'` — path arithmetic outside the runtime, executed before any
  request and even under MySQL, where both handlers there decline to run. The
  staging directory is now derived from `DATA_DIR` and created on first use.

### Changed

- **`password_hash` is no longer accepted by `PUT /api/users/:id`.** It was in
  that endpoint's allowed-field list, so a caller could write a hash straight
  into the column, bypassing both the password-strength check and the bcrypt
  cost that setting a password anywhere else applies. Sending it now fails
  with **400** rather than being ignored, so a caller still relying on it finds
  out instead of silently having no effect. Use
  `POST /api/users/:id/password` instead; every other user field still goes
  through `PUT /api/users/:id`.
- **The compose file no longer names a database.** Backend, credentials and
  storage driver come from `.env`; `DOCKER_DB_HOST` and `DOCKER_DB_PORT` give
  the container its own route to the server, so the same `.env` serves
  `npm run dev` and `docker compose up` and any database container works
  without editing a committed file.
- `HOST=0.0.0.0` is set for the container. Bound to `localhost` inside a
  container, the process is unreachable through the port mapping and the
  failure looks like it never started.
- `EXPOSE` is `3002`, the port the process actually binds, rather than `8080`.
- The dev-only `vite.config.ts` is no longer copied into a production image
  whose dependencies are installed with `npm ci --omit=dev`.
- `/app/logs` is gone from the image and from compose. Nothing under
  `server/runtime/` resolves a log directory; container logs go to the Docker
  logging driver.
- The obsolete Compose `version:` key is removed.

### Documentation

Reorganised into `documentation/`, split by audience — user guide, operations,
development, decision records and specifications — with seventeen ADRs, an API
reference, a configuration reference, an architecture overview, a release
procedure, this changelog and a security policy, none of which existed before.

## [2.2.0] — 2026-08-12

Timestamps become a type the database enforces rather than a convention the
code follows.

### Changed

- **Instants are stored as epoch milliseconds**, an integer, rather than text.
  Columns were `TEXT` and held two formats at once — `2026-08-12T13:54:13.241Z`
  and `2026-08-12 13:54:13` — and because text compares lexicographically and a
  space sorts below `T`, a window query spanning both returned the wrong rows.
- **SQLite tables are now `STRICT`**, so an `INTEGER` column rejects a
  timestamp string at the engine instead of storing it silently.
- **The API sends timestamp fields as JSON numbers.** The bundled UI is
  updated; any other consumer of the API needs the same change.
- **The transfer dump format is version 2.** A dump taken with 2.1.x will not
  import.

### Fixed

- **Reports returned nothing.** Calendar-day range edges were bound against
  epoch-millisecond columns at four sites in the report service — which matches
  no rows on SQLite and every row on MySQL. Ranges are now converted with
  `utcDayStart()` / `utcDayEnd()`.
- **Legacy timestamps aborted the migration on MySQL 8.4.**
  `2026-08-12T13:54:13Z` is not a datetime literal to MySQL, and under strict
  `sql_mode` it errors. The `T` and `Z` are stripped before conversion.
- **Migration 003 aborted the boot of every fresh install** once `created_at`
  became an integer, because it still seeded the default template with
  `datetime('now')`.

### Migration

Existing rows are converted on the first boot after upgrading. The conversion
is idempotent and resumes correctly if interrupted. Back up first.

## [2.1.1] — 2026-08-12

### Fixed

- Timestamps normalised to one UTC format, rendered on the viewer's clock.
- Twelve SQLite-only statements the portability sweep had missed.

## [2.1.0] — 2026-08-12

MySQL and MariaDB become a supported backend, which is what makes hosts with
ephemeral filesystems viable.

### Added

- **MySQL / MariaDB support** via `DB_DRIVER=mysql`. Existing installs need
  change nothing. Requires MySQL 8.0.13+ or MariaDB 10.2+ and InnoDB, both
  checked at boot.
- **`SqlDialect`**, exposed through `IDatabase`, so dialect differences live in
  one place rather than at every call site.
- **Database-backed uploads** via `STORAGE_DRIVER=database`, so logos survive a
  redeploy on a host whose filesystem does not.
- **Dialect-neutral export and import** — `npm run db:export` and
  `npm run db:import`.
- **CI runs the suite against MySQL and MariaDB** on every push, with an
  explicit check that the suite ran rather than skipped.

### Changed

- The data layer is asynchronous throughout — interface, schema builders,
  migrations, seeding, services, controllers and the scheduler.
- Reserved-word columns are quoted so the same SQL parses on both backends.
- The drift between the schema file and the migrations was closed, and a test
  now keeps it closed.

## [2.0.0] — 2026-08-08

One artifact that runs unchanged on Docker, bare Linux, Windows IIS and a Node
PaaS.

### Added

- **A runtime composition root.** Every host-dependent fact is resolved once at
  boot and frozen; `server/runtime/env.ts` is the only module that reads
  `process.env`.
- **Tri-state feature toggles** (`auto | on | off`) for PDF, email, Stripe,
  OAuth, the scheduler, uploads, database admin, signup and debug. `on` refuses
  to boot when the dependency is missing, turning a silent degradation into a
  startup failure.
- **`TLS_MODE`** (`off | self | proxy`), read by the server itself.
- **`/api/config`**, so the SPA can ask what its host actually supports.
- **In-process recurring invoice generation**, once per period, guarded by a
  database lease.
- **A boot guard for stranded data** — the process refuses to start when a
  database or uploads directory exists at a legacy location and not at the
  configured one, naming both paths.

### Changed

- **One build tree** (`dist/client` + `dist/server`) and **one process**.
  `server/dist/` is gone and `vite preview` is no longer part of the design.
- **One environment file.** `.env.production` is gone.
- Uploads are addressed by logical key through a storage provider.
- Chromium is loaded lazily, so a host without it still boots.

### Removed

**These are rejected at boot, not ignored** — an environment still carrying one
fails to start with a message naming its replacement:

| Removed | Replacement |
|---|---|
| `ENABLE_HTTPS` | `TLS_MODE` |
| `SSL_KEY_PATH` | `TLS_KEY_PATH` |
| `SSL_CERT_PATH` | `TLS_CERT_PATH` |
| `ENABLE_DEBUG_ENDPOINTS` | `FEATURE_DEBUG` |

`CLIENT_URL` became required.

### Fixed

- **`__dirname` arithmetic**, in five places, which meant one thing under `tsx`
  and another compiled. It had produced a phantom database directory, a server
  serving its own JavaScript, and 404ing logos.
- The Docker image no longer bakes in an environment file. It previously copied
  a template of placeholder values, so **every container ran with the published
  default signing secret** unless something overrode it, and nothing did.
  Rotate your secrets when upgrading from a 1.x Docker deployment.
- Migration 006 and the sample seed no longer fail the boot.

## [1.1.0] — 2026-07-31

Earlier history is in the git log.

---

[4.1.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v4.1.0
[4.0.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v4.0.0
[3.2.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.2.0
[3.1.3]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.1.3
[3.1.2]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.1.2
[3.1.1]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.1.1
[3.1.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.1.0
[3.0.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v3.0.0
[2.5.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.5.0
[2.4.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.4.0
[2.3.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.3.0
[2.2.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.2.0
[2.1.1]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.1.1
[2.1.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.1.0
[2.0.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v2.0.0
[1.1.0]: https://github.com/rbenzing/SlimBooks/releases/tag/v1.1.0
