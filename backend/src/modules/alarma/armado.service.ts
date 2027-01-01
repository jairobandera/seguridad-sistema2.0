import { HttpError } from "../../core/errores";
import { logger } from "../../core/logger";
import { enviarComando } from "../../core/mqtt/comandos";
import { enviarPush } from "../../core/notificaciones/push";
import { prisma } from "../../core/prisma";
import { aplanarBarrio, selectCasaDireccion } from "../barrios/barrio.service";
import { alConfirmarCamara, detenerVigilancia, sincronizar } from "../camaras/vigilancia";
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
 *
 * Las cámaras elegidas para vigilar entran en el mismo proceso: confirman cuando dan imagen (ver camaras/vigilancia.ts).
 */

/** Cada cuánto se despierta la placa a preguntar si la armaron. */
export const DORMIR_SEG = 60;
/** Tiempos del armado (los tests los achican). */
export const TIEMPOS = {
  /** Cuánto se espera a que confirmen: la placa puede fallar un despertar y llegar al siguiente. */
  maxMs: 130_000,
  /** Cada cuánto se insiste con las que están conectadas y todavía no confirmaron. */
  insistirMs: 5_000,
  /** Las cámaras recién avisan pasado esto desde que se tocó "armar": tiempo para salir de la casa */
  salidaMs: 60_000,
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
  await confirmado(casaId, antes?.armado === "FALLO" ? nombreDispositivo(antes.nombre, "el dispositivo") : null);
}

/** La cámara ya da imagen: queda vigilando. */
async function confirmarCamara(camaraId: number, casaId: number) {
  const antes = await prisma.camara.findUnique({ where: { id: camaraId } });
  const r = await prisma.camara.updateMany({
    where: { id: camaraId, vigila: true, vigilaEstado: { in: ["PENDIENTE", "FALLO", "CAIDA"] } },
    data: { vigilaEstado: "LISTO" },
  });
  if (r.count) await confirmado(casaId, antes?.vigilaEstado === "FALLO" ? antes.nombre : null);
}
alConfirmarCamara(confirmarCamara);

