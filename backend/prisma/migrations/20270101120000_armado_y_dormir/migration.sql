-- "Armando…": se espera que cada dispositivo confirme, y placas que duermen con la alarma desarmada
ALTER TABLE "Casa" ADD COLUMN "armandoDesde" TIMESTAMP(3),
ADD COLUMN "armandoPorId" INTEGER;

ALTER TABLE "Dispositivo" ADD COLUMN "armado" TEXT,
ADD COLUMN "durmiendo" BOOLEAN NOT NULL DEFAULT false;
