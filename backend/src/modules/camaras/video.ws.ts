import http from "http";
import net from "net";
import { Duplex } from "stream";
import { RawData, WebSocket, WebSocketServer } from "ws";
import { logger } from "../../core/logger";
import { go2rtcConfigurado, nombreStream, urlWsGo2rtc } from "./go2rtc";
import { usarPase } from "./camaras.service";
import { empezarAMirar } from "./uso";
import { ControlAtraso, leerVisto } from "./atraso";

/**
 * Video en vivo: la app abre un WebSocket en /api/camaras/video?pase=... (pase de POST /api/camaras/:id/sesion)
 * y el backend lo empalma con el de go2rtc. Pasa todo tal cual: el pedido de la app ({"type":"mse",...}) y los
 * pedazos de video fMP4 que manda go2rtc. go2rtc nunca queda expuesto a internet.
 */

const RUTA = "/api/camaras/video";
// Si el celular no da abasto (internet lento), se corta y la app reconecta: mejor que acumular memoria
const MAX_PENDIENTE_BYTES = 4 * 1024 * 1024;
const MAX_VIDEOS_POR_USUARIO = 8;

const activosPorUsuario = new Map<number, number>();
let wss: WebSocketServer | null = null;

export function rechazar(socket: Duplex, status: number, texto: string) {
  socket.write(`HTTP/1.1 ${status} ${texto}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export function iniciarVideoCamaras(server: http.Server) {
  wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith(RUTA)) return; // MQTT y Socket.IO tienen sus propias rutas
    const pase = new URL(req.url, "http://x").searchParams.get("pase") ?? "";
    const datos = usarPase(pase);
    if (!datos) return rechazar(socket, 401, "Unauthorized");
    if (!go2rtcConfigurado()) return rechazar(socket, 503, "Service Unavailable");
    if ((activosPorUsuario.get(datos.usuarioId) ?? 0) >= MAX_VIDEOS_POR_USUARIO) return rechazar(socket, 429, "Too Many Requests");
    wss!.handleUpgrade(req, socket as Duplex & net.Socket, head, (cliente) => empalmar(cliente, datos.camaraId, datos.usuarioId, datos.conSonido));
  });
}

const CODEC_SONIDO = /^(mp4a|flac|opus|pcm)/i;

/** El pedido de video de la app sin los formatos de sonido: go2rtc manda solo la imagen. null = no es un pedido de video. */
export function pedidoSinSonido(texto: string): string | null {
  try {
    const m = JSON.parse(texto) as { type?: string; value?: unknown };
    if (m.type !== "mse") return null;
    const codecs = String(m.value ?? "").split(",").map((c) => c.trim()).filter((c) => c && !CODEC_SONIDO.test(c));
    return codecs.length ? JSON.stringify({ type: "mse", value: codecs.join(",") }) : null;
  } catch {
    return null;
  }
}

function empalmar(cliente: WebSocket, camaraId: number, usuarioId: number, conSonido: boolean) {
  activosPorUsuario.set(usuarioId, (activosPorUsuario.get(usuarioId) ?? 0) + 1);
  const destino = new WebSocket(urlWsGo2rtc(nombreStream(camaraId)));
  const enEspera: { datos: RawData; binario: boolean }[] = [];
  const dejarDeMirar = empezarAMirar(camaraId);
  const atraso = new ControlAtraso();
  let cerrado = false;

  const cerrar = (motivo: string) => {
    if (cerrado) return;
    cerrado = true;
    dejarDeMirar();
    const n = (activosPorUsuario.get(usuarioId) ?? 1) - 1;
    if (n > 0) activosPorUsuario.set(usuarioId, n);
    else activosPorUsuario.delete(usuarioId);
    for (const ws of [cliente, destino]) {
      if (ws.readyState === WebSocket.OPEN) ws.close(1000, motivo.slice(0, 100));
      else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    logger.debug({ camaraId, usuarioId, motivo, saltos: atraso.saltos }, "Cámara: video cerrado");
  };

  cliente.on("message", (recibido, binario) => {
    const visto = binario ? null : leerVisto(String(recibido));
    if (visto !== null) return atraso.visto(visto);
    const pedido = conSonido ? null : pedidoSinSonido(String(recibido));
    if (!conSonido && pedido === null) return;
    const datos: RawData = pedido === null ? recibido : Buffer.from(pedido);
    if (destino.readyState === WebSocket.OPEN) destino.send(datos, { binary: binario });
    else if (enEspera.length < 20) enEspera.push({ datos, binario });
  });
  destino.on("open", () => {
    for (const m of enEspera.splice(0)) destino.send(m.datos, { binary: m.binario });
  });
  destino.on("message", (datos, binario) => {
    if (cliente.readyState !== WebSocket.OPEN) return;
    if (cliente.bufferedAmount > MAX_PENDIENTE_BYTES) return cerrar("lento");
    if (binario && !atraso.pasa(datos as Buffer)) return;
    cliente.send(datos, { binary: binario });
  });

  cliente.on("close", () => cerrar("app"));
  cliente.on("error", () => cerrar("error_app"));
  destino.on("close", () => cerrar("go2rtc"));
  destino.on("error", (err) => {
    logger.warn({ camaraId, err: err.message }, "Cámara: no se pudo abrir el video en go2rtc");
    cerrar("error_go2rtc");
  });
}

export function cerrarVideoCamaras() {
  wss?.clients.forEach((c) => c.terminate());
  wss?.close();
  wss = null;
}
