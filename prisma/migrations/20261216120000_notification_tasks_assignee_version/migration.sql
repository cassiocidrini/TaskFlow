-- Versão do evento que definiu o responsável em `notification_tasks` (problema 46 do Módulo 13): um `TaskAssigned`
-- reenviado pelo redrive chega depois dos mais novos e não pode sobrescrevê-los.
--
-- Migração aditiva: ADD COLUMN com default constante só altera o catálogo (sem reescrever a tabela). O default também
-- mantém o consumer ANTERIOR funcionando durante o deploy: o INSERT dele não conhece a coluna.
-- Sem backfill, de propósito: a versão certa está em `events`, que é de outro contexto. Linha antiga fica com 0
-- ("desconhecida") e passa a ser protegida na próxima atribuição.
-- AlterTable
ALTER TABLE "notification_tasks" ADD COLUMN     "assignee_version" INTEGER NOT NULL DEFAULT 0;
