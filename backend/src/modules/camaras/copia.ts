import { Camara } from "@prisma/client";
import { prisma } from "../../core/prisma";
import { logger } from "../../core/logger";
import { guardarEnNube, nubeConfigurada } from "../../core/nube";
import { conexionGrabaciones } from "./camaras.service";
import { ClienteDvrip, ErrorDvrip } from "./dvrip";
import { aMs, Archivo, archivosEntre, aTexto, Cuadro, horaDeCamara, ReproductorGrabacion } from "./grabaciones";
import { limpiarNube } from "./grabacionesNube";
import { periodosArmada } from "./periodosAlarma";
import { hayAlguienMirando } from "./uso";

/**
 * Copia lo que graba cada cámara en su tarjeta a la memoria externa, en las casas que la tienen contratada.
 * El video pasa por el servidor sin tocar el disco. Se anota hasta qué hora se copió (Camara.copiaHasta): si se corta
 * o la cámara está apagada, se sigue desde ahí mientras la tarjeta lo conserve.
 *
 * Salvo que la casa tenga elegido "siempre", se copia solo lo grabado con la alarma armada.
 *
 * Usa el internet de subida de la casa: va de a una cámara por casa y espera si alguien está mirando.
 */
const CADA_MS = 2 * 60_000;
const LIMPIEZA_CADA_MS = 3_600_000;
const MAX_CASAS = 3;
/** Cada cámara copia como mucho este rato por vuelta, así las demás de la casa no esperan de más */
const TURNO_MS = 10 * 60_000;
const TROZO_BYTES = 8 * 1024 * 1024;
const MAX_SUBIENDO = 2;
const PAGINAS = 4;
const DIA_MS = 86_400_000;
/** Las cámaras mandan una imagen completa cada varios segundos: para retomar se pide desde un poco antes */
const RETOMAR_ANTES_MS = 10_000;
/** Con "solo con alarma": cuánto se guarda antes de armar y después de desarmar */
export const ANTES_DE_ARMAR_MS = 60_000;
export const DESPUES_DE_DESARMAR_MS = 5 * 60_000;
/** Un archivo que la cámara no puede entregar se saltea después de estos intentos */
const MAX_FALLOS = 3;

interface Trozo {
  desde: string;
  hasta: string;
  partes: Buffer[];
  bytes: number;
}

/** Último archivo visto por cámara: puede estar grabándose todavía, se copia cuando dejó de crecer. */
const ultimoVisto = new Map<number, string>();
const fallos = new Map<number, { archivo: string; veces: number }>();

const claveDe = (c: Camara, t: Trozo) =>
  `casa-${c.casaId}/camara-${c.id}/${t.desde.slice(0, 10)}/${t.desde.slice(11).replace(/:/g, "-")}_${t.hasta.slice(11).replace(/:/g, "-")}.h264`;

/**
 * Separa lo que se copia de lo que no, según la alarma. La hora de la alarma es la del servidor y la de los archivos,
 * la del reloj de la cámara: `adelanto` es la diferencia entre los dos.
 */
async function elegirConAlarma(camara: Camara, archivos: Archivo[], adelanto: number) {
  const ahora = Date.now();
  const real = (t: string) => aMs(t) - adelanto;
  const periodos = await periodosArmada(camara.casaId, real(archivos[0].desde) - DESPUES_DE_DESARMAR_MS, ahora);
  const conAlarma = (a: Archivo) => periodos.some((p) => real(a.hasta) > p.desde - ANTES_DE_ARMAR_MS && real(a.desde) < p.hasta + DESPUES_DE_DESARMAR_MS);
  // Lo del último rato sin alarma todavía no se descarta: si la arman ahora, entra en el margen
  const decididos = archivos.filter((a) => conAlarma(a) || real(a.hasta) < ahora - ANTES_DE_ARMAR_MS);
  return { copiar: decididos.filter(conAlarma), revisadoHasta: decididos.at(-1)?.hasta ?? null };
}

/**
 * Copia lo pendiente de una cámara. Devuelve cuántos trozos subió. `sigue` = false corta (queda para la próxima).
 * `siempre` = false copia solo lo grabado con la alarma armada.
 */
