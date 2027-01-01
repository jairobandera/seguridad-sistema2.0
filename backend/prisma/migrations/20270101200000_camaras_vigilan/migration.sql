-- Cámaras que buscan personas con la alarma armada
ALTER TABLE "Casa" ADD COLUMN "camarasDesde" TIMESTAMP(3);

ALTER TABLE "Camara" ADD COLUMN "vigila" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "vigilaEstado" TEXT;

ALTER TABLE "Evento" ADD COLUMN "camaraId" INTEGER;
ALTER TABLE "Evento" ADD CONSTRAINT "Evento_camaraId_fkey" FOREIGN KEY ("camaraId") REFERENCES "Camara"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "EventoFoto" (
    "eventoId" INTEGER NOT NULL,
    "datos" BYTEA NOT NULL,

    CONSTRAINT "EventoFoto_pkey" PRIMARY KEY ("eventoId")
);
ALTER TABLE "EventoFoto" ADD CONSTRAINT "EventoFoto_eventoId_fkey" FOREIGN KEY ("eventoId") REFERENCES "Evento"("id") ON DELETE CASCADE ON UPDATE CASCADE;
