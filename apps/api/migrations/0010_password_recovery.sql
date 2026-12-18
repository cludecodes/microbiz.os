-- Password recovery (admin-issued one-time codes). No email provider is used:
-- a member requests a reset, a super admin issues a code, and the member
-- redeems it once within 15 minutes. Only the SHA-256 hash of the code is
-- stored; the plaintext is shown exactly once to the super admin and never
-- persisted or written to audit rows.

CREATE TABLE password_resets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT,                       -- NULL until a super admin issues a code
  expires_at  TEXT NOT NULL,              -- expiry of the issued code
  used_at     TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_password_resets_user ON password_resets(user_id, created_at DESC);
CREATE INDEX idx_password_resets_code ON password_resets(code_hash);
