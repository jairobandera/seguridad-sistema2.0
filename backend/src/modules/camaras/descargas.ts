import fs from "fs";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";
import type { Request, Response } from "express";
import { logger } from "../../core/logger";
import { tokenAleatorio } from "../../core/cripto";
import { HttpError, noEncontrado } from "../../core/errores";
import { abrirCuadros, errorHttpOnvif, PedidoGrabacion, Reproductor } from "./camaras.service";
import { aMs, Cuadro } from "./grabaciones";
import { aAvcc, encabezadoArchivo, ESCALA, separarNal, tipoNal } from "./mp4";
import { empezarAMirar } from "./uso";

/**
 * Descargar un pedazo de grabación como un MP4 común. Se arma en un archivo temporal (la cámara tarda en mandarlo y el
 * MP4 necesita saber de antemano qué trae), la app muestra el avance y después lo baja el navegador del celular.
 * Los temporales se borran a la media hora.
 */
export const MAX_DESCARGA_MIN = 10;
const VIGENCIA_MS = 30 * 60_000;
const MAX_BYTES = 500 * 1024 * 1024;
const MAX_JUNTAS = 4;
const CARPETA = path.join(os.tmpdir(), "guardiel-descargas");

interface Descarga {
  usuarioId: number;
  camaraId: number;
  estado: "preparando" | "listo" | "error";
  /** 0 a 1 */
  avance: number;
  mensaje: string | null;
  bytes: number;
  nombre: string;
  /** Con esto el navegador baja el archivo, sin la sesión */
  pase: string;
  vence: number;
  reproductor: Reproductor | null;
  cancelada: boolean;
}

const descargas = new Map<string, Descarga>();
let limpieza: NodeJS.Timeout | null = null;

const archivoDe = (id: string) => path.join(CARPETA, `${id}.mp4`);
const borrar = (ruta: string) => fs.promises.rm(ruta, { force: true }).catch(() => {});

function quitar(id: string) {
  const d = descargas.get(id);
  if (!d) return;
  d.cancelada = true;
  d.reproductor?.cerrar();
  descargas.delete(id);
  void borrar(archivoDe(id));
}

export async function crearDescarga(p: PedidoGrabacion, usuarioId: number): Promise<string> {
  // Una por persona: si pide otra, la que estaba preparándose se cancela (la ya lista se puede seguir bajando)
  for (const [k, d] of descargas) if (d.usuarioId === usuarioId && d.estado === "preparando") quitar(k);
  if ([...descargas.values()].filter((d) => d.estado === "preparando").length >= MAX_JUNTAS) {
    throw new HttpError(429, "descargas_ocupadas", "Hay varias descargas preparándose. Probá en unos minutos.");
  }
  const id = tokenAleatorio(18);
  const limpio = p.camara.nombre.normalize("NFD").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/ +/g, "_") || "Camara";
  const d: Descarga = {
    usuarioId,
    camaraId: p.camara.id,
    estado: "preparando",
    avance: 0,
    mensaje: null,
    bytes: 0,
    nombre: `GuardiEl_${limpio}_${p.desde.replace(" ", "_").replace(/:/g, "-")}.mp4`,
    pase: tokenAleatorio(24),
    vence: Date.now() + VIGENCIA_MS,
    reproductor: null,
    cancelada: false,
  };
  descargas.set(id, d);
  void preparar(id, d, p)
    .then(() => {
      if (d.cancelada) return;
      d.estado = "listo";
      d.avance = 1;
      d.vence = Date.now() + VIGENCIA_MS;
    })
    .catch((err: unknown) => {
      if (d.cancelada) return;
      const e = errorHttpOnvif(err);
      d.estado = "error";
      d.mensaje = e instanceof HttpError ? e.message : "No se pudo preparar el video. Probá de nuevo.";
      logger.warn({ camaraId: d.camaraId, err: String(err) }, "Cámara: no se pudo preparar una descarga");
    })
    .finally(() => {
      if (d.cancelada) void borrar(archivoDe(id));
    });
  return id;
}

