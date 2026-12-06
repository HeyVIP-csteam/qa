-- Chat monitoring and human QA review.
-- The AI (rule engine) result stays in qa_status / qa_score and is never changed by people.
-- The human verdict is kept beside it; the full history is in qa_reviews (append-only).

ALTER TABLE chat_sessions ADD COLUMN human_status TEXT CHECK (human_status IN ('pass','fail','review'));
ALTER TABLE chat_sessions ADD COLUMN reviewed_at TEXT;
ALTER TABLE chat_sessions ADD COLUMN reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL;

-- Chat list: newest finished chats first, read page by page without scanning the table.
CREATE INDEX idx_chat_sessions_ended ON chat_sessions (ended_at);
-- Review history per chat.
CREATE INDEX idx_qa_reviews_session ON qa_reviews (session_id);
