/**
 * Marcas con su configuración conocida. "Testigo" (T889 y otras) usa el sistema Xiongmai de la app ICSee/XMEye.
 * - protocolo "dvrip": ICSee nuevas que solo abren el puerto 34567 (sin RTSP ni ONVIF). Video y giro van por ahí;
 *   `puertoRtsp` guarda ese puerto y `puertoOnvif` queda en null.
 * - puertoOnvif null (en RTSP) = no tiene control ONVIF (no gira).
 * - ruta null = la dirección del video se le pide a la cámara por ONVIF (o se escribe a mano).
 */
export type Calidad = "ALTA" | "BAJA";

export interface Marca {
  nombre: string;
  protocolo: "rtsp" | "dvrip";
  puertoRtsp: number;
  puertoOnvif: number | null;
  usuario: string;
  ruta: ((calidad: Calidad, usuario: string, password: string) => string) | null;
  /** El usuario y la clave van dentro de la ruta (Xiongmai) y no como usuario:clave@ */
  credencialesEnRuta?: boolean;
}

const enc = encodeURIComponent;

export const MARCAS = {
  ICSEE_DVRIP: {
    nombre: "Testigo / ICSee (puerto 34567)",
    protocolo: "dvrip",
    puertoRtsp: 34567,
    puertoOnvif: null,
    // Cada cámara tiene su propio usuario: ICSee → Acerca del dispositivo → "Nombre de inicio de sesión"
    usuario: "",
    ruta: null,
  },
  ICSEE: {
    nombre: "ICSee con RTSP/ONVIF",
    protocolo: "rtsp",
    puertoRtsp: 554,
    puertoOnvif: 8899,
    usuario: "admin",
    ruta: (c, u, p) => `/user=${enc(u)}&password=${enc(p)}&channel=1&stream=${c === "BAJA" ? 1 : 0}.sdp?real_stream`,
    credencialesEnRuta: true,
  },
  HIKVISION: {
    nombre: "Hikvision / Ezviz",
    protocolo: "rtsp",
    puertoRtsp: 554,
    puertoOnvif: 80,
    usuario: "admin",
    ruta: (c) => `/Streaming/Channels/${c === "BAJA" ? 102 : 101}`,
  },
  DAHUA: {
    nombre: "Dahua / Imou",
    protocolo: "rtsp",
    puertoRtsp: 554,
    puertoOnvif: 80,
    usuario: "admin",
    ruta: (c) => `/cam/realmonitor?channel=1&subtype=${c === "BAJA" ? 1 : 0}`,
  },
  TAPO: {
    nombre: "TP-Link Tapo",
    protocolo: "rtsp",
    puertoRtsp: 554,
    puertoOnvif: 2020,
    usuario: "",
    ruta: (c) => `/${c === "BAJA" ? "stream2" : "stream1"}`,
  },
  ONVIF: { nombre: "Otra marca (ONVIF)", protocolo: "rtsp", puertoRtsp: 554, puertoOnvif: 80, usuario: "admin", ruta: null },
  RTSP: { nombre: "Solo video (RTSP a mano)", protocolo: "rtsp", puertoRtsp: 554, puertoOnvif: null, usuario: "admin", ruta: null },
} satisfies Record<string, Marca>;

export type CodigoMarca = keyof typeof MARCAS;
export const CODIGOS_MARCA = Object.keys(MARCAS) as [CodigoMarca, ...CodigoMarca[]];

export const esDvrip = (codigo: string) => marcaDe(codigo).protocolo === "dvrip";

export function marcaDe(codigo: string): Marca {
  return (MARCAS as Record<string, Marca>)[codigo] ?? MARCAS.ONVIF;
}

/** "rtsp://1.2.3.4:554/stream1?x" o "/stream1?x" → "/stream1?x" (nos quedamos con la ruta). */
export function soloRuta(rutaOUrl: string): string {
  const sinEsquema = rutaOUrl.trim().replace(/^rtsps?:\/\/[^/]*/i, "");
  if (!sinEsquema) return "/";
  return sinEsquema.startsWith("/") ? sinEsquema : `/${sinEsquema}`;
}

/** Arma la dirección del video (RTSP o dvrip://) con la IP y el puerto por los que llegamos a la cámara. */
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
  if (m.protocolo === "dvrip") {
    // Fuente dvrip:// de go2rtc (protocolo propio de Xiongmai). subtype 0 = calidad principal, 1 = secundaria
    return `dvrip://${enc(o.usuario)}:${enc(o.password)}@${host}:${o.puerto}?channel=0&subtype=${o.calidad === "BAJA" ? 1 : 0}`;
  }
  if (!o.ruta && m.credencialesEnRuta && m.ruta) {
    return `rtsp://${host}:${o.puerto}${m.ruta(o.calidad, o.usuario, o.password)}`;
  }
  const ruta = o.ruta ? soloRuta(o.ruta) : m.ruta ? m.ruta(o.calidad, o.usuario, o.password) : "/";
  const credenciales = o.usuario ? `${enc(o.usuario)}:${enc(o.password)}@` : "";
  return `rtsp://${credenciales}${host}:${o.puerto}${ruta}`;
}
