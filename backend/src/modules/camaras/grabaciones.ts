import { ClienteDvrip, ErrorDvrip, MENSAJES, OpcionesDvrip } from "./dvrip";
import { aAvcc, codecDe, CuadroMp4, ESCALA, pedazo, segmentoInicial, separarNal, tipoNal } from "./mp4";

/**
 * Grabaciones guardadas en la tarjeta SD de la cámara ("Memoria interna"), por el protocolo de ICSee (34567).
 * Nada se guarda en el servidor: se le pide a la cámara y se le pasa a la app.
 *
 * Todas las horas son las del reloj de la cámara, como texto "AAAA-MM-DD HH:MM:SS" sin zona horaria.
 */

export const REGEX_MOMENTO = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** Texto de la cámara ↔ número, solo para comparar y sumar (no es una hora UTC real). */
export const aMs = (t: string) => Date.parse(`${t.replace(" ", "T")}Z`);
export const aTexto = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

export interface Archivo {
  nombre: string;
  desde: string;
  hasta: string;
}

export interface Memoria {
  totalMb: number;
  libreMb: number;
  /** Desde cuándo hay grabaciones (null = todavía no hay) */
  desde: string | null;
}

type PedidorDvrip = Pick<ClienteDvrip, "pedir">;

const POR_PAGINA = 64; // la cámara devuelve como mucho 64 archivos por pedido
const MAX_PAGINAS = 60;
const SIN_ARCHIVOS = [109, 119];

/** Una página de archivos (los primeros 64 del rango, en orden). Lista vacía = no hay nada grabado. */
async function pedirArchivos(cliente: PedidorDvrip, desde: string, hasta: string) {
  try {
    const r = await cliente.pedir(MENSAJES.ARCHIVOS, "OPFileQuery", {
      BeginTime: desde,
      EndTime: hasta,
      Channel: 0,
      DriverTypeMask: "0x0000FFFF",
      Event: "*",
      StreamType: "0x00000000",
      Type: "h264",
    });
    return (Array.isArray(r.OPFileQuery) ? r.OPFileQuery : []) as { FileName?: string; BeginTime?: string; EndTime?: string }[];
  } catch (err) {
    if (err instanceof ErrorDvrip && err.ret !== undefined && SIN_ARCHIVOS.includes(err.ret)) return [];
    throw err;
  }
}

const diaSiguiente = (fecha: string) => aTexto(aMs(`${fecha} 00:00:00`) + 24 * 3_600_000).slice(0, 10);

/**
 * Días de un mes ("AAAA-MM") con algo grabado. Apenas aparece un día se salta al siguiente, sin recorrer todos sus
 * archivos: son como mucho tantos pedidos como días con grabaciones, más uno.
 */
export async function diasDelMes(cliente: PedidorDvrip, mes: string): Promise<string[]> {
  const dias = new Set<string>();
  const fin = aTexto(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 1) - 1000);
  for (let dia = `${mes}-01`; dia <= fin.slice(0, 10); ) {
    const lista = await pedirArchivos(cliente, `${dia} 00:00:00`, fin);
    let ultimo = dia;
    for (const a of lista) {
      if (!REGEX_MOMENTO.test(a.BeginTime ?? "") || !REGEX_MOMENTO.test(a.EndTime ?? "") || a.EndTime! <= a.BeginTime!) continue;
      // Un archivo puede pasar la medianoche: cuenta para los dos días
      for (const f of [a.BeginTime!.slice(0, 10), aTexto(aMs(a.EndTime!) - 1000).slice(0, 10)]) {
        if (f.startsWith(mes)) dias.add(f);
        if (f > ultimo) ultimo = f;
      }
    }
    if (lista.length < POR_PAGINA) break;
    dia = diaSiguiente(ultimo);
  }
  return [...dias].sort();
}

/** Archivos grabados que tocan ese día, ordenados. */
export const archivosDelDia = (cliente: PedidorDvrip, fecha: string) => archivosEntre(cliente, `${fecha} 00:00:00`, `${fecha} 23:59:59`);

/** Archivos grabados que tocan ese rango, ordenados (los primeros `paginas` × 64). */
export async function archivosEntre(cliente: PedidorDvrip, inicio: string, fin: string, paginas = MAX_PAGINAS): Promise<Archivo[]> {
  const vistos = new Map<string, Archivo>();
  let desde = inicio;
  for (let i = 0; i < paginas; i++) {
    const lista = await pedirArchivos(cliente, desde, fin);
    const antes = vistos.size;
    for (const a of lista) {
      if (!a.FileName || !REGEX_MOMENTO.test(a.BeginTime ?? "") || !REGEX_MOMENTO.test(a.EndTime ?? "")) continue;
      vistos.set(a.FileName, { nombre: a.FileName, desde: a.BeginTime!, hasta: a.EndTime! });
    }
    if (lista.length < POR_PAGINA || vistos.size === antes) break;
    desde = lista[lista.length - 1].BeginTime ?? fin;
  }
  return [...vistos.values()]
    .filter((a) => a.hasta > inicio && a.desde <= fin && a.hasta > a.desde)
    .sort((a, b) => a.desde.localeCompare(b.desde));
}

