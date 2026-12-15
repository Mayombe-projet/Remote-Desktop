-- AlterTable
ALTER TABLE "files" ADD COLUMN     "upload_id" TEXT;

-- CreateIndex
CREATE INDEX "files_status_created_at_idx" ON "files"("status", "created_at");
