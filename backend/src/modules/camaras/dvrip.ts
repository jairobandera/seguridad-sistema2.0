import crypto from "crypto";
import net from "net";

/**
 * Cliente del protocolo propio de las cámaras Xiongmai (app ICSee / XMEye), llamado "DVRIP" o "Sofia".
 * Las ICSee nuevas (como la Testigo T889) traen cerrados RTSP (554) y ONVIF (8899): solo abren el 34567.
 * Por acá va el giro y las posiciones; el video lo trae go2rtc con su fuente dvrip://.
 *
 * Paquete: cabecera de 20 bytes (little-endian) + JSON + "\n\0"
 *   0: 0xFF | 1: versión 0 | 2-3: reservado | 4-7: sesión | 8-11: secuencia | 12-13: reservado
 *   14-15: código de mensaje | 16-19: largo de los datos
 * La respuesta a un mensaje N viene con código N+1 y "Ret": 100 si salió bien.
 */

export type CodigoErrorDvrip = "sin_conexion" | "auth" | "respuesta";

export class ErrorDvrip extends Error {
  constructor(
    mensaje: string,
    public codigo: CodigoErrorDvrip,
    /** Código "Ret" que mandó la cámara, si respondió */
    public ret?: number,
  ) {
    super(mensaje);
  }
}

export const MENSAJES = { LOGIN: 1000, KEEPALIVE: 1006, SYSINFO: 1020, GUARDAR_CONFIG: 1040, LEER_CONFIG: 1042, PTZ: 1400, REPRODUCIR: 1420, RECLAMAR: 1424, ARCHIVOS: 1440, HORA: 1452, DISCO: 1460 } as const;

// Video de una grabación: 1422 al reproducir, 1426 al descargar
export const CODIGOS_VIDEO_GRABADO = [1422, 1426];

// Respuestas que son "salió bien": 110 y 111 = búsqueda de archivos completa / en partes; 150 = bien, tras reiniciar
const RET_OK = [100, 110, 111, 150, 515];

const ALFABETO = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Hash de la contraseña que usan estas cámaras (MD5 resumido a 8 caracteres). Vacía → "tlJwpbo6". */
export function hashSofia(password: string): string {
  const md5 = crypto.createHash("md5").update(password, "utf8").digest();
  let out = "";
  for (let i = 0; i < 8; i++) out += ALFABETO[(md5[2 * i] + md5[2 * i + 1]) % 62];
  return out;
}

export const textoSesion = (sesion: number) => `0x${sesion.toString(16).toUpperCase().padStart(8, "0")}`;

export function armarPaquete(sesion: number, secuencia: number, codigo: number, datos: object): Buffer {
  const json = Buffer.from(JSON.stringify(datos), "utf8");
  const cab = Buffer.alloc(20);
  cab.writeUInt8(0xff, 0);
  cab.writeUInt32LE(sesion >>> 0, 4);
  cab.writeUInt32LE(secuencia >>> 0, 8);
  cab.writeUInt16LE(codigo, 14);
  cab.writeUInt32LE(json.length + 2, 16);
  return Buffer.concat([cab, json, Buffer.from([0x0a, 0x00])]);
}

export interface PaqueteDvrip {
  sesion: number;
  secuencia: number;
  codigo: number;
  datos: Record<string, unknown> | null;
  /** Solo en los paquetes de video grabado: los bytes tal cual (vacío = terminó el archivo) */
  video?: Buffer;
}

/** Separa los paquetes completos de lo que llegó por TCP (puede venir partido o varios juntos). */
export function leerPaquetes(buf: Buffer): { paquetes: PaqueteDvrip[]; resto: Buffer } {
  const paquetes: PaqueteDvrip[] = [];
  let pos = 0;
  while (buf.length - pos >= 20) {
    if (buf[pos] !== 0xff) throw new ErrorDvrip("La cámara respondió algo que no es su protocolo", "respuesta");
    const largo = buf.readUInt32LE(pos + 16);
    if (buf.length - pos < 20 + largo) break;
    const sesion = buf.readUInt32LE(pos + 4);
    const secuencia = buf.readUInt32LE(pos + 8);
    const codigo = buf.readUInt16LE(pos + 14);
    const crudo = buf.subarray(pos + 20, pos + 20 + largo);
    pos += 20 + largo;
    if (CODIGOS_VIDEO_GRABADO.includes(codigo)) {
      paquetes.push({ sesion, secuencia, codigo, datos: null, video: crudo });
      continue;
    }
    const cuerpo = crudo.toString("utf8").replace(/[\n\0\s]+$/, "");
    let datos: Record<string, unknown> | null = null;
    try {
      datos = cuerpo ? (JSON.parse(cuerpo) as Record<string, unknown>) : null;
    } catch {
      datos = null;
    }
    paquetes.push({ sesion, secuencia, codigo, datos });
  }
  return { paquetes, resto: buf.subarray(pos) };
}

