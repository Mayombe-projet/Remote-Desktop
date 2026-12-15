-- Une ligne par utilisateur et par appel (réutilisée lors d'un nouveau passage ; historique dans call_events).
-- DropIndex
DROP INDEX "call_participants_call_id_user_id_idx";

-- CreateIndex
CREATE UNIQUE INDEX "call_participants_call_id_user_id_key" ON "call_participants"("call_id", "user_id");
