import { Camara } from "@prisma/client";
import { prisma } from "../../core/prisma";
import { logger } from "../../core/logger";
import { descifrar, tokenAleatorio } from "../../core/cripto";
import { HttpError, noEncontrado, prohibido } from "../../core/errores";
import { UsuarioToken } from "../../core/auth/tokens";
import { verificarAccesoCasa } from "../../core/auth/acceso";
import { ClienteOnvif, ErrorOnvif } from "./onvif";
import { ClienteDvrip, ErrorDvrip } from "./dvrip";
import { leerSenal, NO_INFORMA, type SenalCamara } from "./wifi";
import { armarUrlRtsp, Calidad, esDvrip, marcaDe } from "./marcas";
import { fotoStream, go2rtcConfigurado, nombreStream, probarRtsp, registrarStream, borrarStream } from "./go2rtc";
import { abrirDeNube } from "./grabacionesNube";
import { AjustesCamara, cambiarAjustes, leerAjustes, Luz, SIN_AJUSTES } from "./ajustes";
import { empezarAMirar } from "./uso";
import {
  aMs,
  Archivo,
  archivosDelDia,
  aTexto,
  Cuadro,
  diasDelMes,
  juntarTramos,
  Memoria,
  memoriaDe,
  ReproductorGrabacion,
  SalidaVideo,
  vaciarTarjeta,
} from "./grabaciones";

/** Lo mínimo para conectarse a una cámara (sirve también para probar una que todavía no se guardó). */
export interface ConfigCamara {
  id?: number;
  marca: string;
  ipLocal: string;
  puertoRtsp: number;
  puertoOnvif: number | null;
  puertoRtspExterno: number | null;
  puertoOnvifExterno: number | null;
  usuario: string;
  password: string;
  rutaRtsp: string | null;
  calidad: Calidad;
}

export function configDe(c: Camara): ConfigCamara {
  let password = "";
  if (c.passwordEnc) {
    try {
      password = descifrar(c.passwordEnc);
    } catch {
      logger.error({ camaraId: c.id }, "No se pudo descifrar la clave de la cámara (¿cambió DEVICE_SECRET_KEY?)");
    }
  }
  return {
    id: c.id,
    marca: c.marca,
    ipLocal: c.ipLocal,
    puertoRtsp: c.puertoRtsp,
    puertoOnvif: c.puertoOnvif,
    puertoRtspExterno: c.puertoRtspExterno,
    puertoOnvifExterno: c.puertoOnvifExterno,
    usuario: c.usuario,
    password,
    rutaRtsp: c.rutaRtsp,
    calidad: c.calidad === "BAJA" ? "BAJA" : "ALTA",
  };
}

// ---------------------------------------------------------------------------
// A dónde conectarse
// ---------------------------------------------------------------------------
export type OrigenDireccion = "manual" | "placa" | "local";

export interface DireccionCasa {
  host: string;
  origen: Exclude<OrigenDireccion, "local">;
}

/**
 * Dirección pública de la casa: la que cargó el admin (DDNS o IP fija) o, si no hay, la IP desde la que se
 * conectó la placa por última vez. null = no se conoce (se usa la IP local: servidor en la misma red).
 */
const direcciones = new Map<number, { dir: DireccionCasa | null; en: number }>();
const DIRECCION_VIGENCIA_MS = 30_000;

/** Al cambiar la dirección a mano en el panel. */
export function olvidarDireccionCasa(casaId: number) {
  direcciones.delete(casaId);
}

export async function direccionCasa(casaId: number): Promise<DireccionCasa | null> {
  const guardada = direcciones.get(casaId);
  if (guardada && Date.now() - guardada.en < DIRECCION_VIGENCIA_MS) return guardada.dir;
  const dir = await buscarDireccionCasa(casaId);
  direcciones.set(casaId, { dir, en: Date.now() });
  return dir;
}

