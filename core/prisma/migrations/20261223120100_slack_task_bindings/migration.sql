CREATE TABLE "SlackTaskBinding" (
    "id" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "chatId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SlackTaskBinding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SlackTaskBinding_installationId_channelId_threadTs_key" ON "SlackTaskBinding"("installationId", "channelId", "threadTs");
CREATE UNIQUE INDEX "SlackTaskBinding_taskId_key" ON "SlackTaskBinding"("taskId");
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_installationId_fkey" FOREIGN KEY ("installationId") REFERENCES "SlackInstallation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
