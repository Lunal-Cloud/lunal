-- Trigram GIN indexes so thread search's leading-wildcard ILIKE queries
-- use index bitmap scans instead of full table / TOAST sequential scans.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "Task_title_trgm_idx" ON "Task" USING GIN ("title" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "TaskMessage_content_trgm_idx" ON "TaskMessage" USING GIN ("content" gin_trgm_ops);
