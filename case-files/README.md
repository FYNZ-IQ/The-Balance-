# The Balance Case Files

A small, self-hosted web app that holds The Balance Organization's sensitive case material:
case stories, legal notes, clinical notes, safety plans, visit reports and documents. It runs on
the organization's own server in Ethiopia. Staff open it from a **Case Files** menu item inside
GoHighLevel (GHL), but it has its own sign-in, so a GHL account alone never unlocks a case file.

GHL keeps only what is needed to run the work: names, safe contact details, case codes, case
type, risk level, who is assigned and dates. The two systems share the case code and the team.

## What it does

- **Sign-in:** email, a password of 12+ characters (stored with Argon2id) and a 6-digit code
  from an authenticator app. Codes cannot be reused. Five wrong tries lock the account for
  15 minutes. Sessions end after 15 minutes idle and 8 hours at most.
- **Opening from GHL:** a private GHL Marketplace app adds a Case Files page to the Client
  Services sub-account. GHL tells the app who is signed in (encrypted with the app's Shared
  Secret). The app checks the sub-account, then opens a new tab with a single-use, 5-minute
  sign-in link. With `REQUIRE_GHL_LAUNCH=true`, the app can only be opened this way.
- **Access by case:** when the Case Coordinator assigns a lawyer and a psychologist in GHL, a
  workflow webhook tells the app, which gives those two people access to that case only.
  Changing or clearing the field in GHL moves or removes access.
- **Access by section:**

  | Role | Reads |
  | --- | --- |
  | Lawyer on the case | Case story, legal notes, safety plan, visit reports, general |
  | Psychologist on the case | Case story, clinical notes, safety plan, visit reports, general |
  | Social worker on the case | Case story, safety plan, visit reports, general |
  | Mediator on the case | Case story, visit reports, general |
  | Interpreter on the case | Visit reports, general |
  | Case Coordinator | Every case: story, safety plan, visit reports, general |
  | Senior Staff Lawyer | Every case: story, legal notes, safety plan, general |
  | Senior Clinical Psychologist | Every case: story, clinical notes, safety plan, general |
  | Executive Director | Case list only; emergency access with a written reason, 24 hours, read-only |
  | System administrator | Manages accounts; never sees case content |

  Only lawyers write legal notes and only psychologists write clinical notes. A senior can let
  someone (usually the Case Coordinator) read their discipline's notes on one case for a set
  number of days.
- **Encryption:** notes, file names, files, client labels and authenticator secrets are
  encrypted in the database with AES-256-GCM. Keys live in `.env`, not in the database, and each
  value is bound to its case, so copied ciphertext will not decrypt elsewhere.
- **Records that cannot be changed:** notes cannot be edited or deleted (a correction is a new
  note). Every view, note, upload, download, grant, sign-in and webhook is written to an
  append-only audit log. Each entry includes a hash of the one before, and the database refuses
  updates and deletes, so tampering shows up in the integrity check on the Audit log page and in
  `npm run verify-audit`.
- **Offboarding:** a GHL workflow (or the People page) deactivates a person, removes them from
  every case, ends their grants and signs them out at once.

## Guides

- [docs/DEPLOY.md](docs/DEPLOY.md): putting it on the server, HTTPS, backups, key handling.
- [docs/GHL-SETUP.md](docs/GHL-SETUP.md): the GHL menu item, fields and workflows.

## Development

Needs Node.js 22 and PostgreSQL 16.

```
npm install
cp .env.example .env    # fill in, see DEPLOY.md
npm run create-admin -- "Your Name" you@example.org
npm start
```

Tests run against a throwaway database (`TEST_DATABASE_URL`, default
`postgres://postgres@127.0.0.1:55432/cf_test`). They drop and recreate its schema.

```
npm test
```

## Layout

| Path | What |
| --- | --- |
| `src/policy.js` | All access rules, in one place |
| `src/crypto.js` | Field and file encryption |
| `src/audit.js` | Hash-chained audit log |
| `src/auth.js` | Passwords, authenticator codes, setup links |
| `src/ghl.js` | GHL sign-on decryption and webhook parsing |
| `src/routes/` | Sign-in, cases, admin, GHL webhooks |
| `migrations/` | Database schema |
| `test/` | Unit and end-to-end tests |