export async function copiarCamara(
  camara: Camara,
  sigue: () => boolean = () => true,
  { siempre = true, trozoBytes = TROZO_BYTES }: { siempre?: boolean; trozoBytes?: number } = {},
): Promise<number> {
  const ahora = Date.now();
  const tope = aTexto(ahora + DIA_MS);
  let copiado = camara.copiaHasta ?? aTexto(ahora - DIA_MS);
  let subidos = 0;

  const anotar = async (hasta: string) => {
    if (hasta <= copiado) return;
    copiado = hasta;
    await prisma.camara.updateMany({ where: { id: camara.id }, data: { copiaHasta: hasta } });
  };

  const { c, d } = await conexionGrabaciones(camara);
  const conexion = { host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, timeoutMs: 10_000 };
  const cliente = new ClienteDvrip(conexion);
  let archivos: Archivo[];
  let adelanto = 0;
  try {
    // Una hora muy adelantada es un reloj mal puesto: si se copiara, lo de después quedaría sin copiar
    archivos = (await archivosEntre(cliente, copiado, tope, PAGINAS)).filter((a) => a.hasta <= tope);
    if (!siempre && archivos.length) adelanto = (await horaDeCamara(cliente)) - Date.now();
  } finally {
    cliente.cerrar();
  }
  const ultimo = archivos.at(-1);
  if (ultimo) {
    const marca = `${ultimo.nombre}|${ultimo.hasta}`;
    if (ultimoVisto.get(camara.id) !== marca) archivos.pop();
    ultimoVisto.set(camara.id, marca);
  }
  if (!archivos.length) return 0;
  let revisadoHasta: string | null = null;
  if (!siempre) {
    const r = await elegirConAlarma(camara, archivos, adelanto);
    archivos = r.copiar;
    revisadoHasta = r.revisadoHasta;
    if (!archivos.length) {
      if (revisadoHasta) await anotar(revisadoHasta);
      return 0;
    }
  }

  let trozo: Trozo | null = null;
  let subiendo = 0;
  let cadena: Promise<void> = Promise.resolve();
  let errorSubida: unknown = null;

  const subir = async (t: Trozo) => {
    if (errorSubida) return;
    const clave = claveDe(camara, t);
    const version = await guardarEnNube(clave, Buffer.concat(t.partes));
    const datos = { version, bytes: t.bytes };
    await prisma.grabacionNube.upsert({
      where: { clave },
      create: { clave, casaId: camara.casaId, camaraId: camara.id, desde: t.desde, hasta: t.hasta, ...datos },
      update: datos,
    });
    subidos++;
    await anotar(t.hasta);
  };

  /** `hasta` = dónde sigue: la próxima imagen completa o el final del archivo (sin esto, al retomar faltaría un pedazo) */
  const cerrarTrozo = (hasta: string) => {
    const t = trozo;
    trozo = null;
    if (!t) return;
    t.hasta = hasta > t.desde ? hasta : aTexto(aMs(t.desde) + 1000);
    if (++subiendo >= MAX_SUBIENDO) lector.pausar(true);
    cadena = cadena
      .then(() => subir(t))
      .catch((err: unknown) => {
        errorSubida ??= err;
        lector.cerrar();
      })
      .finally(() => {
        if (--subiendo < MAX_SUBIENDO) lector.pausar(false);
      });
  };

  const retomaEn = copiado;
  let saltear = true;
  const alCuadro = (q: Cuadro) => {
    if (q.tipo === "completo") {
      if (!q.h264) throw new ErrorDvrip("La cámara graba en H.265: hay que pasarla a H.264", "respuesta");
      // Al retomar un archivo por la mitad, la cámara puede mandar un poco de lo ya copiado
      saltear = q.momento < retomaEn;
      if (!saltear) {
        if (trozo && trozo.bytes >= trozoBytes) cerrarTrozo(q.momento);
        trozo ??= { desde: q.momento, hasta: q.momento, partes: [], bytes: 0 };
      }
    }
    if (saltear || !trozo) return;
    trozo.partes.push(q.crudo);
    trozo.bytes += q.crudo.length;
  };

  const lector: ReproductorGrabacion = new ReproductorGrabacion({
    conexion,
    archivos,
    desde: aTexto(aMs(copiado) - RETOMAR_ANTES_MS),
    hasta: tope,
    estricto: true,
    alCuadro,
    alTerminarArchivo: async (a) => {
      cerrarTrozo(a.hasta);
      saltear = true;
      await cadena;
      if (errorSubida) throw errorSubida;
      await anotar(a.hasta);
      fallos.delete(camara.id);
    },
  });
  let cortado = false;
  const control = setInterval(() => {
    if (sigue()) return;
    cortado = true;
    lector.cerrar();
  }, 500);
  try {
    await lector.reproducir();
  } catch (err) {
    await cadena;
    if (!errorSubida && err instanceof ErrorDvrip && err.codigo === "respuesta") {
      const malo = archivos.find((a) => a.hasta > copiado);
      if (malo) {
        const veces = (fallos.get(camara.id)?.archivo === malo.nombre ? fallos.get(camara.id)!.veces : 0) + 1;
        fallos.set(camara.id, { archivo: malo.nombre, veces });
        if (veces >= MAX_FALLOS) {
          logger.warn({ camaraId: camara.id, desde: malo.desde, hasta: malo.hasta, err: err.message }, "Memoria externa: se saltea una grabación");
          fallos.delete(camara.id);
          await anotar(malo.hasta);
        }
      }
    }
    throw errorSubida ?? err;
  } finally {
    clearInterval(control);
    lector.cerrar();
    await cadena;
  }
  if (errorSubida) throw errorSubida;
  // Lo que quedó al final sin alarma ya está visto: no hace falta revisarlo de nuevo
  if (!cortado && revisadoHasta) await anotar(revisadoHasta);
  return subidos;
}

