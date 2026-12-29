-- Memoria externa (nube): grabaciones copiadas, permiso por casa y avance de la copia por cámara
-- AlterTable
ALTER TABLE "Casa" ADD COLUMN     "memoriaExterna" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "memoriaExternaBaja" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Camara" ADD COLUMN     "copiaEn" TIMESTAMP(3),
ADD COLUMN     "copiaError" TEXT,
ADD COLUMN     "copiaHasta" TEXT;

-- CreateTable
CREATE TABLE "GrabacionNube" (
    "id" SERIAL NOT NULL,
    "casaId" INTEGER NOT NULL,
    "camaraId" INTEGER NOT NULL,
    "clave" TEXT NOT NULL,
    "version" TEXT,
    "desde" TEXT NOT NULL,
    "hasta" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GrabacionNube_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GrabacionNube_clave_key" ON "GrabacionNube"("clave");

-- CreateIndex
CREATE INDEX "GrabacionNube_camaraId_desde_idx" ON "GrabacionNube"("camaraId", "desde");

-- CreateIndex
CREATE INDEX "GrabacionNube_casaId_idx" ON "GrabacionNube"("casaId");

-- CreateIndex
CREATE INDEX "GrabacionNube_desde_idx" ON "GrabacionNube"("desde");

