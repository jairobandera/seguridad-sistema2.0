import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../../core/config";
import { logger } from "../../core/logger";
import { prisma } from "../../core/prisma";
import { alCambiarConexion, alRecibirMensaje, placaConectada, TipoMensaje } from "../../core/mqtt/broker";
import { resolverAck } from "../../core/mqtt/comandos";
import {
  emitirEstadoCasa,
  procesarEventoPuerta,
  registrarConexion,
  revisarBateria,
  revisarDesconectadas,
} from "../alarma/alarma.service";
import { reenviarLog } from "./monitor";

const esquemaState = z.object({
  online: z.boolean(),
  puerta: z.enum(["abierta", "cerrada"]).optional(),
  fw: z.string().max(20).optional(),
  ssid: z.string().max(64).optional(),
  rssi: z.number().int().min(-127).max(0).optional(),
  ip: z.string().max(45).optional(),
  bat: z.number().int().min(0).max(100).optional(),
  mv: z.number().int().min(0).max(6000).optional(),
  carga: z.boolean().optional(),
  // Firmware 2.2+: al (re)conectarse cuenta qué le pasó desde el último reporte
  diag: z
    .object({
      wifi: z.number().int().min(0).max(255).optional(), // motivo del último corte de WiFi (código del ESP32)
      cw: z.number().int().nonnegative().optional(), // cortes de WiFi
      cm: z.number().int().nonnegative().optional(), // cortes de la conexión con el servidor
      rr: z.string().max(40).optional(), // motivo del último reinicio (solo recién prendida)
      up: z.number().nonnegative().optional(), // segundos prendida
      ps: z.string().max(10).optional(), // ahorro del WiFi aplicado: "max" o "min"
    })
    .optional(),
});

const esquemaEvento = z.object({
  seq: z.number().int().positive(),
  tipo: z.enum(["PUERTA_ABIERTA", "PUERTA_CERRADA"]),
  ts: z.number().int().nonnegative().optional(),
});

const esquemaTelemetria = z.object({
  rssi: z.number().int().min(-127).max(0).optional(),
  uptime: z.number().nonnegative().optional(),
  heap: z.number().nonnegative().optional(),
  bat: z.number().int().min(0).max(100).optional(),
  mv: z.number().int().min(0).max(6000).optional(),
  carga: z.boolean().optional(),
});

const esquemaAck = z.object({
  id: z.string().max(64),
  ok: z.boolean(),
  error: z.string().max(100).nullish(),
});

// Sin `bat` la placa no tiene batería conectada: se borra el último valor
const bateriaDe = (m: { bat?: number; mv?: number; carga?: boolean }) => ({
  bateria: m.bat ?? null,
  bateriaMv: m.bat !== undefined ? (m.mv ?? null) : null,
  cargando: m.bat !== undefined && m.carga === true,
});

// Procesa los mensajes de cada placa en orden (evita condiciones de carrera)
const colas = new Map<string, Promise<void>>();
function enCola(deviceId: string, tarea: () => Promise<void>) {
  const previa = colas.get(deviceId) ?? Promise.resolve();
  const siguiente = previa
    .then(tarea)
    .catch((err) => logger.error({ err, deviceId }, "Error procesando mensaje de placa"))
    .finally(() => {
      if (colas.get(deviceId) === siguiente) colas.delete(deviceId);
    });
  colas.set(deviceId, siguiente);
  return siguiente;
}

