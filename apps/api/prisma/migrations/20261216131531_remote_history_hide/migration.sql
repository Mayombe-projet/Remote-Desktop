-- AlterTable
ALTER TABLE "remote_sessions" ADD COLUMN     "hidden_for_host_at" TIMESTAMPTZ(3),
ADD COLUMN     "hidden_for_requester_at" TIMESTAMPTZ(3);
