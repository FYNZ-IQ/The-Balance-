-- Secure case-file app: initial schema.
-- Sensitive text and files are stored encrypted by the application (AES-256-GCM).
-- Columns ending in _enc hold ciphertext, never plain text.

CREATE TABLE users (
  id               BIGSERIAL PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL CHECK (role IN (
                     'system_admin','executive_director','case_coordinator',
                     'senior_lawyer','senior_psychologist',
                     'lawyer','psychologist','social_worker','interpreter','mediator')),
  ghl_user_id      TEXT UNIQUE,
  password_hash    TEXT,
  totp_secret_enc  TEXT,
  totp_enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  totp_last_step   BIGINT,
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TIMESTAMPTZ,
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at    TIMESTAMPTZ
);

-- One-time links to set a password and enrol the authenticator app.
CREATE TABLE setup_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

-- Single-use launch tokens created when someone opens the app from the GHL menu.
CREATE TABLE launch_tokens (
  token_hash  TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  ghl_user_id TEXT,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);

CREATE TABLE cases (
  id                  BIGSERIAL PRIMARY KEY,
  case_code           TEXT NOT NULL UNIQUE CHECK (case_code ~ '^[A-Z0-9][A-Z0-9-]{2,39}$'),
  ghl_opportunity_id  TEXT UNIQUE,
  ghl_contact_id      TEXT,
  case_type           TEXT,
  risk_level          TEXT,
  status              TEXT NOT NULL DEFAULT 'open',
  client_label_enc    TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who is on each case team. Rows are closed (removed_at) rather than deleted.
CREATE TABLE case_members (
  id            BIGSERIAL PRIMARY KEY,
  case_id       BIGINT NOT NULL REFERENCES cases(id),
  user_id       BIGINT NOT NULL REFERENCES users(id),
  role_on_case  TEXT NOT NULL CHECK (role_on_case IN
                  ('lawyer','psychologist','social_worker','interpreter','mediator')),
  added_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX case_members_active ON case_members(case_id, user_id, role_on_case)
  WHERE removed_at IS NULL;

-- Extra, time-limited access: a senior letting the coordinator read legal or clinical
-- notes, or the Executive Director's emergency access.
CREATE TABLE access_grants (
  id          BIGSERIAL PRIMARY KEY,
  case_id     BIGINT NOT NULL REFERENCES cases(id),
  user_id     BIGINT NOT NULL REFERENCES users(id),
  categories  TEXT[] NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('senior_grant','emergency')),
  reason      TEXT NOT NULL,
  granted_by  BIGINT NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ
);

-- Notes are never edited or deleted. Corrections are added as a new note.
CREATE TABLE notes (
  id          BIGSERIAL PRIMARY KEY,
  case_id     BIGINT NOT NULL REFERENCES cases(id),
  author_id   BIGINT NOT NULL REFERENCES users(id),
  category    TEXT NOT NULL CHECK (category IN
                ('narrative','legal','clinical','safety_plan','visit','general')),
  body_enc    TEXT NOT NULL,
  corrects_id BIGINT REFERENCES notes(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id            BIGSERIAL PRIMARY KEY,
  case_id       BIGINT NOT NULL REFERENCES cases(id),
  uploader_id   BIGINT NOT NULL REFERENCES users(id),
  category      TEXT NOT NULL CHECK (category IN
                  ('narrative','legal','clinical','safety_plan','visit','general')),
  filename_enc  TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  content_enc   BYTEA NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only audit trail. Each row carries a hash of the previous row, so any
-- change or deletion breaks the chain and shows up in `npm run verify-audit`.
CREATE TABLE audit_events (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id     BIGINT,
  action      TEXT NOT NULL,
  case_id     BIGINT,
  target      TEXT,
  ip          TEXT,
  detail      JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash   TEXT NOT NULL,
  hash        TEXT NOT NULL
);
CREATE INDEX audit_events_case ON audit_events(case_id, at);
CREATE INDEX audit_events_user ON audit_events(user_id, at);

CREATE FUNCTION block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION block_change();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION block_change();

CREATE TRIGGER notes_no_update BEFORE UPDATE OR DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION block_change();

-- Session store used by connect-pg-simple.
CREATE TABLE sessions (
  sid     VARCHAR NOT NULL PRIMARY KEY,
  sess    JSON NOT NULL,
  expire  TIMESTAMP(6) NOT NULL
);
CREATE INDEX sessions_expire ON sessions(expire);