// ---------------------------------------------------------------------------
// Telemetría sin escribir de más: cada placa manda datos cada 60 s, pero la base se toca solo si algo
// cambió (%, cargando, señal) o cada 10 min (última conexión + una lectura del historial de batería).
// Con miles de placas son ~10 veces menos escrituras.
// ---------------------------------------------------------------------------
export const ESCRIBIR_CADA_MS = 10 * 60_000;
interface Foto {
  bateria: number | null;
  cargando: boolean;
  rssi: number | null;
  escrito: number; // última escritura en la base
  historial: number; // última lectura guardada en el historial
}
const fotos = new Map<string, Foto>();
// Último mensaje recibido de cada placa (para el watchdog, sin consultar la base)
const ultimoVisto = new Map<string, number>();
const arranque = Date.now();
// Motivo de la última desconexión que vio el broker (se guarda en el evento DISPOSITIVO_OFFLINE)
const motivos = new Map<string, string>();

const offlinePendientes = new Map<string, NodeJS.Timeout>();

function cancelarOffline(deviceId: string) {
  const t = offlinePendientes.get(deviceId);
  if (t) {
    clearTimeout(t);
    offlinePendientes.delete(deviceId);
  }
}

async function marcarOnline(deviceId: string, extra: Prisma.DispositivoUpdateInput = {}, emitir = false) {
  cancelarOffline(deviceId);
  ultimoVisto.set(deviceId, Date.now());
  const antes = await prisma.dispositivo.findUnique({ where: { deviceId } });
  if (!antes?.casaId) return null;
  const disp = await prisma.dispositivo.update({
    where: { deviceId },
    data: { ...extra, online: true, ultimaConexion: new Date() },
  });
  const previa = fotos.get(deviceId);
  fotos.set(deviceId, {
    bateria: disp.bateria,
    cargando: disp.cargando,
    rssi: disp.wifiRssi,
    escrito: Date.now(),
    historial: previa?.historial ?? 0,
  });
  if (!antes.online) await registrarConexion(disp, true);
  else if (emitir || disp.bateria !== antes.bateria || disp.cargando !== antes.cargando) await emitirEstadoCasa(disp.casaId);
  // También al desenchufar el cargador (con la pila ya baja el % no cambia, pero hay que avisar)
  if (disp.bateria !== antes.bateria || disp.cargando !== antes.cargando) await revisarBateria(disp);
  return disp;
}

/** Telemetría (cada 60 s): solo toca la base si cambió algo o pasaron 10 min. */
async function registrarTelemetria(deviceId: string, t: z.infer<typeof esquemaTelemetria>) {
  const ahora = Date.now();
  ultimoVisto.set(deviceId, ahora);
  cancelarOffline(deviceId);
  const datos = { ...(t.rssi !== undefined ? { wifiRssi: t.rssi } : {}), ...bateriaDe(t) };
  const f = fotos.get(deviceId);
  const cambio =
    !f ||
    f.bateria !== datos.bateria ||
    f.cargando !== datos.cargando ||
    (t.rssi !== undefined && (f.rssi === null || Math.abs(f.rssi - t.rssi) >= 10));
  if (!cambio && ahora - f!.escrito < ESCRIBIR_CADA_MS) return;

  const disp = await marcarOnline(deviceId, datos);
  if (!disp) return;
  // Historial: cada 10 min y al enchufar/desenchufar el cargador
  if (!f || ahora - f.historial >= ESCRIBIR_CADA_MS || f.cargando !== datos.cargando) {
    await prisma.lecturaBateria.create({
      data: { dispositivoId: disp.id, bateria: disp.bateria, mv: disp.bateriaMv, cargando: disp.cargando, rssi: disp.wifiRssi },
    });
    fotos.get(deviceId)!.historial = ahora;
  }
}

/** Texto del diagnóstico de la placa (firmware 2.2+) para el evento DISPOSITIVO_ONLINE. */
function textoDiag(d: NonNullable<z.infer<typeof esquemaState>["diag"]>): string | null {
  const partes: string[] = [];
  if (d.rr) partes.push(`reinicio: ${d.rr}`);
  if (d.cw) partes.push(`cortes WiFi: ${d.cw}${d.wifi ? ` (motivo ${d.wifi})` : ""}`);
  if (d.cm) partes.push(`cortes servidor: ${d.cm}`);
  if (d.up !== undefined) partes.push(`prendida hace ${Math.round(d.up / 60)} min`);
  if (d.ps) partes.push(`ahorro WiFi: ${d.ps}`);
  return partes.length ? partes.join(" · ").slice(0, 190) : null;
}

