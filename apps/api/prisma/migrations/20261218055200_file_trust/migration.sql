-- CreateTable
CREATE TABLE "file_trusts" (
    "owner_id" UUID NOT NULL,
    "trusted_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_trusts_pkey" PRIMARY KEY ("owner_id","trusted_user_id")
);

-- CreateIndex
CREATE INDEX "file_trusts_trusted_user_id_idx" ON "file_trusts"("trusted_user_id");

-- AddForeignKey
ALTER TABLE "file_trusts" ADD CONSTRAINT "file_trusts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "file_trusts" ADD CONSTRAINT "file_trusts_trusted_user_id_fkey" FOREIGN KEY ("trusted_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Les personnes à qui un fichier a déjà été partagé directement deviennent des personnes de
-- confiance de son propriétaire : les partages existants restent valides.
INSERT INTO "file_trusts" ("owner_id", "trusted_user_id")
SELECT DISTINCT f."owner_id", p."grantee_user_id"
FROM "file_permissions" p
JOIN "files" f ON f."id" = p."file_id"
WHERE p."grantee_user_id" IS NOT NULL AND p."grantee_user_id" <> f."owner_id"
ON CONFLICT DO NOTHING;

-- Plus aucun fichier public : les liens de téléchargement sans compte encore actifs sont révoqués.
UPDATE "file_shares" SET "revoked_at" = CURRENT_TIMESTAMP WHERE "revoked_at" IS NULL;
