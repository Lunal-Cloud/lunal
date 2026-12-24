-- Ensure a SlackTaskBinding's chatId always belongs to its taskId at the DB layer.
CREATE UNIQUE INDEX "TaskChat_id_taskId_key" ON "TaskChat"("id", "taskId");
CREATE UNIQUE INDEX "SlackTaskBinding_chatId_taskId_key" ON "SlackTaskBinding"("chatId", "taskId");

ALTER TABLE "SlackTaskBinding" DROP CONSTRAINT "SlackTaskBinding_chatId_fkey";
ALTER TABLE "SlackTaskBinding" ADD CONSTRAINT "SlackTaskBinding_chatId_taskId_fkey"
    FOREIGN KEY ("chatId", "taskId") REFERENCES "TaskChat"("id", "taskId") ON DELETE CASCADE ON UPDATE CASCADE;