/** Guarda el diagnóstico en el evento de reconexión recién creado. */
async function guardarDiag(deviceId: string, texto: string) {
  const ev = await prisma.evento.findFirst({
    where: { dispositivo: { deviceId }, tipo: "DISPOSITIVO_ONLINE", fechaHora: { gte: new Date(Date.now() - 2 * 60_000) } },
    orderBy: { id: "desc" },
  });
  if (ev && !ev.valor) await prisma.evento.update({ where: { id: ev.id }, data: { valor: texto } });
  logger.info({ deviceId, diag: texto }, "Placa reconectada");
}

async function marcarOffline(deviceId: string) {
  fotos.delete(deviceId);
  ultimoVisto.delete(deviceId);
  const motivo = motivos.get(deviceId);
  motivos.delete(deviceId);
  const r = await prisma.dispositivo.updateMany({ where: { deviceId, online: true }, data: { online: false } });
  if (r.count === 0) return;
  const disp = await prisma.dispositivo.findUnique({ where: { deviceId } });
  if (disp) {
    logger.info({ deviceId, motivo }, "Placa offline");
    await registrarConexion(disp, false, motivo);
  }
}

/** Espera un margen antes de declarar offline (cortes breves de WiFi o reinicios). */
function programarOffline(deviceId: string, motivo?: string) {
  if (motivo) {
    motivos.set(deviceId, motivo);
    // El "offline" (LWT) pudo procesarse antes de que el broker cuente el motivo: se completa en el evento
    void enCola(deviceId, async () => {
      if (!motivos.has(deviceId)) return; // ya lo usó marcarOffline
      const ev = await prisma.evento.findFirst({
        where: { dispositivo: { deviceId }, tipo: "DISPOSITIVO_OFFLINE", valor: null, fechaHora: { gte: new Date(Date.now() - 60_000) } },
        orderBy: { id: "desc" },
      });
      if (ev) {
        await prisma.evento.update({ where: { id: ev.id }, data: { valor: motivo } });
        motivos.delete(deviceId);
      }
    });
  }
  if (offlinePendientes.has(deviceId)) return;
  const t = setTimeout(() => {
    offlinePendientes.delete(deviceId);
    if (placaConectada(deviceId)) return;
    enCola(deviceId, () => marcarOffline(deviceId));
  }, config.DEVICE_OFFLINE_GRACIA_SEG * 1000);
  t.unref?.();
  offlinePendientes.set(deviceId, t);
}

function parsear<T>(esquema: z.ZodType<T>, payload: Buffer, deviceId: string, tipo: string): T | null {
  try {
    const r = esquema.safeParse(JSON.parse(payload.toString("utf8")));
    if (r.success) return r.data;
  } catch {
    /* JSON inválido */
  }
  logger.warn({ deviceId, tipo }, "Mensaje MQTT inválido descartado");
  return null;
}

