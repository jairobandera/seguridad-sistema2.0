import http from "http";
import net from "net";
import { Duplex } from "stream";
import { WebSocket, WebSocketServer } from "ws";
import { logger } from "../../core/logger";
import { abrirGrabacion, errorHttpOnvif, PedidoGrabacion, Reproductor, usarPaseGrabacion } from "./camaras.service";
import { empezarAMirar } from "./uso";
import { rechazar } from "./video.ws";

/**
 * Ver una grabación: la app abre un WebSocket en /api/camaras/grabacion?pase=...
 * El servidor manda video (binario, fMP4) y avisos en JSON:
 *   {tipo:"formato",mime} · {tipo:"hora",m,r} · {tipo:"fin"} · {tipo:"error",mensaje}
 * La app contesta {tipo:"pausa"} cuando ya tiene bastante video guardado y {tipo:"seguir"} cuando necesita más.
 */
const RUTA = "/api/camaras/grabacion";
const MAX_PENDIENTE = 2 * 1024 * 1024;
const MIN_PENDIENTE = 512 * 1024;
// La cámara es chica: cada reproducción le ocupa una conexión y parte del internet de subida de la casa
const MAX_POR_CAMARA = 3;
const MAX_POR_USUARIO = 2;
// Con el video en pausa se libera la cámara; al volver, la app pide seguir desde donde quedó
const MAX_PAUSA_MS = 2 * 60_000;

const porCamara = new Map<number, number>();
const porUsuario = new Map<number, number>();
let wss: WebSocketServer | null = null;

const sumar = (m: Map<number, number>, k: number, n: number) => {
  const total = (m.get(k) ?? 0) + n;
  if (total > 0) m.set(k, total);
  else m.delete(k);
};

export function iniciarVideoGrabaciones(server: http.Server) {
  wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith(RUTA)) return;
    const pedido = usarPaseGrabacion(new URL(req.url, "http://x").searchParams.get("pase") ?? "");
    if (!pedido) return rechazar(socket, 401, "Unauthorized");
    wss!.handleUpgrade(req, socket as Duplex & net.Socket, head, (ws) => void transmitir(ws, pedido));
  });
}

async function transmitir(ws: WebSocket, pedido: PedidoGrabacion & { usuarioId: number }) {
  const camaraId = pedido.camara.id;
  const avisar = (m: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  if ((porCamara.get(camaraId) ?? 0) >= MAX_POR_CAMARA || (porUsuario.get(pedido.usuarioId) ?? 0) >= MAX_POR_USUARIO) {
    avisar({ tipo: "error", mensaje: "Hay demasiadas personas viendo grabaciones de esta cámara. Probá en un rato." });
    return ws.close(1000, "ocupada");
  }
  sumar(porCamara, camaraId, 1);
  sumar(porUsuario, pedido.usuarioId, 1);

  // La memoria externa no usa el internet de la casa
  const dejarDeMirar = pedido.origen === "INTERNA" ? empezarAMirar(camaraId) : () => {};

  let reproductor: Reproductor | null = null;
  let cerrado = false;
  let pausaApp = false;
  let pausaRed = false;
  let limitePausa: NodeJS.Timeout | null = null;
  const aplicarPausa = () => reproductor?.pausar(pausaApp || pausaRed);

  // Si el celular recibe más lento de lo que manda la cámara, se frena a la cámara (no se acumula en memoria)
  const control = setInterval(() => {
    if (pausaRed && ws.bufferedAmount < MIN_PENDIENTE) {
      pausaRed = false;
      aplicarPausa();
    }
  }, 100);
  const terminar = () => {
    if (cerrado) return;
    cerrado = true;
    dejarDeMirar();
    clearInterval(control);
    if (limitePausa) clearTimeout(limitePausa);
    reproductor?.cerrar();
    sumar(porCamara, camaraId, -1);
    sumar(porUsuario, pedido.usuarioId, -1);
  };
  ws.on("close", terminar);
  ws.on("error", terminar);
  ws.on("message", (datos) => {
    let tipo: unknown;
    try {
      tipo = (JSON.parse(String(datos)) as { tipo?: unknown }).tipo;
    } catch {
      return;
    }
    if (tipo !== "pausa" && tipo !== "seguir") return;
    pausaApp = tipo === "pausa";
    if (limitePausa) clearTimeout(limitePausa);
    limitePausa = pausaApp ? setTimeout(() => ws.close(1000, "pausa"), MAX_PAUSA_MS) : null;
    aplicarPausa();
  });

  try {
    reproductor = await abrirGrabacion(pedido, (s) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (s.tipo !== "video") return avisar(s);
      ws.send(s.datos, { binary: true });
      if (!pausaRed && ws.bufferedAmount > MAX_PENDIENTE) {
        pausaRed = true;
        aplicarPausa();
      }
    });
    if (cerrado) return reproductor.cerrar();
    aplicarPausa();
    await reproductor.reproducir();
    avisar({ tipo: "fin" });
  } catch (err) {
    const e = errorHttpOnvif(err) as Error;
    logger.warn({ camaraId, err: e.message }, "Cámara: no se pudo reproducir la grabación");
    avisar({ tipo: "error", mensaje: e.message });
  } finally {
    terminar();
    ws.close(1000, "fin");
  }
}

export function cerrarVideoGrabaciones() {
  wss?.clients.forEach((c) => c.terminate());
  wss?.close();
  wss = null;
}
