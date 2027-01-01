import { HttpError } from "../../core/errores";
import { logger } from "../../core/logger";
import { enviarComando } from "../../core/mqtt/comandos";
import { enviarPush } from "../../core/notificaciones/push";
import { prisma } from "../../core/prisma";
import { aplanarBarrio, selectCasaDireccion } from "../barrios/barrio.service";
import { dormidas } from "../dispositivos/dormidas";
import { direccionCasa } from "../eventos/evento.dto";
import { cancelarRetardo, crearEvento, destinatarios, emitirEstadoCasa, estadoCasa, nombreDispositivo } from "./alarma.service";

/**
 * Armar y desarmar.
 *
 * Con la alarma desarmada las placas duermen con el WiFi apagado y se despiertan solas cada DORMIR_SEG, así que no se
 * las puede armar al instante. Por eso armar es un proceso: la casa queda "armando" (todavía no suena nada) hasta que
 * cada dispositivo confirma que está despierto, y recién ahí pasa a "armada". El que no responde en TIEMPOS.maxMs
 * queda en FALLO: se arma con los que sí respondieron y se avisa a la familia cuál falta. Si aparece más tarde se
 * arma solo.
 */

/** Cada cuánto se despierta la placa a preguntar si la armaron. */
export const DORMIR_SEG = 60;
/** Tiempos del armado (los tests los achican). */
export const TIEMPOS = {
  /** Cuánto se espera a que confirmen: la placa puede fallar un despertar y llegar al siguiente. */
  maxMs: 130_000,
  /** Cada cuánto se insiste con las que están conectadas y todavía no confirmaron. */
  insistirMs: 5_000,
};
/** Con todas las placas despiertas contestan enseguida: se espera esto para responder ya "armada". */
const ESPERA_RESPUESTA_MS = 2_500;

const vigilancias = new Map<number, NodeJS.Timeout>();
const mandando = new Set<string>();
const turnos = new Map<string, Promise<void>>();

/** La base cancela una de dos transacciones que chocan (deadlock o conflicto, P2034): se reintenta. */
async function conReintento<T>(fn: () => Promise<T>, intentos = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const choque = (err as { code?: string }).code === "P2034";
      if (!choque || i >= intentos) throw err;
      await new Promise((r) => setTimeout(r, 30 * i));
    }
  }
}

// ---------------------------------------------------------------------------
// Despierta o dormida
// ---------------------------------------------------------------------------
/**
 * Le dice a la placa cómo tiene que estar: despierta (armada o armándose) o ahorrando, con permiso para dormir.
 * La placa solo duerme si se lo permite este mensaje, y lo pide en cada conexión: con un servidor que no lo manda,
 * nunca duerme. Cuando contesta que está despierta, queda confirmado su armado.
 */
export async function mandarModo(deviceId: string): Promise<void> {
  // De a uno por placa y mirando la base recién en su turno: si no, un "podés dormir" que salió antes de armar
  // podría llegar después del "despertate" y la placa se dormiría con la alarma armada
  const turno = (turnos.get(deviceId) ?? Promise.resolve()).then(() => elegirModo(deviceId));
  const fin = turno.then(
    () => undefined,
    () => undefined,
  );
  turnos.set(deviceId, fin);
  void fin.then(() => turnos.get(deviceId) === fin && turnos.delete(deviceId));
  const m = await turno;
  // Cualquier respuesta vale (un firmware viejo puede no conocer el comando): está viva y escuchando
  if (!m?.despierta || !(await m.respuesta)) return;
  // Queda despierta: desde ahora, si se desconecta es una desconexión de verdad
  dormidas.delete(deviceId);
  await prisma.dispositivo.updateMany({ where: { id: m.dispositivoId, durmiendo: true }, data: { durmiendo: false } });
  await confirmar(m.dispositivoId, m.casaId);
}

/** Manda el modo que corresponde ahora, sin esperar la respuesta (va en un objeto para no esperarla sin querer). */
async function elegirModo(deviceId: string) {
  const disp = await prisma.dispositivo.findUnique({ where: { deviceId }, include: { casa: true } });
  if (!disp?.casa) return null;
  const despierta = (disp.casa.alarmaArmada || disp.casa.armandoDesde !== null) && !disp.excluidoAlarma;
  const respuesta = enviarComando(deviceId, "ahorro", 5_000, despierta ? { activo: false } : { activo: true, dormir: DORMIR_SEG });
  return { despierta, respuesta, dispositivoId: disp.id, casaId: disp.casa.id };
}

