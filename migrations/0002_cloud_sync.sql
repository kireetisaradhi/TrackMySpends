CREATE TABLE IF NOT EXISTS cloud_users (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cloud_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES cloud_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cloud_sessions_expiry_idx ON cloud_sessions(expires_at);
CREATE TABLE IF NOT EXISTS cloud_entries (
  user_id TEXT NOT NULL REFERENCES cloud_users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense', 'savings')),
  category TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  note TEXT NOT NULL DEFAULT '',
  entry_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS cloud_entries_user_date_idx ON cloud_entries(user_id, entry_date DESC, created_at DESC);
CREATE TABLE IF NOT EXISTS cloud_budgets (
  user_id TEXT NOT NULL REFERENCES cloud_users(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, month)
);
CREATE TABLE IF NOT EXISTS cloud_deleted_entries (
  user_id TEXT NOT NULL REFERENCES cloud_users(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, entry_id)
);
CREATE TABLE IF NOT EXISTS cloud_login_attempts (
  phone TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cloud_login_attempts_idx ON cloud_login_attempts(phone, ip_hash, attempted_at);
