UPDATE "SlackTaskBinding" AS binding SET "chatId" = chat."id"
FROM "TaskChat" AS chat
WHERE binding."chatId" IS NULL AND chat."taskId" = binding."taskId" AND chat."number" = 0;

DELETE FROM "SlackTaskBinding" AS binding
WHERE NOT EXISTS (
    SELECT 1 FROM "TaskChat" AS chat
    WHERE chat."id" = binding."chatId" AND chat."taskId" = binding."taskId"
);

ALTER TABLE "SlackTaskBinding" ALTER COLUMN "chatId" SET NOT NULL;
CREATE UNIQUE INDEX "SlackTaskBinding_chatId_key" ON "SlackTaskBinding"("chatId");
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_chatId_fkey"
    FOREIGN KEY ("chatId") REFERENCES "TaskChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;
