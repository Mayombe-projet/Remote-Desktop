-- CreateTable
CREATE TABLE "remote_trusts" (
    "owner_id" UUID NOT NULL,
    "trusted_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "remote_trusts_pkey" PRIMARY KEY ("owner_id","trusted_user_id")
);

-- CreateIndex
CREATE INDEX "remote_trusts_trusted_user_id_idx" ON "remote_trusts"("trusted_user_id");

-- AddForeignKey
ALTER TABLE "remote_trusts" ADD CONSTRAINT "remote_trusts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remote_trusts" ADD CONSTRAINT "remote_trusts_trusted_user_id_fkey" FOREIGN KEY ("trusted_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
