CREATE TABLE "SlackTaskRequest" (
    "id" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "versions" JSONB,
    "choices" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "claimedAt" TIMESTAMP(3),
    CONSTRAINT "SlackTaskRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SlackTaskRequest_installationId_requestKey_key" ON "SlackTaskRequest"("installationId", "requestKey");
CREATE INDEX "SlackTaskRequest_installationId_expiresAt_idx" ON "SlackTaskRequest"("installationId", "expiresAt");
ALTER TABLE "SlackTaskRequest" ADD CONSTRAINT "SlackTaskRequest_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "SlackInstallation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
