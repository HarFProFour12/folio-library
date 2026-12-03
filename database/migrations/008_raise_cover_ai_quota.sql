ALTER TABLE cover_ai_quota
  DROP CONSTRAINT cover_ai_quota_requests_check,
  ADD CONSTRAINT cover_ai_quota_requests_check CHECK (requests BETWEEN 1 AND 300);