/** `mandarModo` sin esperar. */
export function avisarModo(deviceId: string) {
  void mandarModo(deviceId).catch((err) => logger.warn({ err, deviceId }, "No se pudo mandar el modo a la placa"));
}

/** El dispositivo contestó que está despierto: queda armado. */
async function confirmar(dispositivoId: number, casaId: number) {
  const antes = await prisma.dispositivo.findUnique({ where: { id: dispositivoId } });
  // Atómico: si mientras tanto la desarmaron (armado = null) o la dejaron afuera, no hace nada
  const r = await prisma.dispositivo.updateMany({
    where: { id: dispositivoId, armado: { in: ["PENDIENTE", "FALLO"] }, excluidoAlarma: false },
    data: { armado: "LISTO" },
  });
  if (r.count === 0) return;
  const casa = await prisma.casa.findUnique({ where: { id: casaId }, select: { armandoDesde: true } });
  if (casa?.armandoDesde) return terminarSiEstan(casaId);
  // Había fallado y apareció después
  await emitirEstadoCasa(casaId);
  if (antes?.armado === "FALLO") {
    const { lugar, miembrosIds } = await paraAvisar(casaId);
    await enviarPush(miembrosIds, {
      titulo: "✅ Ya quedó armada",
      cuerpo: `${lugar}: ${nombreDispositivo(antes.nombre, "el dispositivo")} respondió y ya está en la alarma`,
      datos: { tipo: "ARMADO", casaId },
      tipo: "ARMADO",
    });
  }
}

async function paraAvisar(casaId: number) {
  const [casa, { miembrosIds }] = await Promise.all([
    prisma.casa.findUniqueOrThrow({ where: { id: casaId }, select: selectCasaDireccion }),
    destinatarios(casaId),
  ]);
  return { lugar: direccionCasa(aplanarBarrio(casa)), miembrosIds };
}

// ---------------------------------------------------------------------------
// Proceso de armado
// ---------------------------------------------------------------------------
/** Si ya contestaron todos (o se acabó el tiempo), termina el armado. */
async function terminarSiEstan(casaId: number, vencido = false) {
  const casa = await prisma.casa.findUnique({ where: { id: casaId }, include: { dispositivos: { orderBy: { vinculadoEn: "asc" } } } });
  if (!casa?.armandoDesde) return;
  const faltan = casa.dispositivos.filter((d) => d.armado === "PENDIENTE");
  if (faltan.length && !vencido) return emitirEstadoCasa(casaId);

  const listos = casa.dispositivos.filter((d) => d.armado === "LISTO").length;
  const queda = casa.alarmaArmada || listos > 0;
  // Atómico: lo termina uno solo, y solo si no la desarmaron ni la volvieron a armar mientras tanto
  const r = await prisma.casa.updateMany({
    where: { id: casaId, armandoDesde: casa.armandoDesde },
    data: { armandoDesde: null, alarmaArmada: queda },
  });
  if (r.count === 0) return;
  dejarDeVigilar(casaId);
  if (faltan.length) {
    await prisma.dispositivo.updateMany({ where: { id: { in: faltan.map((d) => d.id) }, armado: "PENDIENTE" }, data: { armado: "FALLO" } });
  }
  const nombres = faltan.map((d) => nombreDispositivo(d.nombre, d.deviceId)).join(", ");
  if (queda && !casa.alarmaArmada) {
    await registrarArmado(casaId, casa.armandoPorId, casa.dispositivos.filter((d) => d.excluidoAlarma), nombres);
  }
  await emitirEstadoCasa(casaId);
  if (!faltan.length) return;

  logger.warn({ casaId, faltan: faltan.map((d) => d.deviceId) }, "Dispositivos que no se armaron");
  const { lugar, miembrosIds } = await paraAvisar(casaId);
  await enviarPush(miembrosIds, {
    titulo: queda ? `⚠️ No se armó: ${nombres}` : "⚠️ La alarma NO se armó",
    cuerpo: queda
      ? `${lugar}: no respondió ${nombres}. Lo demás ya está armado. Entrá a la app para intentarlo de nuevo.`
      : `${lugar}: no respondió ${nombres}. La casa sigue sin alarma. Entrá a la app para intentarlo de nuevo.`,
    datos: { tipo: "ARMADO", casaId },
    tipo: "ARMADO",
  });
}

