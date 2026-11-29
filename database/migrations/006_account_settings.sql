ALTER TABLE librarians ADD COLUMN profile_image text CHECK (length(profile_image) <= 32768);

CREATE TABLE password_links (
  link_hash text PRIMARY KEY,
  session_hash text NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX password_links_session ON password_links(session_hash);
CREATE INDEX password_links_expiry ON password_links(expires_at);
