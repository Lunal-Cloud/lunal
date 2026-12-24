ALTER TABLE "SlackTaskBinding"
  ADD COLUMN "activeThreadTs" TEXT,
  ADD COLUMN "mutedAt" TIMESTAMP(3),
  ADD COLUMN "controlVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cardTs" TEXT,
  ADD COLUMN "cardLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "cardFingerprint" TEXT,
  ADD COLUMN "sourceUrl" TEXT;

UPDATE "SlackTaskBinding" SET "activeThreadTs" = "threadTs";
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_active_thread_matches_root"
  CHECK ("activeThreadTs" IS NULL OR "activeThreadTs" = "threadTs");
CREATE UNIQUE INDEX "SlackTaskBinding_installationId_channelId_activeThreadTs_key"
  ON "SlackTaskBinding"("installationId", "channelId", "activeThreadTs");
CREATE INDEX "SlackTaskBinding_thread_history_idx"
  ON "SlackTaskBinding"("installationId", "channelId", "threadTs", "createdAt");
DROP INDEX "SlackTaskBinding_installationId_channelId_threadTs_key";
