/*
  Warnings:

  - You are about to drop the `message_receipts` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "message_receipts" DROP CONSTRAINT "message_receipts_message_id_fkey";

-- DropForeignKey
ALTER TABLE "message_receipts" DROP CONSTRAINT "message_receipts_user_id_fkey";

-- AlterTable
ALTER TABLE "conversation_members" ADD COLUMN     "last_delivered_at" TIMESTAMPTZ(3),
ADD COLUMN     "last_read_at" TIMESTAMPTZ(3);

-- DropTable
DROP TABLE "message_receipts";