async function registrarArmado(
  casaId: number,
  usuarioId: number | null,
  afuera: { nombre: string | null; deviceId: string }[],
  noRespondieron = "",
) {
  const partes: string[] = [];
  if (afuera.length) partes.push(`Sin: ${afuera.map((d) => nombreDispositivo(d.nombre, d.deviceId)).join(", ")}`);
  if (noRespondieron) partes.push(`no respondió: ${noRespondieron}`);
  await crearEvento({
    tipo: "ALARMA_ARMADA",
    severidad: "INFO",
    casaId,
    usuarioId,
    alarmaArmada: true,
    origen: "APP",
    valor: partes.join(" · ").slice(0, 190) || null,
  });
}

/** Mientras se arma: insiste con las placas conectadas que no contestaron y corta al vencer el tiempo. */
function vigilar(casaId: number) {
  dejarDeVigilar(casaId);
  const t = setInterval(() => {
    void (async () => {
      const casa = await prisma.casa.findUnique({
        where: { id: casaId },
        select: { armandoDesde: true, dispositivos: { where: { armado: "PENDIENTE" }, select: { deviceId: true } } },
      });
      if (!casa?.armandoDesde) return dejarDeVigilar(casaId);
      if (Date.now() - casa.armandoDesde.getTime() >= TIEMPOS.maxMs) return terminarSiEstan(casaId, true);
      // Sin pendientes: confirmaron justo ahora o lo desvincularon en el medio
      if (!casa.dispositivos.length) return terminarSiEstan(casaId);
      casa.dispositivos.forEach((d) => insistir(d.deviceId));
    })().catch((err) => logger.error({ err, casaId }, "Error armando la casa"));
  }, TIEMPOS.insistirMs);
  t.unref?.();
  vigilancias.set(casaId, t);
}

function insistir(deviceId: string) {
  if (mandando.has(deviceId)) return;
  mandando.add(deviceId);
  void mandarModo(deviceId)
    .catch((err) => logger.warn({ err, deviceId }, "No se pudo armar el dispositivo"))
    .finally(() => mandando.delete(deviceId));
}

function dejarDeVigilar(casaId: number) {
  clearInterval(vigilancias.get(casaId));
  vigilancias.delete(casaId);
}

/** Al arrancar el servidor: las casas que se estaban armando siguen, con el tiempo completo de nuevo. */
export async function reanudarArmados() {
  const casas = await prisma.casa.findMany({ where: { armandoDesde: { not: null } }, select: { id: true } });
  if (!casas.length) return;
  await prisma.casa.updateMany({ where: { armandoDesde: { not: null } }, data: { armandoDesde: new Date() } });
  casas.forEach((c) => vigilar(c.id));
}

export function detenerArmados() {
  [...vigilancias.keys()].forEach(dejarDeVigilar);
  mandando.clear();
}

/** Les pide a las placas que se armen y espera un momento, por si contestan todas enseguida. */
async function pedirConfirmacion(casaId: number, deviceIds: string[]) {
  vigilar(casaId);
  let espera: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(deviceIds.map((id) => mandarModo(id).catch((err) => logger.warn({ err, deviceId: id }, "No se pudo armar el dispositivo")))),
    new Promise((r) => (espera = setTimeout(r, ESPERA_RESPUESTA_MS))),
  ]);
  clearTimeout(espera);
}

async function respuesta(casaId: number) {
  const estado = await estadoCasa(casaId);
  // Solo importa lo que quedó adentro de la alarma
  const abiertoAdentro = estado?.dispositivos.some((d) => d.puertaAbierta === true && !d.excluido);
  return { estado, advertencia: estado?.alarmaArmada && abiertoAdentro ? "puerta_abierta" : null };
}

/**
 * Arma o desarma la casa. `excluir`: dispositivos que quedan afuera de este armado (armado parcial,
 * ej. una ventana abierta). Al desarmar se limpia: el próximo "armar todo" vuelve a incluirlos.
 */
