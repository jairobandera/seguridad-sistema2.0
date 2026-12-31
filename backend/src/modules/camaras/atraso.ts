/**
 * Para que el video en vivo no se atrase cuando el internet del celular no da abasto: la app cuenta cuántos bytes
 * recibió ({"type":"visto","value":n}) y, si lo último que confirmó salió de acá hace rato, se saltea video hasta la
 * próxima imagen completa. Sin esto se encolaba todo y se terminaba viendo lo que pasó hace muchos segundos.
 */
const ATRASO_MAX_MS = 2000;
const AL_DIA_MS = 500;

/** Pedazo fMP4 de go2rtc: ¿es de imagen, y es una imagen completa (se puede empezar a ver desde ahí)? null = no es un pedazo. */
export function tipoPedazo(b: Buffer): { imagen: boolean; completa: boolean } | null {
  if (b.length < 16 || b.toString("latin1", 4, 8) !== "moof") return null;
  const tfhd = b.indexOf("tfhd", 8, "latin1");
  if (tfhd < 0 || tfhd + 12 > b.length) return null;
  const opciones = b.readUInt32BE(tfhd + 4) & 0xffffff;
  // Datos opcionales que van antes: posición (8), descripción (4), duración (4) y tamaño (4)
  const pos = tfhd + 12 + (opciones & 0x01 ? 8 : 0) + (opciones & 0x02 ? 4 : 0) + (opciones & 0x08 ? 4 : 0) + (opciones & 0x10 ? 4 : 0);
  if (!(opciones & 0x20) || pos + 4 > b.length) return null;
  const muestra = b.readUInt32BE(pos);
  // go2rtc marca las imágenes completas y el sonido como "no depende de otra"; el sonido va en su propia pista
  return { imagen: b.readUInt32BE(tfhd + 8) === 1, completa: (muestra & 0x00010000) === 0 };
}

export class ControlAtraso {
  private enviados = 0;
  private confirmados = 0;
  private enViaje: { hasta: number; en: number }[] = [];
  private confirma = false;
  private salteando = false;
  /** Cuántas veces hubo que saltear (para el registro) */
  saltos = 0;

  constructor(private readonly ahora: () => number = Date.now) {}

  visto(bytes: number) {
    if (!Number.isFinite(bytes) || bytes < this.confirmados) return;
    this.confirma = true;
    this.confirmados = bytes;
    let i = 0;
    while (i < this.enViaje.length && this.enViaje[i].hasta <= bytes) i++;
    this.enViaje.splice(0, i);
  }

  atrasoMs(): number {
    return this.enViaje.length ? this.ahora() - this.enViaje[0].en : 0;
  }

  /** ¿Se manda este mensaje? Las apps viejas no confirman: para ellas se manda todo, como antes. */
  pasa(datos: Buffer): boolean {
    if (this.confirma) {
      const p = tipoPedazo(datos);
      if (p?.imagen) {
        if (!this.salteando && this.atrasoMs() > ATRASO_MAX_MS) {
          this.salteando = true;
          this.saltos++;
        }
        if (this.salteando) {
          if (!p.completa || this.atrasoMs() > AL_DIA_MS) return false;
          this.salteando = false;
        }
      }
    }
    this.enviados += datos.length;
    this.enViaje.push({ hasta: this.enviados, en: this.ahora() });
    if (!this.confirma && this.enViaje.length > 200) this.enViaje.shift();
    return true;
  }
}

/** Si el mensaje de la app es una confirmación, los bytes que recibió. Si no, null. */
export function leerVisto(texto: string): number | null {
  if (!texto.includes('"visto"')) return null;
  try {
    const m = JSON.parse(texto) as { type?: string; value?: unknown };
    return m.type === "visto" && typeof m.value === "number" ? m.value : null;
  } catch {
    return null;
  }
}
