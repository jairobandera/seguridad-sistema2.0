-- Memoria externa: guardar siempre o (de entrada) solo lo grabado con la alarma armada
-- AlterTable
ALTER TABLE "Casa" ADD COLUMN     "memoriaExternaSiempre" BOOLEAN NOT NULL DEFAULT false;

