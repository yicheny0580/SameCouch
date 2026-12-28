-- Account data only. Room identifiers, page links and chat never enter D1.
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  google_sub TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'suspended')),
  reviewer INTEGER NOT NULL DEFAULT 0 CHECK (reviewer IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login INTEGER,
  expires_at INTEGER,
  CHECK (status != 'active' OR google_sub IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX one_reviewer ON members (reviewer) WHERE reviewer = 1;

-- A room can recheck a revocable session id. That id cannot authenticate a request.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_member ON sessions (member_id, issued_at DESC);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- At most one outstanding reviewer invitation. One Google account can redeem
-- it and use the normal sign-in flow in another Chrome profile.
CREATE TABLE review_grant (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  id TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL UNIQUE,
  expires_at INTEGER
) STRICT;

CREATE TABLE membership_events (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  email TEXT,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX membership_events_at ON membership_events (at);
