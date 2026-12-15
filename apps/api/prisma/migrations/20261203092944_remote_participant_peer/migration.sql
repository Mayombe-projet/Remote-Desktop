-- DropIndex
DROP INDEX "remote_session_participants_session_id_user_id_device_id_key";

-- AlterTable
ALTER TABLE "remote_session_participants" ADD COLUMN     "peer_id" VARCHAR(120);

-- CreateIndex
CREATE UNIQUE INDEX "remote_session_participants_session_id_role_key" ON "remote_session_participants"("session_id", "role");