async function buscarDireccionCasa(casaId: number): Promise<DireccionCasa | null> {
  const casa = await prisma.casa.findUnique({ where: { id: casaId }, select: { direccionPublica: true } });
  if (casa?.direccionPublica) return { host: casa.direccionPublica, origen: "manual" };
  const placa = await prisma.dispositivo.findFirst({
    where: { casaId, ipPublica: { not: null } },
    orderBy: [{ online: "desc" }, { ultimaConexion: { sort: "desc", nulls: "last" } }],
    select: { ipPublica: true },
  });
  return placa?.ipPublica ? { host: placa.ipPublica, origen: "placa" } : null;
}

export interface Destino {
  host: string;
  puertoRtsp: number;
  puertoOnvif: number | null;
  origen: OrigenDireccion;
}

/** Desde internet se usan los puertos abiertos en el router; en la misma red, los de la cámara. */
export function destinoDe(c: ConfigCamara, dir: DireccionCasa | null): Destino {
  if (!dir) return { host: c.ipLocal, puertoRtsp: c.puertoRtsp, puertoOnvif: c.puertoOnvif, origen: "local" };
  return {
    host: dir.host,
    puertoRtsp: c.puertoRtspExterno ?? c.puertoRtsp,
    puertoOnvif: c.puertoOnvif === null ? null : (c.puertoOnvifExterno ?? c.puertoOnvif),
    origen: dir.origen,
  };
}

// ---------------------------------------------------------------------------
// ONVIF: un cliente por cámara (guarda la hora y las direcciones de la cámara)
// ---------------------------------------------------------------------------
const clientes = new Map<number, { clave: string; cliente: ClienteOnvif }>();

function clienteOnvif(c: ConfigCamara, d: Destino): ClienteOnvif {
  if (d.puertoOnvif === null) throw new HttpError(400, "sin_onvif", "Esta cámara no tiene control de giro configurado");
  const opciones = { host: d.host, puerto: d.puertoOnvif, usuario: c.usuario, password: c.password };
  if (!c.id) return new ClienteOnvif(opciones);
  const clave = JSON.stringify(opciones);
  const previo = clientes.get(c.id);
  if (previo?.clave === clave) return previo.cliente;
  const cliente = new ClienteOnvif(opciones);
  clientes.set(c.id, { clave, cliente });
  return cliente;
}

// Protocolo propio de ICSee (puerto 34567): una conexión por cámara que queda abierta un rato
const clientesDvrip = new Map<number, { clave: string; cliente: ClienteDvrip }>();

function clienteDvrip(c: ConfigCamara, d: Destino): ClienteDvrip {
  const opciones = { host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password };
  if (!c.id) return new ClienteDvrip({ ...opciones, inactividadMs: 5000 });
  const clave = JSON.stringify(opciones);
  const previo = clientesDvrip.get(c.id);
  if (previo?.clave === clave) return previo.cliente;
  previo?.cliente.cerrar();
  const cliente = new ClienteDvrip(opciones);
  clientesDvrip.set(c.id, { clave, cliente });
  return cliente;
}

/** Errores de ONVIF o del protocolo ICSee como errores de la API con un mensaje para la app. */
export function errorHttpOnvif(err: unknown): unknown {
  if (!(err instanceof ErrorOnvif) && !(err instanceof ErrorDvrip)) return err;
  const status = err.codigo === "sin_conexion" ? 504 : err.codigo === "sin_ptz" ? 400 : 502;
  return new HttpError(status, `camara_${err.codigo}`, err.message);
}

async function conOnvif<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw errorHttpOnvif(err);
  }
}

// ---------------------------------------------------------------------------
// Video
// ---------------------------------------------------------------------------
const rutasOnvif = new Map<string, string>();

