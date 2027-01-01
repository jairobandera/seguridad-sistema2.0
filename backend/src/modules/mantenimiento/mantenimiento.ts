import { logger } from "../../core/logger";
import { prisma } from "../../core/prisma";

/**
 * Limpieza automática para que la base no crezca sin límite (con miles de casas serían decenas de
 * millones de filas por año). Se borra de a tandas chicas para no trabar a la base.
 *
 * | Qué                                              | Se guarda |
 * |--------------------------------------------------|-----------|
 * | Eventos comunes (puerta, conexión, armar...)     | 90 días   |
 * | Alertas y alarmas (ALERTA / CRITICA)             | 1 año     |
 * | Notificaciones enviadas                          | 90 días   |
 * | Historial de batería                             | 30 días   |
 * | Fotos de personas detectadas                     | 30 días   |
 * | Sesiones vencidas o cerradas, códigos vencidos   | 7 días    |
 */
export const RETENCION_DIAS = {
  eventosInfo: 90,
  eventosAlerta: 365,
  notificaciones: 90,
  historialBateria: 30,
  fotos: 30,
  vencidos: 7,
};

const TANDA = 5000;
const CADA_MS = 6 * 3_600_000;
const DIA_MS = 86_400_000;

let timer: NodeJS.Timeout | null = null;

const hace = (ahora: Date, dias: number) => new Date(ahora.getTime() - dias * DIA_MS);

/** Borra de a TANDA filas que cumplen `where` (SQL) hasta terminar. Devuelve cuántas borró. */
async function borrarEnTandas(tabla: string, where: string, ...params: unknown[]): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await prisma.$executeRawUnsafe(
      `DELETE FROM "${tabla}" WHERE id IN (SELECT id FROM "${tabla}" WHERE ${where} LIMIT ${TANDA})`,
      ...params,
    );
    total += n;
    if (n < TANDA) return total;
  }
}

export async function limpiarViejos(ahora = new Date()) {
  const r = {
    eventosInfo: await borrarEnTandas("Evento", `severidad = 'INFO' AND "fechaHora" < $1`, hace(ahora, RETENCION_DIAS.eventosInfo)),
    eventosAlerta: await borrarEnTandas("Evento", `"fechaHora" < $1`, hace(ahora, RETENCION_DIAS.eventosAlerta)),
    notificaciones: await borrarEnTandas("Notificacion", `"enviadoEn" < $1`, hace(ahora, RETENCION_DIAS.notificaciones)),
    historialBateria: await borrarEnTandas("LecturaBateria", `"fechaHora" < $1`, hace(ahora, RETENCION_DIAS.historialBateria)),
    sesiones: await borrarEnTandas(
      "Sesion",
      `(expiracion < $1 OR (activa = false AND COALESCE("ultimoUso", inicio) < $1))`,
      hace(ahora, RETENCION_DIAS.vencidos),
    ),
    codigos: await borrarEnTandas("CodigoVinculacion", `"expiraEn" < $1`, hace(ahora, RETENCION_DIAS.vencidos)),
    recuperaciones: await borrarEnTandas("RecuperacionPassword", `"expiraEn" < $1`, hace(ahora, RETENCION_DIAS.vencidos)),
  };
  const { count: fotos } = await prisma.eventoFoto.deleteMany({ where: { evento: { fechaHora: { lt: hace(ahora, RETENCION_DIAS.fotos) } } } });
  Object.assign(r, { fotos });
  const borradas = Object.values(r).reduce((a, b) => a + b, 0);
  if (borradas) logger.info(r, "Limpieza: datos viejos borrados");
  return r;
}

/** Al minuto de arrancar y después cada 6 h. */
export function iniciarMantenimiento() {
  const correr = () => limpiarViejos().catch((err) => logger.error({ err }, "Error en la limpieza de datos viejos"));
  const primera = setTimeout(correr, 60_000);
  primera.unref?.();
  timer = setInterval(correr, CADA_MS);
  timer.unref?.();
}

export function detenerMantenimiento() {
  if (timer) clearInterval(timer);
  timer = null;
}
