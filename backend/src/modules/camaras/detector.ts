import path from "path";
import type { InferenceSession, Tensor } from "onnxruntime-node";

/**
 * Reconoce personas en una imagen, en este mismo servidor (modelo YOLOX-tiny, ver backend/modelos/LEEME.md).
 * Medido con 400 fotos públicas reducidas a 640x360: de día ve al 94 % y se confunde en menos del 1 %; con muy poca luz
 * ve alrededor del 75 %. Tarda unos 60 ms por imagen usando un solo núcleo.
 *
 * Las librerías se cargan recién la primera vez: si en algún servidor no anduvieran, el resto sigue funcionando.
 */
export interface Recuadro {
  /** De 0 a 1, respecto del tamaño de la imagen */
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Persona extends Recuadro {
  /** Confianza, de 0 a 1 */
  p: number;
}

const LADO = 416;
const CLASES = 80; // "persona" es la primera
const MODELO = path.join(__dirname, "../../../modelos/yolox_tiny.onnx");
/** Por debajo de esto no se tiene en cuenta */
export const CONFIANZA_MINIMA = 0.55;

interface Motor {
  sesion: InferenceSession;
  Tensor: typeof Tensor;
}
let motor: Promise<Motor> | null = null;
// De a una imagen por vez: así nunca usa más de un núcleo, aunque haya muchas cámaras
let turno: Promise<unknown> = Promise.resolve();

const imagen = async () => (await import("sharp")).default;

function cargar(): Promise<Motor> {
  motor ??= (async () => {
    const ort = await import("onnxruntime-node");
    const sesion = await ort.InferenceSession.create(MODELO, { intraOpNumThreads: 1, interOpNumThreads: 1 });
    return { sesion, Tensor: ort.Tensor };
  })().catch((err) => {
    motor = null;
    throw err;
  });
  return motor;
}

export function buscarPersonas(jpeg: Buffer): Promise<Persona[]> {
  const r = turno.then(() => analizar(jpeg));
  turno = r.catch(() => undefined);
  return r;
}

async function analizar(jpeg: Buffer): Promise<Persona[]> {
  const { sesion, Tensor } = await cargar();
  const { data, info } = await (await imagen())(jpeg)
    .toColourspace("srgb")
    .removeAlpha()
    .resize(LADO, LADO, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  // El modelo espera un cuadrado (lo que sobra, gris), con los colores en orden azul, verde, rojo
  const entrada = new Float32Array(3 * LADO * LADO).fill(114);
  const canales = info.channels as number;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const de = (y * info.width + x) * canales;
      const a = y * LADO + x;
      entrada[a] = data[de + (canales > 2 ? 2 : 0)];
      entrada[LADO * LADO + a] = data[de + (canales > 2 ? 1 : 0)];
      entrada[2 * LADO * LADO + a] = data[de];
    }
  }
  const salida = await sesion.run({ [sesion.inputNames[0]]: new Tensor("float32", entrada, [1, 3, LADO, LADO]) });
  return leerSalida(salida[sesion.outputNames[0]].data as Float32Array, info.width, info.height);
}

function leerSalida(s: Float32Array, ancho: number, alto: number): Persona[] {
  const todas: Persona[] = [];
  let i = 0;
  for (const paso of [8, 16, 32]) {
    const celdas = LADO / paso;
    for (let y = 0; y < celdas; y++) {
      for (let x = 0; x < celdas; x++, i += 5 + CLASES) {
        const p = s[i + 4] * s[i + 5];
        if (p < CONFIANZA_MINIMA) continue;
        const w = Math.exp(s[i + 2]) * paso;
        const h = Math.exp(s[i + 3]) * paso;
        todas.push({
          p,
          x: Math.max(0, ((s[i] + x) * paso - w / 2) / ancho),
          y: Math.max(0, ((s[i + 1] + y) * paso - h / 2) / alto),
          w: w / ancho,
          h: h / alto,
        });
      }
    }
  }
  // El modelo marca varias veces a la misma persona: queda la más segura
  const quedan: Persona[] = [];
  for (const d of todas.sort((a, b) => b.p - a.p)) if (!quedan.some((q) => superposicion(q, d) > 0.45)) quedan.push(d);
  return quedan;
}

/** Cuánto coinciden dos recuadros: 0 = nada, 1 = son iguales. */
export function superposicion(a: Recuadro, b: Recuadro): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/** Versión mínima de la imagen (gris), para saber barato si algo cambió. */
export const HUELLA = { ancho: 96, alto: 54 };
export async function huella(jpeg: Buffer): Promise<Uint8Array> {
  return (await imagen())(jpeg).greyscale().resize(HUELLA.ancho, HUELLA.alto, { fit: "fill" }).raw().toBuffer();
}

/** La foto con la persona recuadrada, como se ve en la app. */
export async function fotoConRecuadro(jpeg: Buffer, r: Recuadro): Promise<Buffer> {
  const sharp = await imagen();
  const { width = 640, height = 360 } = await sharp(jpeg).metadata();
  const n = (v: number) => Math.round(v);
  const grosor = Math.max(2, n(width / 200));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="${n(r.x * width)}" y="${n(r.y * height)}" ` +
    `width="${n(Math.min(r.w, 1 - r.x) * width)}" height="${n(Math.min(r.h, 1 - r.y) * height)}" rx="6" fill="none" stroke="#3DDC84" stroke-width="${grosor}"/></svg>`;
  return sharp(jpeg).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 78 }).toBuffer();
}