/** Dirección (RTSP o dvrip://) con la que go2rtc trae el video. */
export async function urlVideo(c: ConfigCamara, d: Destino): Promise<string> {
  const m = marcaDe(c.marca);
  let ruta = c.rutaRtsp;
  if (!ruta && !m.ruta && m.protocolo === "rtsp") {
    // Marca sin ruta conocida: se la pedimos a la cámara por ONVIF (una vez)
    const clave = `${c.id ?? "nueva"}|${d.host}|${d.puertoOnvif}|${c.calidad}|${c.usuario}`;
    ruta = rutasOnvif.get(clave) ?? null;
    if (!ruta) {
      if (d.puertoOnvif === null) {
        throw new HttpError(400, "sin_ruta", "Falta la ruta del video: escribila en la configuración de la cámara");
      }
      ruta = await conOnvif(() => clienteOnvif(c, d).direccionVideo(c.calidad === "BAJA" ? 1 : 0));
      rutasOnvif.set(clave, ruta);
    }
  }
  return armarUrlRtsp({ marca: c.marca, host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, calidad: c.calidad, ruta });
}

/** Deja la cámara registrada en go2rtc con la dirección actual (si cambió la IP de la casa, se actualiza). */
export async function asegurarStream(camara: Camara): Promise<string> {
  const c = configDe(camara);
  const d = destinoDe(c, await direccionCasa(camara.casaId));
  const nombre = nombreStream(camara.id);
  await registrarStream(nombre, await urlVideo(c, d));
  return nombre;
}

const fotos = new Map<number, { datos: Buffer; en: number }>();
const fotosEnCurso = new Map<number, Promise<Buffer>>();
const FOTO_VIGENCIA_MS = 15_000;

/** Foto actual (para la lista). Se guarda 15 s para no pedirle una a la cámara por cada persona. */
export async function fotoCamara(camara: Camara): Promise<Buffer> {
  const guardada = fotos.get(camara.id);
  if (guardada && Date.now() - guardada.en < FOTO_VIGENCIA_MS) return guardada.datos;
  let enCurso = fotosEnCurso.get(camara.id);
  if (!enCurso) {
    enCurso = (async () => {
      const datos = await fotoStream(await asegurarStream(camara));
      fotos.set(camara.id, { datos, en: Date.now() });
      return datos;
    })().finally(() => fotosEnCurso.delete(camara.id));
    fotosEnCurso.set(camara.id, enCurso);
  }
  return enCurso;
}

function olvidarGrabaciones(camaraId: number) {
  for (const m of [archivosPorDia, diasPorMes]) for (const k of m.keys()) if (k.startsWith(`${camaraId}|`)) m.delete(k);
}

/** Al cambiar o borrar una cámara: se olvida todo lo guardado de ella. */
export async function olvidarCamara(camaraId: number, borrarDeGo2rtc = false) {
  clientes.delete(camaraId);
  clientesDvrip.get(camaraId)?.cliente.cerrar();
  clientesDvrip.delete(camaraId);
  fotos.delete(camaraId);
  senales.delete(camaraId);
  olvidarGrabaciones(camaraId);
  for (const k of rutasOnvif.keys()) if (k.startsWith(`${camaraId}|`)) rutasOnvif.delete(k);
  if (borrarDeGo2rtc) await borrarStream(nombreStream(camaraId));
}

// ---------------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------------
/**
 * Ven las cámaras: el admin, los miembros de la casa y la guardia de su barrio solo si el admin lo habilitó.
 * Una cámara de otra casa "no existe".
 */
export async function verificarAccesoCamaras(u: UsuarioToken, casaId: number, guardiaVe?: boolean) {
  await verificarAccesoCasa(u, casaId);
  if (u.rol !== "GUARDIA") return;
  const habilitado =
    guardiaVe ?? (await prisma.casa.findUnique({ where: { id: casaId }, select: { guardiaVeCamaras: true } }))?.guardiaVeCamaras;
  if (!habilitado) throw prohibido("El administrador no habilitó las cámaras de esta casa para la guardia");
}