async function preparar(id: string, d: Descarga, p: PedidoGrabacion) {
  await fs.promises.mkdir(CARPETA, { recursive: true });
  const temporal = path.join(CARPETA, `${id}.datos`);
  const salida = fs.createWriteStream(temporal);
  let falla: Error | null = null;
  const fallar = (e: Error) => {
    falla ??= e;
    d.reproductor?.cerrar();
  };
  salida.on("error", fallar);
  salida.on("drain", () => d.reproductor?.pausar(false));

  const cuadros: { largo: number; duracion: number; clave: boolean }[] = [];
  let formato: { ancho: number; alto: number; sps: Buffer; pps: Buffer } | null = null;
  let fps = 10;
  let bytes = 0;
  const [inicio, fin] = [aMs(p.desde), aMs(p.hasta)];

  const alCuadro = (q: Cuadro) => {
    if (falla) return;
    const nals = separarNal(q.datos);
    if (q.tipo === "completo") {
      if (!q.h264) return fallar(new HttpError(400, "h265", "La cámara graba en H.265 y no se puede descargar. Hay que pasarla a H.264."));
      const sps = nals.find((n) => tipoNal(n) === 7);
      const pps = nals.find((n) => tipoNal(n) === 8);
      if (!formato && sps && pps) formato = { ancho: q.ancho, alto: q.alto, sps: Buffer.from(sps), pps: Buffer.from(pps) };
      else if (formato && sps && !formato.sps.equals(sps)) {
        return fallar(new HttpError(400, "cambio_calidad", "En ese rato cambió la calidad del video. Descargá una parte más corta."));
      }
      fps = q.fps;
      d.avance = Math.min(0.99, Math.max(d.avance, (aMs(q.momento) - inicio) / (fin - inicio)));
    }
    if (!formato) return;
    const datos = aAvcc(nals.filter((n) => ![7, 8, 9].includes(tipoNal(n))));
    if (!datos.length) return;
    bytes += datos.length;
    if (bytes > MAX_BYTES) return fallar(new HttpError(400, "descarga_grande", "El video es demasiado grande. Descargá una parte más corta."));
    cuadros.push({ largo: datos.length, duracion: Math.round(ESCALA / fps), clave: q.tipo === "completo" });
    // Si el disco no da abasto, se frena la lectura
    if (!salida.write(datos)) d.reproductor?.pausar(true);
  };

  // La memoria externa no usa el internet de la casa
  const terminar = p.origen === "INTERNA" ? empezarAMirar(p.camara.id) : () => {};
  try {
    d.reproductor = await abrirCuadros(p, alCuadro);
    if (d.cancelada) return;
    await d.reproductor?.reproducir();
    if (falla) throw falla;
    if (d.cancelada) return;
    if (!formato || !cuadros.length) throw new HttpError(404, "sin_video", "No hay video grabado en ese rato");
    await new Promise<void>((r, x) => salida.end((e?: Error | null) => (e ? x(e) : r())));
    const encabezado = encabezadoArchivo(formato, cuadros);
    await fs.promises.writeFile(archivoDe(id), encabezado);
    await pipeline(fs.createReadStream(temporal), fs.createWriteStream(archivoDe(id), { flags: "a" }));
    d.bytes = encabezado.length + bytes;
  } finally {
    terminar();
    d.reproductor?.cerrar();
    d.reproductor = null;
    salida.destroy();
    await borrar(temporal);
  }
}

function deUsuario(id: string, usuarioId: number): Descarga {
  const d = descargas.get(id);
  if (!d || d.usuarioId !== usuarioId || d.vence < Date.now()) throw noEncontrado("Esa descarga ya no está: pedila de nuevo");
  return d;
}

export function estadoDescarga(id: string, usuarioId: number) {
  const d = deUsuario(id, usuarioId);
  return {
    estado: d.estado,
    avance: d.avance,
    mensaje: d.mensaje,
    bytes: d.bytes,
    url: d.estado === "listo" ? `/api/camaras/descarga/${d.pase}` : null,
  };
}

export function cancelarDescarga(id: string, usuarioId: number) {
  if (descargas.get(id)?.usuarioId === usuarioId) quitar(id);
}

/** GET público con pase: lo abre el navegador del celular. Puede pedirlo varias veces o de a partes. */
export function enviarDescarga(req: Request, res: Response) {
  const pase = String(req.params.pase);
  const [id, d] = [...descargas].find(([, x]) => x.pase === pase && x.estado === "listo" && x.vence >= Date.now()) ?? [];
  if (!id || !d) {
    res.status(404).type("text/plain").send("Este enlace venció. Volvé a la app y pedí la descarga de nuevo.");
    return;
  }
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Cache-Control", "private, no-store");
  res.download(archivoDe(id), d.nombre, { cacheControl: false }, (err) => {
    if (err && !res.headersSent) res.status(500).end();
  });
}

export function iniciarDescargas() {
  // Lo que haya quedado de antes de reiniciar ya no se puede bajar
  void fs.promises.rm(CARPETA, { recursive: true, force: true }).catch(() => {});
  limpieza = setInterval(() => {
    const ahora = Date.now();
    for (const [k, d] of descargas) if (d.vence < ahora) quitar(k);
  }, 60_000);
  limpieza.unref?.();
}

export function detenerDescargas() {
  if (limpieza) clearInterval(limpieza);
  limpieza = null;
  for (const k of [...descargas.keys()]) quitar(k);
}