/** Confirmó uno. `habiaFallado`: su nombre, si apareció después de darlo por perdido. */
async function confirmado(casaId: number, habiaFallado: string | null) {
  const casa = await prisma.casa.findUnique({ where: { id: casaId }, select: { armandoDesde: true } });
  if (casa?.armandoDesde) return terminarSiEstan(casaId);
  await emitirEstadoCasa(casaId);
  if (habiaFallado) {
    const { lugar, miembrosIds } = await paraAvisar(casaId);
    await enviarPush(miembrosIds, {
      titulo: "✅ Ya quedó armada",
      cuerpo: `${lugar}: ${habiaFallado} respondió y ya está en la alarma`,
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
  const casa = await prisma.casa.findUnique({
    where: { id: casaId },
    include: { dispositivos: { orderBy: { vinculadoEn: "asc" } }, camaras: { where: { vigila: true }, orderBy: [{ orden: "asc" }, { id: "asc" }] } },
  });
  if (!casa?.armandoDesde) return;
  const faltan = casa.dispositivos.filter((d) => d.armado === "PENDIENTE");
  const faltanCamaras = casa.camaras.filter((c) => c.vigilaEstado === "PENDIENTE");
  const hayFaltantes = faltan.length + faltanCamaras.length > 0;
  if (hayFaltantes && !vencido) return emitirEstadoCasa(casaId);

  const listos = casa.dispositivos.filter((d) => d.armado === "LISTO").length + casa.camaras.filter((c) => c.vigilaEstado === "LISTO").length;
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
  if (faltanCamaras.length) {
    await prisma.camara.updateMany({ where: { id: { in: faltanCamaras.map((c) => c.id) }, vigilaEstado: "PENDIENTE" }, data: { vigilaEstado: "FALLO" } });
  }
  const nombres = [...faltan.map((d) => nombreDispositivo(d.nombre, d.deviceId)), ...faltanCamaras.map((c) => c.nombre)].join(", ");
  if (queda && !casa.alarmaArmada) {
    const afuera = casa.dispositivos.filter((d) => d.excluidoAlarma);
    const vigilan = casa.camaras.filter((c) => c.vigilaEstado === "LISTO");
    await registrarArmado(casaId, casa.armandoPorId, { afuera, vigilan, noRespondieron: nombres });
  }
  // Ya armada, las cámaras pueden avisar (o se apagan, si al final no se armó)
  void sincronizar(casaId);
  await emitirEstadoCasa(casaId);
  if (!hayFaltantes) return;

  logger.warn({ casaId, faltan: faltan.map((d) => d.deviceId), camaras: faltanCamaras.map((c) => c.id) }, "Dispositivos que no se armaron");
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
  d: { afuera: { nombre: string | null; deviceId: string }[]; vigilan: { nombre: string }[]; noRespondieron?: string },
) {
  const partes: string[] = [];
  if (d.afuera.length) partes.push(`Sin: ${d.afuera.map((x) => nombreDispositivo(x.nombre, x.deviceId)).join(", ")}`);
  if (d.noRespondieron) partes.push(`no respondió: ${d.noRespondieron}`);
  if (d.vigilan.length) partes.push(`vigila: ${d.vigilan.map((c) => c.nombre).join(", ")}`);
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
        select: {
          armandoDesde: true,
          dispositivos: { where: { armado: "PENDIENTE" }, select: { deviceId: true } },
          camaras: { where: { vigila: true, activa: true, vigilaEstado: "PENDIENTE" }, select: { id: true } },
        },
      });
      if (!casa?.armandoDesde) return dejarDeVigilar(casaId);
      if (Date.now() - casa.armandoDesde.getTime() >= TIEMPOS.maxMs) return terminarSiEstan(casaId, true);
      // Sin pendientes: confirmaron justo ahora o lo desvincularon en el medio
      if (!casa.dispositivos.length && !casa.camaras.length) return terminarSiEstan(casaId);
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
  detenerVigilancia();
}

/** Les pide a las placas que se armen y espera un momento, por si contestan todas enseguida. */
async function pedirConfirmacion(casaId: number, deviceIds: string[]) {
  vigilar(casaId);
  await sincronizar(casaId);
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
 * `camaras`: las que vigilan. Sin decirlo, ninguna; si ya estaba armada, siguen las que estaban.
 */
export async function cambiarAlarma(usuarioId: number, casaId: number, armada: boolean, excluir: number[] = [], camaras?: number[]) {
  const casa = await prisma.casa.findUniqueOrThrow({ where: { id: casaId }, include: { dispositivos: true, camaras: { where: { activa: true } } } });
  if (!armada) return desarmar(usuarioId, casa);

  const fuera = [...new Set(excluir)];
  if (fuera.some((id) => !casa.dispositivos.some((d) => d.id === id))) {
    throw new HttpError(400, "dispositivo_invalido", "Alguno de los dispositivos no es de esta casa");
  }
  // Solo con cámaras también vale
  if (fuera.length && fuera.length >= casa.dispositivos.length && !camaras?.length) {
    throw new HttpError(400, "sin_dispositivos", "Dejá al menos un dispositivo en la alarma");
  }
  const antes = new Set(casa.dispositivos.filter((d) => d.excluidoAlarma).map((d) => d.id));
  const cambiaronExcluidos = antes.size !== fuera.length || fuera.some((id) => !antes.has(id));
  const adentro = casa.dispositivos.filter((d) => !fuera.includes(d.id));
  // Ya armada: los que estaban listos siguen como están; solo se arman los que faltaban o recién se suman.
  // (armado = null con la casa armada: se armó antes de esta versión)
  const pendientes = adentro.filter((d) => !(casa.alarmaArmada && !d.excluidoAlarma && (d.armado === "LISTO" || d.armado === null)));
  if (camaras?.some((id) => !casa.camaras.some((c) => c.id === id))) {
    throw new HttpError(400, "camara_invalida", "Alguna de las cámaras no es de esta casa");
  }
  const vigilaban = casa.alarmaArmada ? casa.camaras.filter((c) => c.vigila) : [];
  const vigilan = camaras ? casa.camaras.filter((c) => camaras.includes(c.id)) : vigilaban;
  const cambiaronCamaras = vigilan.length !== vigilaban.length || vigilan.some((c) => !vigilaban.includes(c));
  // Las que ya estaban vigilando siguen; una caída se reintenta sola
  const camarasPendientes = vigilan.filter((c) => !(vigilaban.includes(c) && (c.vigilaEstado === "LISTO" || c.vigilaEstado === "CAIDA")));
  // Sacar una cámara con la alarma ya armada no les corta la vigilancia a las demás
  const daTiempoASalir = !casa.alarmaArmada || vigilan.some((c) => !vigilaban.includes(c));
  const hayPendientes = pendientes.length + camarasPendientes.length > 0;
  const sinEsperar = !casa.alarmaArmada && !hayPendientes; // casa sin dispositivos y sin cámaras elegidas

  // Por id (bloquea solo esas filas): con "todos los de la casa" chocaba con los mensajes de las placas
  await conReintento(() =>
    prisma.$transaction([
      prisma.dispositivo.updateMany({ where: { id: { in: adentro.map((d) => d.id) } }, data: { excluidoAlarma: false } }),
      prisma.dispositivo.updateMany({ where: { id: { in: fuera } }, data: { excluidoAlarma: true, armado: null } }),
      prisma.dispositivo.updateMany({ where: { id: { in: pendientes.map((d) => d.id) } }, data: { armado: "PENDIENTE" } }),
      prisma.camara.updateMany({ where: { casaId, id: { notIn: vigilan.map((c) => c.id) } }, data: { vigila: false, vigilaEstado: null } }),
      prisma.camara.updateMany({ where: { id: { in: camarasPendientes.map((c) => c.id) } }, data: { vigila: true, vigilaEstado: "PENDIENTE" } }),
      prisma.casa.update({
        where: { id: casaId },
        data: {
          armandoDesde: hayPendientes ? new Date() : null,
          armandoPorId: usuarioId,
          ...(daTiempoASalir ? { camarasDesde: vigilan.length ? new Date(Date.now() + TIEMPOS.salidaMs) : null } : {}),
          ...(sinEsperar ? { alarmaArmada: true } : {}),
        },
      }),
    ]),
  );
  if (sinEsperar || (casa.alarmaArmada && (cambiaronExcluidos || cambiaronCamaras))) {
    await registrarArmado(casaId, usuarioId, { afuera: casa.dispositivos.filter((d) => fuera.includes(d.id)), vigilan });
  }
  await emitirEstadoCasa(casaId);
  casa.dispositivos.filter((d) => fuera.includes(d.id)).forEach((d) => avisarModo(d.deviceId));
  if (hayPendientes) await pedirConfirmacion(casaId, pendientes.map((d) => d.deviceId));
  else {
    dejarDeVigilar(casaId);
    await sincronizar(casaId);
  }
  return respuesta(casaId);
}

async function desarmar(usuarioId: number, casa: { id: number; alarmaArmada: boolean; dispositivos: { id: number; deviceId: string }[] }) {
  cancelarRetardo(casa.id);
  dejarDeVigilar(casa.id);
  await conReintento(() =>
    prisma.$transaction([
      prisma.dispositivo.updateMany({ where: { id: { in: casa.dispositivos.map((d) => d.id) } }, data: { excluidoAlarma: false, armado: null } }),
      prisma.camara.updateMany({ where: { casaId: casa.id }, data: { vigila: false, vigilaEstado: null } }),
      prisma.casa.update({ where: { id: casa.id }, data: { alarmaArmada: false, armandoDesde: null, armandoPorId: null, camarasDesde: null } }),
    ]),
  );
  void sincronizar(casa.id);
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
  const camaras = await prisma.camara.findMany({ where: { casaId, vigila: true, activa: true, vigilaEstado: "FALLO" } });
  if (fallaron.length || camaras.length) {
    await conReintento(() =>
      prisma.$transaction([
        prisma.dispositivo.updateMany({ where: { id: { in: fallaron.map((d) => d.id) }, armado: "FALLO" }, data: { armado: "PENDIENTE" } }),
        prisma.camara.updateMany({ where: { id: { in: camaras.map((c) => c.id) }, vigilaEstado: "FALLO" }, data: { vigilaEstado: "PENDIENTE" } }),
        prisma.casa.update({ where: { id: casaId }, data: { armandoDesde: new Date(), armandoPorId: usuarioId } }),
      ]),
    );
    await emitirEstadoCasa(casaId);
    await pedirConfirmacion(casaId, fallaron.map((d) => d.deviceId));
  }
  return respuesta(casaId);
}