/** Junta los archivos pegados (la cámara corta uno nuevo cada tanto) para dibujar la barra de tiempo. */
export function juntarTramos(archivos: Archivo[], separacionSeg = 3): { desde: string; hasta: string }[] {
  const out: { desde: string; hasta: string }[] = [];
  for (const a of archivos) {
    const ultimo = out[out.length - 1];
    if (ultimo && aMs(a.desde) - aMs(ultimo.hasta) <= separacionSeg * 1000) {
      if (a.hasta > ultimo.hasta) ultimo.hasta = a.hasta;
    } else out.push({ desde: a.desde, hasta: a.hasta });
  }
  return out;
}

/** Qué hora marca la cámara (reloj de la casa, sin zona horaria), en ms como `aMs`. */
export async function horaDeCamara(cliente: PedidorDvrip): Promise<number> {
  const { OPTimeQuery: hora } = await cliente.pedir(MENSAJES.HORA, "OPTimeQuery");
  if (typeof hora !== "string" || !REGEX_MOMENTO.test(hora)) throw new ErrorDvrip("La cámara no informó su hora", "respuesta");
  return aMs(hora);
}

const hexMb = (v: unknown) => (typeof v === "string" ? parseInt(v, 16) : Number(v)) || 0;

/** Estado de la tarjeta SD. null = la cámara no tiene tarjeta (o no la reconoce). */
export async function memoriaDe(cliente: PedidorDvrip): Promise<Memoria | null> {
  const r = await cliente.pedir(MENSAJES.SYSINFO, "StorageInfo");
  const discos = (Array.isArray(r.StorageInfo) ? r.StorageInfo : []) as { Partition?: Record<string, unknown>[] }[];
  // "DirverType" (así lo escribe la cámara) 0 = video; las otras particiones son fotos
  const video = discos.flatMap((d) => d.Partition ?? []).filter((p) => Number(p.DirverType) === 0 && hexMb(p.TotalSpace) > 0);
  if (!video.length) return null;
  const inicios = video
    .flatMap((p) => [p.OldStartTime, p.NewStartTime])
    .filter((t): t is string => typeof t === "string" && REGEX_MOMENTO.test(t) && t >= "2010")
    .sort();
  return {
    totalMb: video.reduce((n, p) => n + hexMb(p.TotalSpace), 0),
    libreMb: video.reduce((n, p) => n + hexMb(p.RemainSpace), 0),
    desde: inicios[0] ?? null,
  };
}

/** Borra TODAS las grabaciones de la tarjeta (la formatea). No se puede deshacer. */
export async function vaciarTarjeta(cliente: PedidorDvrip): Promise<void> {
  await cliente.pedir(MENSAJES.DISCO, "OPStorageManager", { Action: "Clear", PartNo: 0, SerialNo: 0, Type: "Data" });
}

// ---------------------------------------------------------------------------
// Video de la cámara → cuadros
// ---------------------------------------------------------------------------
export type Cuadro =
  | { tipo: "completo"; datos: Buffer; crudo: Buffer; fps: number; ancho: number; alto: number; momento: string; h264: boolean }
  /** `crudo` = el cuadro con su cabecera, tal cual lo mandó la cámara (así se guarda en la memoria externa) */
  | { tipo: "parcial"; datos: Buffer; crudo: Buffer };

const MAX_CUADRO = 8 * 1024 * 1024;

/**
 * Separa los cuadros del formato de Xiongmai. Cada uno empieza con 00 00 01 y un código:
 *   FC = imagen completa (16 bytes de cabecera, con fecha y tamaño) · FD = parcial (8 bytes) · FA = sonido · F9 = datos
 * El sonido se descarta a propósito.
 */
export class SeparadorCuadros {
  private buffer: Buffer = Buffer.alloc(0);