export async function camaraVisible(u: UsuarioToken, camaraId: number): Promise<Camara> {
  const camara = await prisma.camara.findUnique({ where: { id: camaraId }, include: { casa: { select: { guardiaVeCamaras: true } } } });
  if (!camara || (!camara.activa && u.rol !== "ADMIN")) throw noEncontrado("Cámara no encontrada");
  try {
    await verificarAccesoCamaras(u, camara.casaId, camara.casa.guardiaVeCamaras);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw noEncontrado("Cámara no encontrada");
    throw err;
  }
  const { casa: _casa, ...resto } = camara;
  return resto;
}

// ---------------------------------------------------------------------------
// Pases para ver el video: duran 60 s y sirven una sola vez (la app abre el WebSocket con él)
// ---------------------------------------------------------------------------
const PASE_SEG = 60;
interface PaseVideo {
  camaraId: number;
  usuarioId: number;
  /** false = se manda solo la imagen */
  conSonido: boolean;
}
const pases = new Map<string, PaseVideo & { vence: number }>();

export function crearPase(camaraId: number, usuarioId: number, conSonido: boolean): { pase: string; venceEn: string } {
  const ahora = Date.now();
  for (const [k, v] of pases) if (v.vence < ahora) pases.delete(k);
  const pase = tokenAleatorio(24);
  const vence = ahora + PASE_SEG * 1000;
  pases.set(pase, { camaraId, usuarioId, conSonido, vence });
  return { pase, venceEn: new Date(vence).toISOString() };
}

export function usarPase(pase: string): PaseVideo | null {
  const p = pases.get(pase);
  pases.delete(pase);
  if (!p || p.vence < Date.now()) return null;
  return { camaraId: p.camaraId, usuarioId: p.usuarioId, conSonido: p.conSonido };
}

// ---------------------------------------------------------------------------
// Grabaciones de la tarjeta SD (solo cámaras ICSee por el 34567)
// ---------------------------------------------------------------------------
const ARCHIVOS_VIGENCIA_MS = 60_000;
const archivosPorDia = new Map<string, { archivos: Archivo[]; en: number }>();

export async function conexionGrabaciones(camara: Camara) {
  if (!esDvrip(camara.marca)) {
    throw new HttpError(400, "sin_grabaciones", "Esta cámara no permite ver las grabaciones de su tarjeta desde la app");
  }
  const c = configDe(camara);
  return { c, d: destinoDe(c, await direccionCasa(camara.casaId)) };
}

async function archivosGrabados(camara: Camara, fecha: string): Promise<Archivo[]> {
  const ahora = Date.now();
  for (const [k, v] of archivosPorDia) if (ahora - v.en > ARCHIVOS_VIGENCIA_MS) archivosPorDia.delete(k);
  const clave = `${camara.id}|${fecha}`;
  const guardado = archivosPorDia.get(clave);
  if (guardado) return guardado.archivos;
  const { c, d } = await conexionGrabaciones(camara);
  const archivos = await conOnvif(() => archivosDelDia(clienteDvrip(c, d), fecha));
  archivosPorDia.set(clave, { archivos, en: Date.now() });
  return archivos;
}

/** Qué hay grabado un día y cómo está la tarjeta. */
export async function grabacionesDelDia(camara: Camara, fecha: string) {
  const { c, d } = await conexionGrabaciones(camara);
  const memoria = await conOnvif(() => memoriaDe(clienteDvrip(c, d)));
  return { fecha, memoria, tramos: memoria ? juntarTramos(await archivosGrabados(camara, fecha)) : [] };
}

const DIAS_VIGENCIA_MS = 5 * 60_000;
const diasPorMes = new Map<string, { dias: string[]; en: number }>();

/** Días del mes con grabaciones, para marcarlos en el calendario. */
export async function diasConGrabaciones(camara: Camara, mes: string): Promise<string[]> {
  const ahora = Date.now();
  for (const [k, v] of diasPorMes) if (ahora - v.en > DIAS_VIGENCIA_MS) diasPorMes.delete(k);
  const clave = `${camara.id}|${mes}`;
  const guardado = diasPorMes.get(clave);
  if (guardado) return guardado.dias;
  const { c, d } = await conexionGrabaciones(camara);
  const dias = await conOnvif(() => diasDelMes(clienteDvrip(c, d), mes));
  diasPorMes.set(clave, { dias, en: Date.now() });
  return dias;
}