/**
 * Comando de giro según la dirección (como se ve en la imagen). Estas cámaras tienen izquierda y derecha al revés: con
 * "DirectionLeft" la imagen se va a la derecha (medido en dos T889). Arriba y abajo están bien.
 * (x: -1 izq / 1 der; y: -1 abajo / 1 arriba; zoom: -1 alejar / 1 acercar)
 */
export function comandoMovimiento(x: number, y: number, zoom: number): string | null {
  if (zoom > 0.1) return "ZoomTile";
  if (zoom < -0.1) return "ZoomWide";
  const h = x > 0.2 ? "Left" : x < -0.2 ? "Right" : "";
  const v = y > 0.2 ? "Up" : y < -0.2 ? "Down" : "";
  if (!h && !v) return null;
  return `Direction${h}${v}`; // DirectionRight, DirectionUp, DirectionRightUp...
}

// "Preset" en un comando de dirección: 65535 = empezar a moverse; -1 = frenar
export const PRESET_EMPEZAR = 65535;
export const PRESET_FRENAR = -1;
const VELOCIDAD = 5;

export interface OpcionesDvrip {
  host: string;
  puerto: number;
  usuario: string;
  password: string;
  timeoutMs?: number;
  /** Se cierra la conexión pasado este tiempo sin uso */
  inactividadMs?: number;
  /** Para ver grabaciones: recibe el video a medida que llega */
  alVideo?: (datos: Buffer) => void;
  /** Se cortó la conexión sin que se haya pedido */
  alCortar?: () => void;
}