  agregar(datos: Buffer): Cuadro[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, datos]) : Buffer.from(datos);
    const b = this.buffer;
    const out: Cuadro[] = [];
    let i = 0;
    while (b.length - i >= 16) {
      const codigo = b.readUInt32BE(i);
      const cabecera = codigo === 0x1fc || codigo === 0x1fe ? 16 : codigo === 0x1fd || codigo === 0x1fa || codigo === 0x1f9 ? 8 : 0;
      if (!cabecera) {
        i++;
        continue;
      }
      const largo = cabecera === 16 ? b.readUInt32LE(i + 12) : codigo === 0x1fd ? b.readUInt32LE(i + 4) : b.readUInt16LE(i + 6);
      if (largo > MAX_CUADRO) {
        i++;
        continue;
      }
      if (b.length - i < cabecera + largo) break;
      const cuerpo = b.subarray(i + cabecera, i + cabecera + largo);
      const crudo = b.subarray(i, i + cabecera + largo);
      if (codigo === 0x1fc) {
        const t = b.readUInt32LE(i + 8);
        const d2 = (n: number) => String(n).padStart(2, "0");
        out.push({
          tipo: "completo",
          datos: cuerpo,
          crudo,
          h264: b[i + 4] === 2,
          fps: b[i + 5] >= 1 && b[i + 5] <= 60 ? b[i + 5] : 10,
          ancho: b[i + 6] * 8,
          alto: b[i + 7] * 8,
          momento: `${2000 + (t >>> 26)}-${d2((t >>> 22) & 15)}-${d2((t >>> 17) & 31)} ${d2((t >>> 12) & 31)}:${d2((t >>> 6) & 63)}:${d2(t & 63)}`,
        });
      } else if (codigo === 0x1fd) out.push({ tipo: "parcial", datos: cuerpo, crudo });
      i += cabecera + largo;
    }
    this.buffer = b.subarray(i);
    return out;
  }
}

export type SalidaVideo =
  /** Códec: va antes del primer video y si cambia */
  | { tipo: "formato"; mime: string }
  /** En el segundo `m` del video, el reloj de la cámara marcaba `r` */
  | { tipo: "hora"; m: number; r: string }
  | { tipo: "video"; datos: Buffer };

/**
 * Convierte cuadros en pedazos fMP4. El video sale todo seguido aunque entre archivos haya huecos (los ratos sin
 * movimiento se saltean): la hora real de cada parte se avisa aparte.
 */
export class ConversorGrabacion {
  private sps: Buffer | null = null;
  private pps: Buffer | null = null;
  private reloj = 0;
  private numero = 1;
  private fps = 10;
  private grupo: CuadroMp4[] = [];
  private inicioGrupo = 0;
  private empezo = false;

  /** Al empezar otro archivo: hasta el próximo cuadro completo no se puede mostrar nada. */
  nuevoArchivo(): SalidaVideo[] {
    const out = this.cerrarGrupo();
    this.empezo = false;
    return out;
  }

  agregar(c: Cuadro): SalidaVideo[] {
    const out: SalidaVideo[] = [];
    if (c.tipo === "completo") {
      if (!c.h264) throw new ErrorDvrip("La cámara graba en H.265 y no se puede reproducir acá. Hay que pasarla a H.264.", "respuesta");
      const nals = separarNal(c.datos);
      const sps = nals.find((n) => tipoNal(n) === 7) ?? this.sps;
      const pps = nals.find((n) => tipoNal(n) === 8) ?? this.pps;
      if (!sps || !pps) return out;
      out.push(...this.cerrarGrupo());
      if (!this.sps?.equals(sps) || !this.pps?.equals(pps)) {
        this.sps = Buffer.from(sps);
        this.pps = Buffer.from(pps);
        out.push({ tipo: "formato", mime: `video/mp4; codecs="${codecDe(sps)}"` });
        out.push({ tipo: "video", datos: segmentoInicial({ ancho: c.ancho, alto: c.alto, sps: this.sps, pps: this.pps }) });
      }
      this.fps = c.fps;
      this.empezo = true;
      out.push({ tipo: "hora", m: this.reloj / ESCALA, r: c.momento });
    }
    if (!this.empezo) return out;
    const datos = aAvcc(separarNal(c.datos).filter((n) => ![7, 8, 9].includes(tipoNal(n))));
    if (!datos.length) return out;
    if (!this.grupo.length) this.inicioGrupo = this.reloj;
    const duracion = Math.round(ESCALA / this.fps);
    this.grupo.push({ datos, duracion, clave: c.tipo === "completo" });
    this.reloj += duracion;
    // Pedazos de medio segundo: empieza rápido y no manda demasiados mensajes
    if (this.grupo.length >= Math.max(1, Math.round(this.fps / 2))) out.push(...this.cerrarGrupo());
    return out;
  }

  cerrarGrupo(): SalidaVideo[] {
    if (!this.grupo.length) return [];
    const datos = pedazo(this.numero++, this.inicioGrupo, this.grupo);
    this.grupo = [];
    return [{ tipo: "video", datos }];
  }
}

// ---------------------------------------------------------------------------
// Reproducción
// ---------------------------------------------------------------------------
const SIN_DATOS_MS = 10_000;

/** Reproduce los archivos uno atrás de otro desde un momento dado. */
export class ReproductorGrabacion {
  private cliente: ClienteDvrip | null = null;
  private terminado = false;
  private enPausa = false;