export type OrigenGrabacion = "INTERNA" | "EXTERNA";

export interface PedidoGrabacion {
  camara: Camara;
  origen: OrigenGrabacion;
  desde: string;
  hasta: string;
}

/** Lo que reproduce una grabación, venga de la tarjeta o de la nube. */
export interface Reproductor {
  /** Termina cuando se pasó todo (o al llamar a cerrar) */
  reproducir(): Promise<void>;
  pausar(pausa: boolean): void;
  cerrar(): void;
}

/** Prepara la reproducción (el video sale por `alSalir`). */
export async function abrirGrabacion(p: PedidoGrabacion, alSalir: (s: SalidaVideo) => void): Promise<Reproductor> {
  if (p.origen === "EXTERNA") return abrirDeNube(p.camara.id, p.desde, p.hasta, { alSalir });
  const { c, d } = await conexionGrabaciones(p.camara);
  const archivos = await archivosGrabados(p.camara, p.desde.slice(0, 10));
  return new ReproductorGrabacion({
    conexion: { host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, timeoutMs: 10_000 },
    archivos,
    desde: p.desde,
    hasta: p.hasta,
    alSalir,
  });
}

// Las cámaras mandan una imagen completa cada unos 4 s: se arranca un poco antes para no perder el principio
const MARGEN_INICIO_MS = 4000;

/** Igual que `abrirGrabacion`, pero entrega los cuadros sin convertir (para armar un archivo). null = no hay nada. */
export async function abrirCuadros(p: PedidoGrabacion, alCuadro: (c: Cuadro) => void): Promise<Reproductor | null> {
  const desde = aTexto(aMs(p.desde) - MARGEN_INICIO_MS);
  if (p.origen === "EXTERNA") return abrirDeNube(p.camara.id, desde, p.hasta, { alCuadro });
  const { c, d } = await conexionGrabaciones(p.camara);
  const archivos = (await archivosGrabados(p.camara, p.desde.slice(0, 10))).filter((a) => a.hasta > p.desde && a.desde < p.hasta);
  if (!archivos.length) return null;
  let empezo = false;
  return new ReproductorGrabacion({
    conexion: { host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, timeoutMs: 10_000 },
    archivos,
    // La cámara puede empezar en la imagen anterior o en la siguiente a la pedida: se pide antes y se recorta acá
    desde: aTexto(aMs(desde) - MARGEN_INICIO_MS),
    hasta: p.hasta,
    estricto: true,
    alCuadro: (q) => {
      empezo ||= q.tipo === "completo" && q.momento >= desde;
      if (empezo) alCuadro(q);
    },
  });
}

const VACIAR_TIMEOUT_MS = 45_000;

/** Borra todas las grabaciones de la tarjeta de una cámara. Devuelve cómo quedó. */
export async function vaciarMemoriaInterna(camara: Camara): Promise<Memoria | null> {
  const { c, d } = await conexionGrabaciones(camara);
  const cliente = new ClienteDvrip({ host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, timeoutMs: VACIAR_TIMEOUT_MS });
  // Mientras se vacía no se copia nada a la memoria externa
  const terminar = empezarAMirar(camara.id);
  try {
    return await conOnvif(async () => {
      if (!(await memoriaDe(cliente))) throw new HttpError(400, "sin_tarjeta", "La cámara no tiene tarjeta de memoria o no la reconoce");
      await vaciarTarjeta(cliente);
      logger.info({ camaraId: camara.id }, "Cámara: tarjeta vaciada");
      return memoriaDe(cliente);
    });
  } finally {
    terminar();
    cliente.cerrar();
    olvidarGrabaciones(camara.id);
  }
}