type Pendiente = { codigo: number; resolve: (p: PaqueteDvrip) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * Una conexión por cámara que queda abierta un rato (así girar responde rápido) y se cierra sola si no se usa.
 * Los pedidos van de a uno (la cámara responde en orden).
 */
export class ClienteDvrip {
  private socket: net.Socket | null = null;
  private sesion = 0;
  private secuencia = 0;
  private buffer: Buffer = Buffer.alloc(0);
  private pendiente: Pendiente | null = null;
  private listo: Promise<void> | null = null;
  private cola: Promise<unknown> = Promise.resolve();
  private latido: NodeJS.Timeout | null = null;
  private inactividad: NodeJS.Timeout | null = null;
  private ultimoMovimiento: string | null = null;
  private ultimoEnvio = 0;
  private cerrando = false;
  private readonly timeoutMs: number;
  private readonly inactividadMs: number;

  constructor(private readonly o: OpcionesDvrip) {
    this.timeoutMs = o.timeoutMs ?? 6000;
    this.inactividadMs = o.inactividadMs ?? 180_000;
  }

  private conectar(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: this.o.host, port: this.o.puerto });
      const fallo = () => {
        s.destroy();
        reject(
          new ErrorDvrip(
            "No se pudo conectar con la cámara. Revisá la IP, el puerto y que esté abierto en el router.",
            "sin_conexion",
          ),
        );
      };
      s.setTimeout(this.timeoutMs, fallo);
      s.once("error", fallo);
      s.once("connect", () => {
        s.setTimeout(0);
        s.removeListener("error", fallo);
        s.setNoDelay(true);
        this.socket = s;
        this.buffer = Buffer.alloc(0);
        s.on("data", (d) => this.alRecibir(d));
        s.on("error", () => this.limpiar(new ErrorDvrip("Se cortó la conexión con la cámara", "sin_conexion")));
        s.on("close", () => this.limpiar(new ErrorDvrip("Se cortó la conexión con la cámara", "sin_conexion")));
        resolve();
      });
    });
  }

  private alRecibir(d: Buffer) {
    this.buffer = Buffer.concat([this.buffer, d]);
    let r: ReturnType<typeof leerPaquetes>;
    try {
      r = leerPaquetes(this.buffer);
    } catch (err) {
      return this.limpiar(err as Error);
    }
    this.buffer = r.resto;
    for (const p of r.paquetes) {
      if (p.video) {
        this.o.alVideo?.(p.video);
        continue;
      }
      // Respuesta a lo que pedimos = código + 1. Otros avisos de la cámara se ignoran.
      if (this.pendiente && p.codigo === this.pendiente.codigo + 1) {
        const { resolve, timer } = this.pendiente;
        clearTimeout(timer);
        this.pendiente = null;
        resolve(p);
      }
    }
  }

  private limpiar(err: Error) {
    if (this.latido) clearInterval(this.latido);
    if (this.inactividad) clearTimeout(this.inactividad);
    this.latido = this.inactividad = null;
    const estabaConectado = !!this.socket;
    this.socket?.destroy();
    this.socket = null;
    this.listo = null;
    this.sesion = 0;
    if (this.pendiente) {
      clearTimeout(this.pendiente.timer);
      this.pendiente.reject(err);
      this.pendiente = null;
    }
    if (estabaConectado && !this.cerrando) this.o.alCortar?.();
  }

  /** Manda algo sin esperar la respuesta. */
  mandar(codigo: number, nombre: string, datos?: object) {
    this.socket?.write(
      armarPaquete(this.sesion, this.secuencia++, codigo, { Name: nombre, SessionID: textoSesion(this.sesion), ...(datos ? { [nombre]: datos } : {}) }),
    );
  }

  /** Frena o retoma la llegada de video: mientras está en pausa, la cámara espera. */
  pausarLectura(pausa: boolean) {
    if (pausa) this.socket?.pause();
    else this.socket?.resume();
  }

  private enviar(codigo: number, datos: object): Promise<PaqueteDvrip> {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new ErrorDvrip("Sin conexión con la cámara", "sin_conexion"));
      const timer = setTimeout(() => {
        this.pendiente = null;
        reject(new ErrorDvrip("La cámara no respondió a tiempo", "sin_conexion"));
        this.limpiar(new ErrorDvrip("La cámara no respondió a tiempo", "sin_conexion"));
      }, this.timeoutMs);
      this.pendiente = { codigo, resolve, reject, timer };
      this.socket.write(armarPaquete(this.sesion, this.secuencia++, codigo, datos));
    });
  }

  private async iniciar(): Promise<void> {
    await this.conectar();
    const r = await this.enviar(MENSAJES.LOGIN, {
      EncryptType: "MD5",
      LoginType: "DVRIP-Web",
      PassWord: hashSofia(this.o.password),
      UserName: this.o.usuario,
    });
    const ret = Number(r.datos?.Ret);
    if (ret !== 100) {
      this.limpiar(new ErrorDvrip("Login rechazado", "auth"));
      if ([106, 203].includes(ret)) throw new ErrorDvrip("La cámara rechazó el usuario o la contraseña", "auth");
      if (ret === 205) throw new ErrorDvrip("La cámara bloqueó el usuario por intentos fallidos: esperá unos minutos", "auth");
      throw new ErrorDvrip(`La cámara no aceptó el inicio de sesión (código ${Number.isFinite(ret) ? ret : "desconocido"})`, "auth");
    }
    this.sesion = parseInt(String(r.datos?.SessionID ?? "0"), 16) || r.sesion;
    const cadaSeg = Math.max(5, Number(r.datos?.AliveInterval) || 20);
    this.latido = setInterval(() => {
      // Viendo una grabación la respuesta queda detrás del video (o en pausa): no se espera
      if (this.o.alVideo) return this.mandar(MENSAJES.KEEPALIVE, "KeepAlive");
      void this.enCola(() => this.enviar(MENSAJES.KEEPALIVE, { Name: "KeepAlive", SessionID: textoSesion(this.sesion) })).catch(() => {});
    }, cadaSeg * 1000);
  }

  private enCola<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.cola.then(fn, fn);
    this.cola = r.catch(() => {});
    return r;
  }

  private reprogramarCierre() {
    if (this.inactividad) clearTimeout(this.inactividad);
    this.inactividad = setTimeout(() => this.cerrar(), this.inactividadMs);
  }

  /** Manda un comando con nombre (conecta e inicia sesión si hace falta; reintenta una vez si se había cortado). */
  async pedir(codigo: number, nombre: string, datos?: object): Promise<Record<string, unknown>> {
    const hacer = async () => {
      if (!this.listo) this.listo = this.iniciar().catch((e) => {
        this.listo = null;
        throw e;
      });
      await this.listo;
      const r = await this.enviar(codigo, { Name: nombre, SessionID: textoSesion(this.sesion), ...(datos ? { [nombre]: datos } : {}) });
      const ret = Number(r.datos?.Ret);
      if (Number.isFinite(ret) && !RET_OK.includes(ret)) {
        throw new ErrorDvrip(`La cámara respondió con un error (código ${ret})`, "respuesta", ret);
      }
      this.reprogramarCierre();
      return r.datos ?? {};
    };
    return this.enCola(async () => {
      try {
        return await hacer();
      } catch (err) {
        // Conexión vieja que la cámara ya había cerrado: se reintenta una vez
        if (err instanceof ErrorDvrip && err.codigo === "sin_conexion" && this.sesion === 0 && this.listo === null) {
          return hacer();
        }
        throw err;
      }
    });
  }

  async info(): Promise<{ fabricante: string | null; modelo: string | null; firmware: string | null }> {
    const r = await this.pedir(MENSAJES.SYSINFO, "SystemInfo");
    const si = (r.SystemInfo ?? {}) as Record<string, unknown>;
    return {
      fabricante: "Xiongmai (ICSee)",
      modelo: (si.HardWare as string) ?? null,
      firmware: (si.SoftWareVersion as string) ?? null,
    };
  }

  /** Una parte de la configuración de la cámara, tal cual la manda. */
  async leerConfig(nombre: string): Promise<unknown> {
    return (await this.pedir(MENSAJES.LEER_CONFIG, nombre))[nombre];
  }

  async guardarConfig(nombre: string, valor: object): Promise<void> {
    await this.pedir(MENSAJES.GUARDAR_CONFIG, nombre, valor);
  }

  private ptz(comando: string, preset: number) {
    return this.pedir(MENSAJES.PTZ, "OPPTZControl", {
      Command: comando,
      Parameter: {
        AUX: { Number: 0, Status: "On" },
        Channel: 0,
        MenuOpts: "Enter",
        POINT: { bottom: 0, left: 0, right: 0, top: 0 },
        Pattern: "SetBegin",
        Preset: preset,
        Step: VELOCIDAD,
        Tour: 0,
      },
    });
  }

  async mover(x: number, y: number, zoom: number): Promise<void> {
    const comando = comandoMovimiento(x, y, zoom);
    if (!comando) return this.detener();
    // La cámara sigue girando sola hasta que le digan que frene: repetir la misma orden solo llena la fila
    // (y la orden de frenar quedaría esperando detrás). Se refresca cada 4 s por las dudas.
    if (comando === this.ultimoMovimiento && Date.now() - this.ultimoEnvio < 4000) return;
    // Si cambia de dirección sin soltar, primero se frena la anterior
    if (this.ultimoMovimiento && this.ultimoMovimiento !== comando) await this.ptz(this.ultimoMovimiento, PRESET_FRENAR);
    this.ultimoMovimiento = comando;
    this.ultimoEnvio = Date.now();
    await this.ptz(comando, PRESET_EMPEZAR);
  }

  async detener(): Promise<void> {
    const comando = this.ultimoMovimiento ?? "DirectionUp";
    this.ultimoMovimiento = null;
    this.ultimoEnvio = 0;
    await this.ptz(comando, PRESET_FRENAR);
  }

  irAPosicion(n: number) {
    return this.ptz("GotoPreset", n).then(() => undefined);
  }

  /** Números de las posiciones guardadas en la cámara. null = no lo informa. */
  async posiciones(): Promise<number[] | null> {
    let lista: unknown;
    try {
      lista = await this.leerConfig("Uart.PTZPreset"); // [[{ Id, PresetName }]]: una lista por canal
    } catch (err) {
      if (err instanceof ErrorDvrip && err.codigo === "respuesta") return null;
      throw err;
    }
    if (!Array.isArray(lista)) return null;
    return ((lista[0] ?? []) as { Id?: number }[]).map((p) => Number(p?.Id)).filter(Number.isInteger).sort((a, b) => a - b);
  }

  guardarPosicion(n: number) {
    return this.ptz("SetPreset", n).then(() => undefined);
  }

  cerrar() {
    this.cerrando = true;
    this.limpiar(new ErrorDvrip("Conexión cerrada", "sin_conexion"));
    this.cerrando = false;
  }
}
