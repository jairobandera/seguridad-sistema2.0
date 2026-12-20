-- Cámaras IP: la tabla existía sin usar; se rehace con lo necesario para video (RTSP) y giro/zoom (ONVIF)
DROP TABLE "Camara";

CREATE TABLE "Camara" (
    "id" SERIAL NOT NULL,
    "nombre" TEXT NOT NULL,
    "marca" TEXT NOT NULL DEFAULT 'ICSEE',
    "ipLocal" TEXT NOT NULL,
    "puertoRtsp" INTEGER NOT NULL DEFAULT 554,
    "puertoOnvif" INTEGER,
    "puertoRtspExterno" INTEGER,
    "puertoOnvifExterno" INTEGER,
    "usuario" TEXT NOT NULL DEFAULT 'admin',
    "passwordEnc" TEXT,
    "rutaRtsp" TEXT,
    "calidad" TEXT NOT NULL DEFAULT 'ALTA',
    "tienePtz" BOOLEAN NOT NULL DEFAULT false,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "casaId" INTEGER NOT NULL,

    CONSTRAINT "Camara_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Camara_casaId_idx" ON "Camara"("casaId");

ALTER TABLE "Camara" ADD CONSTRAINT "Camara_casaId_fkey" FOREIGN KEY ("casaId") REFERENCES "Casa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Casa: dirección pública a mano y permiso de la guardia para ver las cámaras
ALTER TABLE "Casa" ADD COLUMN "direccionPublica" TEXT,
ADD COLUMN "guardiaVeCamaras" BOOLEAN NOT NULL DEFAULT false;

-- Placa: IP pública de la casa (desde donde se conecta)
ALTER TABLE "Dispositivo" ADD COLUMN "ipPublica" TEXT;
