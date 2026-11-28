CREATE TABLE cover_ai_quota (
  day date PRIMARY KEY,
  requests integer NOT NULL CHECK (requests BETWEEN 1 AND 100)
);