async function manejar(deviceId: string, tipo: TipoMensaje, payload: Buffer) {
  switch (tipo) {
    case "state": {
      const s = parsear(esquemaState, payload, deviceId, tipo);
      if (!s) return;
      if (!s.online) return programarOffline(deviceId);
      await marcarOnline(
        deviceId,
        {
          ...(s.puerta ? { puertaAbierta: s.puerta === "abierta" } : {}),
          ...(s.fw ? { firmwareVersion: s.fw } : {}),
          ...(s.ssid !== undefined ? { wifiSsid: s.ssid } : {}),
          ...(s.rssi !== undefined ? { wifiRssi: s.rssi } : {}),
          ...(s.ip ? { ip: s.ip } : {}),
          ...bateriaDe(s),
        },
        true,
      );
      const diag = s.diag ? textoDiag(s.diag) : null;
      if (diag) await guardarDiag(deviceId, diag);
      return;
    }
    case "event": {
      const e = parsear(esquemaEvento, payload, deviceId, tipo);
      if (!e) return;
      const disp = await marcarOnline(deviceId);
      if (!disp) return;
      await procesarEventoPuerta(disp, { abierta: e.tipo === "PUERTA_ABIERTA", seq: e.seq, ts: e.ts });
      return;
    }
    case "telemetry": {
      const t = parsear(esquemaTelemetria, payload, deviceId, tipo);
      if (!t) return;
      await registrarTelemetria(deviceId, t);
      return;
    }
    case "log":
      // Texto del monitor serial: no se guarda, solo se reenvía a los admins que miran
      reenviarLog(deviceId, payload.toString("utf8").slice(0, 4000));
      return;
    case "ack": {
      const a = parsear(esquemaAck, payload, deviceId, tipo);
      if (a) resolverAck(a.id, a.ok, a.error ?? null);
      return;
    }
  }
}

let watchdog: NodeJS.Timeout | null = null;

export function iniciarManejadoresMqtt() {
  alRecibirMensaje((deviceId, tipo, payload) => {
    if (tipo === "ack" || tipo === "log") {
      // Los ACK no esperan la cola (alguien espera la respuesta), ni el monitor (no toca la base)
      void manejar(deviceId, tipo, payload);
      return;
    }
    void enCola(deviceId, () => manejar(deviceId, tipo, payload));
  });

  alCambiarConexion((deviceId, conectado, motivo) => {
    if (conectado) void enCola(deviceId, async () => void (await marcarOnline(deviceId)));
    else programarOffline(deviceId, motivo);
  });

  // Cada minuto: placas marcadas online que ya no están conectadas al broker (respaldo) y
  // avisos/recordatorios de las que siguen sin conexión
  watchdog = setInterval(async () => {
    try {
      const limite = Date.now() - config.DEVICE_OFFLINE_SEG * 1000;
      const online = await prisma.dispositivo.findMany({ where: { online: true }, select: { deviceId: true, ultimaConexion: true } });
      for (const d of online) {
        if (placaConectada(d.deviceId)) continue;
        // Recién arrancado el servidor las placas tardan unos segundos en reconectarse
        const visto = Math.max(ultimoVisto.get(d.deviceId) ?? 0, d.ultimaConexion?.getTime() ?? 0, arranque);
        if (visto < limite) void enCola(d.deviceId, () => marcarOffline(d.deviceId));
      }
      await revisarDesconectadas();
    } catch (err) {
      logger.error({ err }, "Error en watchdog de placas");
    }
  }, 60_000);
  watchdog.unref?.();
}

export async function detenerManejadoresMqtt() {
  if (watchdog) clearInterval(watchdog);
  offlinePendientes.forEach((t) => clearTimeout(t));
  offlinePendientes.clear();
  await Promise.all(colas.values());
  _olvidarFotos();
}

/** Para tests (la base se borra entre tests): olvida lo que se sabía de cada placa. */
export function _olvidarFotos() {
  fotos.clear();
  ultimoVisto.clear();
  motivos.clear();
}

/** Para tests: procesa un mensaje como si viniera del broker y espera a que termine. */
export function _procesarMensaje(deviceId: string, tipo: TipoMensaje, payload: object) {
  return enCola(deviceId, () => manejar(deviceId, tipo, Buffer.from(JSON.stringify(payload))));
}

/** Para tests: espera a que se procesen los mensajes y los "offline" pendientes (sin tiempos fijos). */
export async function _colasVacias() {
  for (;;) {
    await new Promise((r) => setTimeout(r, 5));
    if (offlinePendientes.size) continue;
    if (!colas.size) return;
    await Promise.all([...colas.values()]);
  }
}
