import { ClienteDvrip, ErrorDvrip, MENSAJES } from "./dvrip";

/** Señal WiFi que mide la propia cámara (solo ICSee por el 34567). */
export interface SenalCamara {
  /** SIN_CONEXION = la cámara no responde. null = no lo informa (otra marca o un firmware distinto) */
  conexion: "WIFI" | "CABLE" | "SIN_CONEXION" | null;
  /** 1 a 100, tal cual lo da la cámara. Solo con WIFI */
  senal: number | null;
}

export const NO_INFORMA: SenalCamara = { conexion: null, senal: null };

/** `{ SignalLevel: 78, Eth0Status: 0, WlanStatus: 1, WlanMac }`. Lo que no se entiende queda en "no informa": no se inventa. */
export function interpretarSenal(r: unknown): SenalCamara {
  if (!r || typeof r !== "object") return NO_INFORMA;
  const { SignalLevel, Eth0Status, WlanStatus } = r as Record<string, unknown>;
  // Con el cable puesto, el WiFi no importa aunque también esté conectado
  if (Number(Eth0Status) === 1) return { conexion: "CABLE", senal: null };
  if (WlanStatus !== undefined && Number(WlanStatus) !== 1) return NO_INFORMA;
  // Un 0 respondiendo por WiFi no puede ser: es que no lo mide
  if (typeof SignalLevel !== "number" || !(SignalLevel > 0 && SignalLevel <= 100)) return NO_INFORMA;
  return { conexion: "WIFI", senal: Math.round(SignalLevel) };
}

export async function leerSenal(cam: ClienteDvrip): Promise<SenalCamara> {
  try {
    return interpretarSenal((await cam.pedir(MENSAJES.SYSINFO, "WifiRouteInfo")).WifiRouteInfo);
  } catch (err) {
    if (err instanceof ErrorDvrip && err.codigo === "respuesta") return NO_INFORMA;
    if (err instanceof ErrorDvrip && err.codigo === "sin_conexion") return { conexion: "SIN_CONEXION", senal: null };
    throw err;
  }
}