  constructor(
    private readonly o: {
      conexion: Omit<OpcionesDvrip, "alVideo" | "alCortar">;
      archivos: Archivo[];
      desde: string;
      hasta: string;
      /** Video listo para el celular */
      alSalir?: (s: SalidaVideo) => void;
      /** Para copiar: los cuadros sin convertir */
      alCuadro?: (c: Cuadro, a: Archivo) => void;
      /** Se terminó de leer un archivo completo */
      alTerminarArchivo?: (a: Archivo) => Promise<void>;
      /** Al copiar no se puede perder nada: si la cámara deja de mandar a mitad de camino, es un error */
      estricto?: boolean;
    },
  ) {}

  /** Termina cuando se pasó todo (o al llamar a cerrar). Falla si la cámara no responde. */
  async reproducir(): Promise<void> {
    const conversor = new ConversorGrabacion();
    const pendientes = this.o.archivos.filter((a) => a.hasta > this.o.desde && a.desde < this.o.hasta);
    let vacios = 0;
    for (const a of pendientes) {
      if (this.terminado) return;
      const huboVideo = await this.reproducirArchivo(a, conversor);
      vacios = huboVideo ? 0 : vacios + 1;
      if (this.terminado) return;
      if (this.o.estricto && !huboVideo) throw new ErrorDvrip("La cámara no entrega la grabación", "respuesta");
      await this.o.alTerminarArchivo?.(a);
      if (vacios >= 3) throw new ErrorDvrip("La cámara no entrega la grabación. Probá de nuevo en un rato.", "respuesta");
    }
  }

  private async reproducirArchivo(a: Archivo, conversor: ConversorGrabacion): Promise<boolean> {
    const separador = new SeparadorCuadros();
    let huboVideo = false;
    let llegoAlFinal = false;
    let ultimoDato = Date.now();
    let resolver!: () => void;
    let rechazar!: (e: Error) => void;
    const fin = new Promise<void>((res, rej) => {
      resolver = res;
      rechazar = rej;
    });
    // Si falla antes de llegar al "await fin", el error ya sale por el otro lado
    fin.catch(() => {});
    const emitir = (lista: SalidaVideo[]) => {
      for (const s of lista) if (!this.terminado) this.o.alSalir?.(s);
    };

    // Una conexión por archivo: la cámara no acepta abrir otro archivo en la misma sesión
    const cliente = new ClienteDvrip({
      ...this.o.conexion,
      inactividadMs: 60 * 60_000,
      alVideo: (datos) => {
        ultimoDato = Date.now();
        if (llegoAlFinal) return;
        if (!datos.length) return resolver();
        try {
          for (const c of separador.agregar(datos)) {
            if (c.tipo === "completo" && c.momento > this.o.hasta) {
              // Lo que ya venía en camino es de después de la hora pedida
              llegoAlFinal = true;
              return resolver();
            }
            if (this.terminado) return;
            if (this.o.alCuadro) this.o.alCuadro(c, a);
            else emitir(conversor.agregar(c));
            huboVideo = true;
          }
        } catch (err) {
          rechazar(err as Error);
        }
      },
      alCortar: () => rechazar(new ErrorDvrip("Se cortó la conexión con la cámara", "sin_conexion")),
    });
    this.cliente = cliente;
    const vigia = setInterval(() => {
      if (this.terminado) resolver();
      else if (this.enPausa) ultimoDato = Date.now();
      else if (Date.now() - ultimoDato > SIN_DATOS_MS) {
        if (this.o.estricto) rechazar(new ErrorDvrip("La cámara dejó de mandar la grabación", "respuesta"));
        else resolver();
      }
    }, 500);

    try {
      const cuerpo = (accion: string) => ({
        Action: accion,
        Parameter: { PlayMode: "ByName", FileName: a.nombre, StreamType: 0, Value: 0, TransMode: "TCP" },
        StartTime: a.desde > this.o.desde ? a.desde : this.o.desde,
        EndTime: a.hasta,
      });
      await cliente.pedir(MENSAJES.RECLAMAR, "OPPlayBack", cuerpo("Claim"));
      ultimoDato = Date.now();
      cliente.mandar(MENSAJES.REPRODUCIR, "OPPlayBack", cuerpo("Start"));
      if (this.enPausa) cliente.pausarLectura(true);
      await fin;
      emitir(conversor.nuevoArchivo());
      return huboVideo;
    } catch (err) {
      if (this.terminado) return huboVideo;
      throw err;
    } finally {
      clearInterval(vigia);
      cliente.cerrar();
      this.cliente = null;
    }
  }

  pausar(pausa: boolean) {
    this.enPausa = pausa;
    this.cliente?.pausarLectura(pausa);
  }

  cerrar() {
    this.terminado = true;
    this.cliente?.cerrar();
  }
}