const pasesGrabacion = new Map<string, PedidoGrabacion & { usuarioId: number; vence: number }>();

export function crearPaseGrabacion(pedido: PedidoGrabacion, usuarioId: number): { pase: string; venceEn: string } {
  const ahora = Date.now();
  for (const [k, v] of pasesGrabacion) if (v.vence < ahora) pasesGrabacion.delete(k);
  const pase = tokenAleatorio(24);
  const vence = ahora + PASE_SEG * 1000;
  pasesGrabacion.set(pase, { ...pedido, usuarioId, vence });
  return { pase, venceEn: new Date(vence).toISOString() };
}

export function usarPaseGrabacion(pase: string): (PedidoGrabacion & { usuarioId: number }) | null {
  const p = pasesGrabacion.get(pase);
  pasesGrabacion.delete(pase);
  return p && p.vence >= Date.now() ? p : null;
}

// ---------------------------------------------------------------------------
// Giro y zoom
// ---------------------------------------------------------------------------
export type AccionPtz =
  | { accion: "mover"; x: number; y: number; zoom: number }
  | { accion: "detener" }
  | { accion: "ir"; posicion: number }
  | { accion: "guardar"; posicion: number };

// Freno de seguridad: la app repite "mover" cada ~1 s mientras se mantiene apretado. Si deja de llegar
// (se cortó internet o se cerró la app), la cámara se frena sola.
const FRENO_MS = 2500;
const frenos = new Map<number, NodeJS.Timeout>();

const nombrePosicion = (n: number) => `GuardiEl ${n}`;
const sinPosicion = (n: number) => new HttpError(404, "sin_posicion", `La posición ${n} todavía no está guardada`);

/** Lo que sabe hacer el control de giro, sea por ONVIF o por el protocolo propio de ICSee. */
interface ControlGiro {
  mover(x: number, y: number, zoom: number): Promise<void>;
  detener(): Promise<void>;
  irA(n: number): Promise<void>;
  guardar(n: number): Promise<void>;
  /** null = la cámara no informa cuáles hay guardadas */
  guardadas(): Promise<number[] | null>;
}

function controlDvrip(cliente: ClienteDvrip): ControlGiro {
  return {
    mover: (x, y, zoom) => cliente.mover(x, y, zoom),
    detener: () => cliente.detener(),
    irA: async (n) => {
      // La cámara contesta "bien" aunque la posición no exista: se revisa antes
      const hay = await cliente.posiciones();
      if (hay && !hay.includes(n)) throw sinPosicion(n);
      await cliente.irAPosicion(n);
    },
    guardar: async (n) => {
      await cliente.guardarPosicion(n);
      const hay = await cliente.posiciones();
      if (hay && !hay.includes(n)) throw new HttpError(502, "posicion_no_guardada", "La cámara no lo confirmó. Probá de nuevo.");
    },
    // La app lo pide al abrir el visor: de paso queda lista la sesión con la cámara
    guardadas: async () => (await cliente.posiciones())?.filter((n) => n >= 1 && n <= 8) ?? null,
  };
}

function controlOnvif(cliente: ClienteOnvif): ControlGiro {
  const buscar = async (n: number) => (await cliente.presets()).find((x) => x.nombre === nombrePosicion(n));
  return {
    mover: (x, y, zoom) => cliente.mover(x, y, zoom, 2),
    detener: () => cliente.detener(),
    irA: async (n) => {
      const p = await buscar(n);
      if (!p) throw sinPosicion(n);
      await cliente.irAPreset(p.token);
    },
    guardar: async (n) => {
      await cliente.guardarPreset(nombrePosicion(n), (await buscar(n))?.token);
    },
    guardadas: async () =>
      (await cliente.presets())
        .map((p) => /^GuardiEl (\d)$/.exec(p.nombre ?? "")?.[1])
        .filter((n): n is string => !!n)
        .map(Number)
        .sort((a, b) => a - b),
  };
}

