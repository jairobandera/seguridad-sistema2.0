-- Desconexión: desde cuándo y último aviso (recordatorio cada 6 h)
ALTER TABLE "Dispositivo" ADD COLUMN "offlineDesde" TIMESTAMP(3),
ADD COLUMN "avisoOfflineEn" TIMESTAMP(3);

-- Historial de batería y señal (cada 10 min por placa, se guarda 30 días)
CREATE TABLE "LecturaBateria" (
    "id" SERIAL NOT NULL,
    "fechaHora" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bateria" INTEGER,
    "mv" INTEGER,
    "cargando" BOOLEAN NOT NULL DEFAULT false,
    "rssi" INTEGER,
    "dispositivoId" INTEGER NOT NULL,

    CONSTRAINT "LecturaBateria_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LecturaBateria_dispositivoId_fechaHora_idx" ON "LecturaBateria"("dispositivoId", "fechaHora");

-- Para la limpieza automática de lo viejo
CREATE INDEX "Evento_fechaHora_idx" ON "Evento"("fechaHora");
CREATE INDEX "Notificacion_enviadoEn_idx" ON "Notificacion"("enviadoEn");

ALTER TABLE "LecturaBateria" ADD CONSTRAINT "LecturaBateria_dispositivoId_fkey" FOREIGN KEY ("dispositivoId") REFERENCES "Dispositivo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Las que ya estaban desconectadas: desde su última conexión (ya se les avisó en su momento,
-- así que lo próximo es el recordatorio)
UPDATE "Dispositivo" SET "offlineDesde" = "ultimaConexion", "avisoOfflineEn" = "ultimaConexion"
WHERE online = false AND "casaId" IS NOT NULL AND "ultimaConexion" IS NOT NULL;
