-- Text read from a picture ("Read text") or a voice message ("Transcribe"), on request, kept so it is read once.
CREATE TABLE IF NOT EXISTS media_texts (
  session_id  TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'voice')),
  text        TEXT NOT NULL,
  neurons     REAL NOT NULL DEFAULT 0,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (session_id, url)
);