// ---------------------------------------------------------------------------
// Vueltas
// ---------------------------------------------------------------------------
let activo = false;
let timers: NodeJS.Timeout[] = [];
const casasEnCurso = new Set<number>();

async function copiarCasa(camaras: Camara[], siempre: boolean) {
  const ids = camaras.map((c) => c.id);
  // Primero la que hace más que no se revisa
  for (const camara of [...camaras].sort((a, b) => (a.copiaEn?.getTime() ?? 0) - (b.copiaEn?.getTime() ?? 0))) {
    if (!activo || hayAlguienMirando(ids)) return;
    const limite = Date.now() + TURNO_MS;
    let error: string | null = null;
    try {
      const n = await copiarCamara(camara, () => activo && Date.now() < limite && !hayAlguienMirando(ids), { siempre });
      if (n) logger.info({ camaraId: camara.id, trozos: n }, "Memoria externa: grabaciones copiadas");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      if (error !== camara.copiaError) logger.warn({ camaraId: camara.id, err: error }, "Memoria externa: no se pudo copiar");
    }
    await prisma.camara.updateMany({ where: { id: camara.id }, data: { copiaEn: new Date(), copiaError: error } });
  }
}

async function vuelta() {
  if (!activo || !nubeConfigurada()) return;
  const casas = await prisma.casa.findMany({
    where: { memoriaExterna: true, activa: true },
    select: { id: true, memoriaExternaSiempre: true, camaras: { where: { activa: true, marca: "ICSEE_DVRIP" } } },
  });
  const masVieja = (cs: Camara[]) => Math.min(...cs.map((c) => c.copiaEn?.getTime() ?? 0));
  const pendientes = casas.filter((c) => c.camaras.length && !casasEnCurso.has(c.id)).sort((a, b) => masVieja(a.camaras) - masVieja(b.camaras));
  for (const casa of pendientes.slice(0, Math.max(0, MAX_CASAS - casasEnCurso.size))) {
    casasEnCurso.add(casa.id);
    void copiarCasa(casa.camaras, casa.memoriaExternaSiempre)
      .catch((err) => logger.error({ err, casaId: casa.id }, "Memoria externa: error al copiar"))
      .finally(() => casasEnCurso.delete(casa.id));
  }
}

export function iniciarCopias() {
  if (!nubeConfigurada()) return logger.info("Memoria externa deshabilitada (faltan las variables B2_...)");
  activo = true;
  const correr = () => void vuelta().catch((err) => logger.error({ err }, "Memoria externa: error al buscar qué copiar"));
  const limpiar = () => void limpiarNube().catch((err) => logger.error({ err: String(err) }, "Memoria externa: error en la limpieza"));
  timers = [setInterval(correr, CADA_MS), setInterval(limpiar, LIMPIEZA_CADA_MS), setTimeout(correr, 30_000), setTimeout(limpiar, 90_000)];
  timers.forEach((t) => t.unref?.());
}

/** Los que estén copiando se cortan solos en menos de un segundo; lo que falte se copia después. */
export function detenerCopias() {
  activo = false;
  timers.forEach((t) => clearInterval(t));
  timers = [];
}
