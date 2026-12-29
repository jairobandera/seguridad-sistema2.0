/**
 * Horas de las grabaciones: son las del reloj de la cámara, como texto "AAAA-MM-DD HH:MM:SS" sin zona horaria.
 * Se pasan a número solo para comparar y sumar, sin convertirlas a la zona del celular.
 */
export const HORA_MS = 3_600_000;
export const aMs = (t: string) => Date.parse(`${t.replace(" ", "T")}Z`);
export const aTexto = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
export const horaDe = (ms: number, conSegundos = true) => aTexto(ms).slice(11, conSegundos ? 19 : 16);

const dos = (n: number) => String(n).padStart(2, "0");

/** Hoy según el celular, como "AAAA-MM-DD". */
export function hoyTexto(): string {
  const d = new Date();
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

export const sumarDias = (fecha: string, dias: number) => aTexto(aMs(`${fecha} 00:00:00`) + dias * 24 * HORA_MS).slice(0, 10);

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
export const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "Hoy", "Ayer" o "lunes 22 de diciembre". */
export function fechaLarga(fecha: string): string {
  const hoy = hoyTexto();
  if (fecha === hoy) return "Hoy";
  if (fecha === sumarDias(hoy, -1)) return "Ayer";
  const d = new Date(`${fecha}T00:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
}

export const fechaBreve = (fecha: string) => `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}/${fecha.slice(0, 4)}`;

export interface TramoMs {
  desde: number;
  hasta: number;
}

/** Dónde empezar si se toca `ms`: ahí mismo si hay video, o el próximo que haya. null = no hay nada después. */
export function proximoVideo(tramos: TramoMs[], ms: number): number | null {
  const t = tramos.find((x) => x.hasta > ms + 1000);
  return t ? Math.max(ms, t.desde) : null;
}
