-- CreateTable
CREATE TABLE "TaskLayout" (
    "taskId" TEXT NOT NULL,
    "state" JSONB NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskLayout_pkey" PRIMARY KEY ("taskId")
);

-- AddForeignKey
ALTER TABLE "TaskLayout" ADD CONSTRAINT "TaskLayout_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
