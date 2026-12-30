import { ClienteDvrip, ErrorDvrip } from "./dvrip";

/**
 * Ajustes propios de la cámara que se manejan desde el visor (solo ICSee por el 34567): detección de movimiento y luz
 * blanca. Se lee la configuración entera, se cambia un solo dato y se escribe: lo demás queda como estaba.
 */
export type Luz = "APAGADA" | "AUTOMATICA" | "PRENDIDA";

export interface AjustesCamara {
  /** null = la cámara no lo permite. Con esto apagado la cámara tampoco graba (graba por movimiento) */
  movimiento: boolean | null;
  /** null = no tiene luz. AUTOMATICA = se prende de noche si detecta a alguien. OTRO = un modo elegido en ICSee */
  luz: Luz | "OTRO" | null;
}

export const SIN_AJUSTES: AjustesCamara = { movimiento: null, luz: null };

const MOVIMIENTO = "Detect.MotionDetect";
const LUZ = "Camera.WhiteLight";
const MODOS: Record<Luz, string> = { APAGADA: "Close", AUTOMATICA: "Intelligent", PRENDIDA: "KeepOpen" };

type ConfigMovimiento = { Enable?: boolean }[];
type ConfigLuz = { WorkMode?: string };

/** null = la cámara no tiene esa configuración. */
async function leer<T>(cam: ClienteDvrip, nombre: string): Promise<T | null> {
  try {
    return ((await cam.leerConfig(nombre)) as T | undefined) ?? null;
  } catch (err) {
    if (err instanceof ErrorDvrip && err.codigo === "respuesta") return null;
    throw err;
  }
}

const estadoMovimiento = (c: ConfigMovimiento | null) => (Array.isArray(c) && typeof c[0]?.Enable === "boolean" ? c[0].Enable : null);

function estadoLuz(c: ConfigLuz | null): AjustesCamara["luz"] {
  if (!c?.WorkMode) return null;
  return (Object.keys(MODOS) as Luz[]).find((l) => MODOS[l] === c.WorkMode) ?? "OTRO";
}

export async function leerAjustes(cam: ClienteDvrip): Promise<AjustesCamara> {
  return {
    movimiento: estadoMovimiento(await leer<ConfigMovimiento>(cam, MOVIMIENTO)),
    luz: estadoLuz(await leer<ConfigLuz>(cam, LUZ)),
  };
}

/** Cambia lo pedido y devuelve cómo quedó según la cámara (se vuelve a leer: así se sabe que lo aplicó). */
export async function cambiarAjustes(cam: ClienteDvrip, cambios: { movimiento?: boolean; luz?: Luz }): Promise<AjustesCamara> {
  if (cambios.movimiento !== undefined) {
    const c = await leer<ConfigMovimiento>(cam, MOVIMIENTO);
    if (estadoMovimiento(c) === null) throw new ErrorDvrip("Esta cámara no permite cambiar la detección de movimiento", "respuesta");
    await cam.guardarConfig(MOVIMIENTO, c!.map((x) => ({ ...x, Enable: cambios.movimiento })));
  }
  if (cambios.luz !== undefined) {
    const c = await leer<ConfigLuz>(cam, LUZ);
    if (estadoLuz(c) === null) throw new ErrorDvrip("Esta cámara no tiene luz para manejar", "respuesta");
    await cam.guardarConfig(LUZ, { ...c, WorkMode: MODOS[cambios.luz] });
  }
  const quedo = await leerAjustes(cam);
  if (
    (cambios.movimiento !== undefined && quedo.movimiento !== cambios.movimiento) ||
    (cambios.luz !== undefined && quedo.luz !== cambios.luz)
  ) {
    throw new ErrorDvrip("La cámara no guardó el cambio. Probá de nuevo.", "respuesta");
  }
  return quedo;
}
