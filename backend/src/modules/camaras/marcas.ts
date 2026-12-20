/**
 * Marcas con su configuración conocida. "Testigo" (T889 y otras) usa el sistema Xiongmai de la app ICSee/XMEye.
 * - puertoOnvif null = no tiene control ONVIF (no gira).
 * - ruta null = la dirección del video se le pide a la cámara por ONVIF (o se escribe a mano).
 */
export type Calidad = "ALTA" | "BAJA";

export interface Marca {
  nombre: string;
  puertoRtsp: number;
  puertoOnvif: number | null;
  usuario: string;
  ruta: ((calidad: Calidad, usuario: string, password: string) => string) | null;
  /** El usuario y la clave van dentro de la ruta (Xiongmai) y no como usuario:clave@ */
  credencialesEnRuta?: boolean;
}

const enc = encodeURIComponent;

export const MARCAS = {
  ICSEE: {
    nombre: "Testigo / ICSee / XMEye",
    puertoRtsp: 554,
    puertoOnvif: 8899,
    usuario: "admin",
    ruta: (c, u, p) => `/user=${enc(u)}&password=${enc(p)}&channel=1&stream=${c === "BAJA" ? 1 : 0}.sdp?real_stream`,
    credencialesEnRuta: true,
  },
  HIKVISION: {
    nombre: "Hikvision / Ezviz",
    puertoRtsp: 554,
    puertoOnvif: 80,
    usuario: "admin",
    ruta: (c) => `/Streaming/Channels/${c === "BAJA" ? 102 : 101}`,
  },
  DAHUA: {
    nombre: "Dahua / Imou",
    puertoRtsp: 554,
    puertoOnvif: 80,
    usuario: "admin",
    ruta: (c) => `/cam/realmonitor?channel=1&subtype=${c === "BAJA" ? 1 : 0}`,
  },
  TAPO: {
    nombre: "TP-Link Tapo",
    puertoRtsp: 554,
    puertoOnvif: 2020,
    usuario: "",
    ruta: (c) => `/${c === "BAJA" ? "stream2" : "stream1"}`,
  },
  ONVIF: { nombre: "Otra marca (ONVIF)", puertoRtsp: 554, puertoOnvif: 80, usuario: "admin", ruta: null },
  RTSP: { nombre: "Solo video (RTSP a mano)", puertoRtsp: 554, puertoOnvif: null, usuario: "admin", ruta: null },
} satisfies Record<string, Marca>;

export type CodigoMarca = keyof typeof MARCAS;
export const CODIGOS_MARCA = Object.keys(MARCAS) as [CodigoMarca, ...CodigoMarca[]];

export function marcaDe(codigo: string): Marca {
  return (MARCAS as Record<string, Marca>)[codigo] ?? MARCAS.ONVIF;
}

/** "rtsp://1.2.3.4:554/stream1?x" o "/stream1?x" → "/stream1?x" (nos quedamos con la ruta). */
export function soloRuta(rutaOUrl: string): string {
  const sinEsquema = rutaOUrl.trim().replace(/^rtsps?:\/\/[^/]*/i, "");
  if (!sinEsquema) return "/";
  return sinEsquema.startsWith("/") ? sinEsquema : `/${sinEsquema}`;
}

/** Arma la dirección RTSP final con la IP y el puerto por los que llegamos a la cámara. */
export function armarUrlRtsp(o: {
  marca: string;
  host: string;
  puerto: number;
  usuario: string;
  password: string;
  calidad: Calidad;
  /** Ruta a mano o la que informó la cámara por ONVIF. Si falta, la de la marca. */
  ruta?: string | null;
}): string {
  const m = marcaDe(o.marca);
  const host = o.host.includes(":") && !o.host.startsWith("[") ? `[${o.host}]` : o.host;
  if (!o.ruta && m.credencialesEnRuta && m.ruta) {
    return `rtsp://${host}:${o.puerto}${m.ruta(o.calidad, o.usuario, o.password)}`;
  }
  const ruta = o.ruta ? soloRuta(o.ruta) : m.ruta ? m.ruta(o.calidad, o.usuario, o.password) : "/";
  const credenciales = o.usuario ? `${enc(o.usuario)}:${enc(o.password)}@` : "";
  return `rtsp://${credenciales}${host}:${o.puerto}${ruta}`;
}