async function controlDe(camara: Camara): Promise<ControlGiro> {
  if (!camara.tienePtz) throw new HttpError(400, "sin_ptz", "Esta cámara no se puede girar");
  const c = configDe(camara);
  const d = destinoDe(c, await direccionCasa(camara.casaId));
  return esDvrip(c.marca) ? controlDvrip(clienteDvrip(c, d)) : controlOnvif(clienteOnvif(c, d));
}

export async function controlarCamara(camara: Camara, a: AccionPtz): Promise<void> {
  const control = await controlDe(camara);
  const frenoPrevio = frenos.get(camara.id);
  if (frenoPrevio) clearTimeout(frenoPrevio);
  frenos.delete(camara.id);

  await conOnvif(async () => {
    switch (a.accion) {
      case "mover": {
        await control.mover(a.x, a.y, a.zoom);
        frenos.set(
          camara.id,
          setTimeout(() => {
            frenos.delete(camara.id);
            control.detener().catch((err) => logger.warn({ err: String(err), camaraId: camara.id }, "Cámara: no se pudo frenar"));
          }, FRENO_MS),
        );
        return;
      }
      case "detener":
        return control.detener();
      case "ir":
        return control.irA(a.posicion);
      case "guardar":
        return control.guardar(a.posicion);
    }
  });
}

/** Posiciones guardadas (1 a 8) de una cámara. null = la cámara no lo informa. */
export async function posicionesGuardadas(camara: Camara): Promise<number[] | null> {
  if (!camara.tienePtz) return [];
  const control = await controlDe(camara);
  return conOnvif(() => control.guardadas());
}

// ---------------------------------------------------------------------------
// Detección de movimiento y luz
// ---------------------------------------------------------------------------
/** Sin `cambios`, solo lee. Las marcas que no son ICSee por el 34567 no lo permiten. */
export async function ajustesCamara(camara: Camara, cambios?: { movimiento?: boolean; luz?: Luz }): Promise<AjustesCamara> {
  if (!esDvrip(camara.marca)) {
    if (cambios) throw new HttpError(400, "sin_ajustes", "Esta cámara no permite cambiar eso desde la app");
    return SIN_AJUSTES;
  }
  const c = configDe(camara);
  const cliente = clienteDvrip(c, destinoDe(c, await direccionCasa(camara.casaId)));
  return conOnvif(() => (cambios ? cambiarAjustes(cliente, cambios) : leerAjustes(cliente)));
}

// ---------------------------------------------------------------------------
// Señal WiFi
// ---------------------------------------------------------------------------
// Si varios miran la misma cámara se le pregunta una sola vez: así las consultas no se amontonan delante del giro
const SENAL_MS = 5_000;
const senales = new Map<number, { hasta: number; pedido: Promise<SenalCamara> }>();

export async function senalCamara(camara: Camara): Promise<SenalCamara> {
  if (!esDvrip(camara.marca)) return NO_INFORMA;
  const previa = senales.get(camara.id);
  if (previa && previa.hasta > Date.now()) return previa.pedido;
  const c = configDe(camara);
  const pedido = conOnvif(async () => leerSenal(clienteDvrip(c, destinoDe(c, await direccionCasa(camara.casaId)))));
  // Mientras no contesta se espera la misma respuesta; después vale unos segundos
  const entrada = { hasta: Infinity, pedido };
  senales.set(camara.id, entrada);
  try {
    return await pedido;
  } finally {
    entrada.hasta = Date.now() + SENAL_MS;
  }
}

// ---------------------------------------------------------------------------
// Probar conexión (panel admin)
// ---------------------------------------------------------------------------
export interface ResultadoPrueba {
  destino: Destino;
  video: { ok: boolean; mensaje: string };
  imagen: { ok: boolean; mensaje: string } | null;
  control: { ok: boolean; mensaje: string; fabricante?: string | null; modelo?: string | null; ptz?: boolean } | null;
}