export async function cambiarAlarma(usuarioId: number, casaId: number, armada: boolean, excluir: number[] = []) {
  const casa = await prisma.casa.findUniqueOrThrow({ where: { id: casaId }, include: { dispositivos: true } });
  if (!armada) return desarmar(usuarioId, casa);

  const fuera = [...new Set(excluir)];
  if (fuera.some((id) => !casa.dispositivos.some((d) => d.id === id))) {
    throw new HttpError(400, "dispositivo_invalido", "Alguno de los dispositivos no es de esta casa");
  }
  if (fuera.length && fuera.length >= casa.dispositivos.length) {
    throw new HttpError(400, "sin_dispositivos", "Dejá al menos un dispositivo en la alarma");
  }
  const antes = new Set(casa.dispositivos.filter((d) => d.excluidoAlarma).map((d) => d.id));
  const cambiaronExcluidos = antes.size !== fuera.length || fuera.some((id) => !antes.has(id));
  const adentro = casa.dispositivos.filter((d) => !fuera.includes(d.id));
  // Ya armada: los que estaban listos siguen como están; solo se arman los que faltaban o recién se suman.
  // (armado = null con la casa armada: se armó antes de esta versión)
  const pendientes = adentro.filter((d) => !(casa.alarmaArmada && !d.excluidoAlarma && (d.armado === "LISTO" || d.armado === null)));
  const sinEsperar = !casa.alarmaArmada && !pendientes.length; // casa sin dispositivos (ej. solo cámaras)

  // Por id (bloquea solo esas filas): con "todos los de la casa" chocaba con los mensajes de las placas
  await conReintento(() =>
    prisma.$transaction([
      prisma.dispositivo.updateMany({ where: { id: { in: adentro.map((d) => d.id) } }, data: { excluidoAlarma: false } }),
      prisma.dispositivo.updateMany({ where: { id: { in: fuera } }, data: { excluidoAlarma: true, armado: null } }),
      prisma.dispositivo.updateMany({ where: { id: { in: pendientes.map((d) => d.id) } }, data: { armado: "PENDIENTE" } }),
      prisma.casa.update({
        where: { id: casaId },
        data: {
          armandoDesde: pendientes.length ? new Date() : null,
          armandoPorId: usuarioId,
          ...(sinEsperar ? { alarmaArmada: true } : {}),
        },
      }),
    ]),
  );
  if (sinEsperar || (casa.alarmaArmada && cambiaronExcluidos)) {
    await registrarArmado(casaId, usuarioId, casa.dispositivos.filter((d) => fuera.includes(d.id)));
  }
  await emitirEstadoCasa(casaId);
  casa.dispositivos.filter((d) => fuera.includes(d.id)).forEach((d) => avisarModo(d.deviceId));
  if (pendientes.length) await pedirConfirmacion(casaId, pendientes.map((d) => d.deviceId));
  else dejarDeVigilar(casaId);
  return respuesta(casaId);
}

async function desarmar(usuarioId: number, casa: { id: number; alarmaArmada: boolean; dispositivos: { id: number; deviceId: string }[] }) {
  cancelarRetardo(casa.id);
  dejarDeVigilar(casa.id);
  await conReintento(() =>
    prisma.$transaction([
      prisma.dispositivo.updateMany({ where: { id: { in: casa.dispositivos.map((d) => d.id) } }, data: { excluidoAlarma: false, armado: null } }),
      prisma.casa.update({ where: { id: casa.id }, data: { alarmaArmada: false, armandoDesde: null, armandoPorId: null } }),
    ]),
  );
  // Cancelar mientras se armaba no es "desarmar": nunca llegó a estar armada
  if (casa.alarmaArmada) {
    await crearEvento({
      tipo: "ALARMA_DESARMADA",
      severidad: "INFO",
      casaId: casa.id,
      usuarioId,
      alarmaArmada: false,
      origen: "APP",
      valor: null,
    });
  }
  await emitirEstadoCasa(casa.id);
  casa.dispositivos.forEach((d) => avisarModo(d.deviceId));
  return respuesta(casa.id);
}

/** Vuelve a intentar solo con los dispositivos que no respondieron. Los que ya están armados siguen protegiendo. */
export async function reintentarArmado(usuarioId: number, casaId: number) {
  const fallaron = await prisma.dispositivo.findMany({ where: { casaId, armado: "FALLO", excluidoAlarma: false } });
  if (fallaron.length) {
    await conReintento(() =>
      prisma.$transaction([
        prisma.dispositivo.updateMany({ where: { id: { in: fallaron.map((d) => d.id) }, armado: "FALLO" }, data: { armado: "PENDIENTE" } }),
        prisma.casa.update({ where: { id: casaId }, data: { armandoDesde: new Date(), armandoPorId: usuarioId } }),
      ]),
    );
    await emitirEstadoCasa(casaId);
    await pedirConfirmacion(casaId, fallaron.map((d) => d.deviceId));
  }
  return respuesta(casaId);
}
