import net from "net";
import { config } from "../../core/config";
import { HttpError } from "../../core/errores";

/**
 * go2rtc (https://github.com/AlexxIT/go2rtc) toma el video RTSP de la cámara y lo entrega en un formato que el
 * celular reproduce (fMP4 por WebSocket). Es INTERNO: solo el backend le habla. La app recibe el video a través
 * del backend (ver video.ws.ts), así nunca ve la IP ni la clave de la cámara.
 */

export const go2rtcConfigurado = () => !!config.GO2RTC_URL;

const base = () => {
  if (!config.GO2RTC_URL) {
    throw new HttpError(503, "video_no_configurado", "El video de las cámaras todavía no está configurado en el servidor");
  }
  return config.GO2RTC_URL.replace(/\/+$/, "");
};

export const nombreStream = (camaraId: number) => `cam${camaraId}`;

export function urlWsGo2rtc(nombre: string): string {
  return `${base().replace(/^http/i, "ws")}/api/ws?src=${encodeURIComponent(nombre)}`;
}

const sinServidor = () => new HttpError(503, "go2rtc_caido", "El servidor de video no responde. Probá de nuevo en un rato.");

// Lo último que se registró de cada stream (para no reemplazarlo en cada pedido y cortar a quien ya está mirando)
const registrados = new Map<string, { src: string; en: number }>();
const VIGENCIA_MS = 10 * 60_000;

/** Crea o actualiza el stream en go2rtc. */
export async function registrarStream(nombre: string, src: string, forzar = false): Promise<void> {
  const previo = registrados.get(nombre);
  if (!forzar && previo && previo.src === src && Date.now() - previo.en < VIGENCIA_MS) return;
  let r: Response;
  try {
    r = await fetch(`${base()}/api/streams?name=${encodeURIComponent(nombre)}&src=${encodeURIComponent(src)}`, {
      method: "PUT",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw sinServidor();
  }
  if (!r.ok) throw new HttpError(502, "go2rtc_error", "El servidor de video no aceptó la cámara");
  registrados.set(nombre, { src, en: Date.now() });
}

export async function borrarStream(nombre: string): Promise<void> {
  registrados.delete(nombre);
  if (!go2rtcConfigurado()) return;
  try {
    await fetch(`${base()}/api/streams?src=${encodeURIComponent(nombre)}`, { method: "DELETE", signal: AbortSignal.timeout(5000) });
  } catch {
    // Si go2rtc no está, no hay nada que borrar
  }
}

/** Una foto (JPEG) del video. go2rtc la saca con ffmpeg: tarda 1 a 5 s porque espera un cuadro completo. */
export async function fotoStream(nombre: string, timeoutMs = 12_000): Promise<Buffer> {
  let r: Response;
  try {
    r = await fetch(`${base()}/api/frame.jpeg?src=${encodeURIComponent(nombre)}`, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new HttpError(504, "sin_imagen", "La cámara no mandó imagen a tiempo");
  }
  const datos = Buffer.from(await r.arrayBuffer());
  if (!r.ok || datos.length < 100) throw new HttpError(502, "sin_imagen", "No se pudo obtener imagen de la cámara");
  return datos;
}

const nombreFotos = (camaraId: number) => `vig${camaraId}`;
const INICIO_JPEG = Buffer.from([0xff, 0xd8]);
const FIN_JPEG = Buffer.from([0xff, 0xd9]);
const MAX_FOTO_BYTES = 4 * 1024 * 1024;

/**
 * Las imágenes de la cámara una detrás de otra (JPEG), para vigilarla. Mucho más rápido que pedir fotos sueltas, que
 * esperan hasta 4 s a un cuadro completo. Termina cuando se corta o se aborta.
 */
export async function* fotosContinuas(camaraId: number, signal: AbortSignal): AsyncGenerator<Buffer> {
  const nombre = nombreFotos(camaraId);
  await registrarStream(nombre, `ffmpeg:${nombreStream(camaraId)}#video=mjpeg`);
  const r = await fetch(`${base()}/api/stream.mjpeg?src=${nombre}`, { signal });
  if (!r.ok || !r.body) throw new Error(`go2rtc respondió ${r.status}`);
  let pendiente: Buffer = Buffer.alloc(0);
  for await (const trozo of r.body as unknown as AsyncIterable<Uint8Array>) {
    pendiente = Buffer.concat([pendiente, trozo]);
    for (;;) {
      const a = pendiente.indexOf(INICIO_JPEG);
      const b = a < 0 ? -1 : pendiente.indexOf(FIN_JPEG, a + 2);
      if (b < 0) break;
      yield Buffer.from(pendiente.subarray(a, b + 2));
      pendiente = pendiente.subarray(b + 2);
    }
    if (pendiente.length > MAX_FOTO_BYTES) throw new Error("La cámara mandó algo que no es una imagen");
  }
}

export const borrarFotosContinuas = (camaraId: number) => borrarStream(nombreFotos(camaraId));

/**
 * ¿Responde el servidor de video (RTSP) de la cámara? Manda un OPTIONS: no necesita clave.
 * Sirve para saber si el puerto está bien abierto en el router.
 */
export function probarRtsp(host: string, puerto: number, timeoutMs = 6000): Promise<{ ok: boolean; mensaje: string }> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: puerto });
    let listo = false;
    const fin = (ok: boolean, mensaje: string) => {
      if (listo) return;
      listo = true;
      socket.destroy();
      resolve({ ok, mensaje });
    };
    socket.setTimeout(timeoutMs, () => fin(false, "La cámara no respondió (revisá la IP, el puerto de video y que esté abierto en el router)"));
    socket.on("error", () => fin(false, "No se pudo conectar al video de la cámara (revisá la IP, el puerto y el router)"));
    socket.on("connect", () => socket.write(`OPTIONS rtsp://${host}:${puerto}/ RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: GuardiEl\r\n\r\n`));
    socket.on("data", (d) => {
      const t = d.toString("latin1");
      if (t.startsWith("RTSP/1.0")) fin(true, "El video de la cámara responde");
      else fin(false, "En ese puerto hay algo que no es el video de una cámara");
    });
  });
}
