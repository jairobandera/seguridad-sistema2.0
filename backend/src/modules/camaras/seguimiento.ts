import { HUELLA, Persona, Recuadro, superposicion } from "./detector";

/**
 * Decide si lo que se ve es de verdad una persona moviéndose, para que la alarma no suene por un póster, un abrigo
 * colgado o una sombra. La cámara repite la misma imagen hasta 4 s cuando nada cambia, así que "verla varias veces" no
 * confirma nada: se pide que la misma persona se vea VISTAS veces, que su recuadro se corra y que la imagen cambie ahí.
 * Lo que ya estaba quieto cuando empezó a vigilar no cuenta hasta que se mueva.
 */
const VISTAS = 3;
const DURACION_MS = 800;
/** El recuadro del principio y el de ahora coinciden menos que esto: se movió */
const SE_MOVIO = 0.75;
/** ...y cambió al menos esta parte de la imagen en ese lugar */
const CAMBIO_EN_RECUADRO = 0.1;
const ALTO_MINIMO = 0.08;
const OLVIDAR_MS = 8_000;
/** Cambió casi toda la imagen (prendieron la luz, giró la cámara): se empieza de nuevo */
const CAMBIO_TOTAL = 0.55;
const DIFERENCIA = 14;

interface Pista {
  primera: Recuadro;
  ultima: Recuadro;
  huellaInicial: Uint8Array;
  vistas: number;
  desde: number;
  hasta: number;
}

/** Qué parte de la imagen (o de un recuadro) cambió, de 0 a 1. */
export function parteCambiada(a: Uint8Array, b: Uint8Array, r: Recuadro = { x: 0, y: 0, w: 1, h: 1 }): number {
  const x0 = Math.max(0, Math.floor(r.x * HUELLA.ancho));
  const x1 = Math.min(HUELLA.ancho, Math.ceil((r.x + r.w) * HUELLA.ancho));
  const y0 = Math.max(0, Math.floor(r.y * HUELLA.alto));
  const y1 = Math.min(HUELLA.alto, Math.ceil((r.y + r.h) * HUELLA.alto));
  let distintos = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      total++;
      if (Math.abs(a[y * HUELLA.ancho + x] - b[y * HUELLA.ancho + x]) > DIFERENCIA) distintos++;
    }
  }
  return total ? distintos / total : 0;
}

const unir = (a: Recuadro, b: Recuadro): Recuadro => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** ¿Puede ser la misma persona un instante después? */
function cerca(a: Recuadro, b: Recuadro): number {
  const s = superposicion(a, b);
  if (s > 0.1) return 1 + s;
  const dx = Math.abs(a.x + a.w / 2 - b.x - b.w / 2);
  const dy = Math.abs(a.y + a.h / 2 - b.y - b.h / 2);
  return dx < (a.w + b.w) * 0.75 && dy < (a.h + b.h) * 0.3 ? 1 - dx : 0;
}

export class Seguimiento {
  private pistas: Pista[] = [];
  private anterior: Uint8Array | null = null;

  reiniciar() {
    this.pistas = [];
  }

  /** Empieza a vigilar: lo que se vio hasta ahora (el que se está yendo, un póster) vuelve a cero. */
  empezar(h: Uint8Array, ahora: number) {
    for (const p of this.pistas) Object.assign(p, { primera: p.ultima, huellaInicial: h, vistas: 0, desde: ahora });
  }

  /** Suma lo que se ve en una imagen nueva. Devuelve a la persona confirmada, si hay. */
  paso(personas: Persona[], h: Uint8Array, ahora: number): Persona | null {
    if (this.anterior && parteCambiada(this.anterior, h) > CAMBIO_TOTAL) this.reiniciar();
    this.anterior = h;
    this.pistas = this.pistas.filter((p) => ahora - p.hasta < OLVIDAR_MS);
    const libres = new Set(this.pistas);
    let confirmada: Persona | null = null;
    for (const d of personas) {
      if (d.h < ALTO_MINIMO) continue;
      let pista: Pista | null = null;
      let mejor = 0;
      for (const p of libres) {
        const c = cerca(p.ultima, d);
        if (c > mejor) [pista, mejor] = [p, c];
      }
      if (!pista) {
        this.pistas.push({ primera: d, ultima: d, huellaInicial: h, vistas: 1, desde: ahora, hasta: ahora });
        continue;
      }
      libres.delete(pista);
      pista.ultima = d;
      pista.hasta = ahora;
      pista.vistas++;
      if (
        pista.vistas >= VISTAS &&
        ahora - pista.desde >= DURACION_MS &&
        superposicion(pista.primera, d) < SE_MOVIO &&
        parteCambiada(pista.huellaInicial, h, unir(pista.primera, d)) >= CAMBIO_EN_RECUADRO &&
        (!confirmada || d.p > confirmada.p)
      ) {
        confirmada = d;
      }
    }
    return confirmada;
  }
}