export async function probarCamara(c: ConfigCamara, casaId: number): Promise<ResultadoPrueba> {
  const d = destinoDe(c, await direccionCasa(casaId));
  if (esDvrip(c.marca)) return probarDvrip(c, d);

  const [video, control] = await Promise.all([
    probarRtsp(d.host, d.puertoRtsp),
    d.puertoOnvif === null
      ? Promise.resolve(null)
      : new ClienteOnvif({ host: d.host, puerto: d.puertoOnvif, usuario: c.usuario, password: c.password })
          .info()
          .then((i) => ({
            ok: true,
            mensaje: i.ptz ? "Control conectado: la cámara gira" : "Control conectado (esta cámara no gira)",
            ...i,
          }))
          .catch((err: unknown) => ({ ok: false, mensaje: err instanceof Error ? err.message : "Error con el control de la cámara" })),
  ]);

  // Con go2rtc se prueba de verdad: usuario, clave y que llegue una imagen
  let imagen: ResultadoPrueba["imagen"] = null;
  if (video.ok && go2rtcConfigurado()) {
    const nombre = `prueba_${tokenAleatorio(6)}`;
    try {
      await registrarStream(nombre, await urlVideo({ ...c, id: undefined }, d), true);
      await fotoStream(nombre, 15_000);
      imagen = { ok: true, mensaje: "Llega imagen de la cámara" };
    } catch (err) {
      const e = errorHttpOnvif(err);
      imagen = {
        ok: false,
        mensaje:
          e instanceof HttpError && e.codigo !== "sin_imagen"
            ? e.message
            : "No llegó imagen: revisá el usuario y la contraseña (o la ruta del video)",
      };
    } finally {
      await borrarStream(nombre);
    }
  }
  return { destino: d, video, imagen, control };
}

/** Imagen real por go2rtc (prueba usuario, clave y que el video llegue). null si go2rtc no está configurado. */
async function probarImagen(c: ConfigCamara, d: Destino): Promise<ResultadoPrueba["imagen"]> {
  if (!go2rtcConfigurado()) return null;
  const nombre = `prueba_${tokenAleatorio(6)}`;
  try {
    await registrarStream(nombre, await urlVideo({ ...c, id: undefined }, d), true);
    await fotoStream(nombre, 15_000);
    return { ok: true, mensaje: "Llega imagen de la cámara" };
  } catch (err) {
    const e = errorHttpOnvif(err);
    return {
      ok: false,
      mensaje:
        e instanceof HttpError && e.codigo !== "sin_imagen" ? e.message : "No llegó imagen: revisá el usuario y la contraseña",
    };
  } finally {
    await borrarStream(nombre);
  }
}

/** ICSee por el 34567: el mismo puerto sirve para el video y el giro; el inicio de sesión prueba las dos cosas. */
async function probarDvrip(c: ConfigCamara, d: Destino): Promise<ResultadoPrueba> {
  const cliente = new ClienteDvrip({ host: d.host, puerto: d.puertoRtsp, usuario: c.usuario, password: c.password, inactividadMs: 2000 });
  let video: ResultadoPrueba["video"];
  let control: ResultadoPrueba["control"];
  try {
    const i = await cliente.info();
    video = { ok: true, mensaje: "La cámara responde y aceptó el usuario y la contraseña" };
    control = { ok: true, mensaje: "Control conectado (giro por el protocolo de ICSee)", ...i, ptz: true };
  } catch (err) {
    const sinConexion = err instanceof ErrorDvrip && err.codigo === "sin_conexion";
    const mensaje = err instanceof Error ? err.message : "Error con la cámara";
    video = sinConexion ? { ok: false, mensaje } : { ok: true, mensaje: "La cámara responde" };
    control = { ok: false, mensaje };
  } finally {
    cliente.cerrar();
  }
  const imagen = video.ok && control.ok ? await probarImagen(c, d) : null;
  return { destino: d, video, imagen, control };
}
