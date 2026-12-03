CREATE TABLE cover_ai_usage (
  day date PRIMARY KEY,
  microneurons bigint NOT NULL CHECK (microneurons >= 0)
);
