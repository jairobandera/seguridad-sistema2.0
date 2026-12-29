import { Camara, Prisma } from "@prisma/client";
import { prisma } from "../../core/prisma";
import { logger } from "../../core/logger";
import { HttpError } from "../../core/errores";
import { borrarDeNube, ErrorNube, leerDeNube, nubeConfigurada } from "../../core/nube";
import { aMs, aTexto, ConversorGrabacion, Cuadro, juntarTramos, SalidaVideo, SeparadorCuadros } from "./grabaciones";

/**
 * Grabaciones en la memoria externa (nube). Se guardan en trozos de pocos MB, tal como las manda la cámara, y se
 * convierten al mirarlas. En la base queda qué hora cubre cada trozo. La copia la hace copia.ts.
 */
export const DIAS_GUARDADOS = 30;
/** Al apagarla en una casa, lo guardado se borra pasados estos días */
export const DIAS_TRAS_BAJA = 7;
/** Tope por cámara: si una graba sin parar, se borra antes lo más viejo */
export const TOPE_BYTES = 160 * 1000 ** 3;

const DIA_MS = 86_400_000;

/** Solo si la casa la tiene contratada. */
export async function exigirMemoriaExterna(camara: Camara) {
  const casa = await prisma.casa.findUnique({ where: { id: camara.casaId }, select: { memoriaExterna: true } });
  if (!casa?.memoriaExterna) throw new HttpError(403, "sin_memoria_externa", "La memoria externa no está incluida en tu plan");
  if (!nubeConfigurada()) throw new HttpError(503, "nube_no_configurada", "La memoria externa no está disponible en este momento");
}

/** Qué hay guardado un día (hora de la cámara). */
export async function nubeDelDia(camara: Camara, fecha: string) {
  const [trozos, primero, casa] = await Promise.all([
    prisma.grabacionNube.findMany({
      where: { camaraId: camara.id, desde: { lte: `${fecha} 23:59:59` }, hasta: { gt: `${fecha} 00:00:00` } },
      orderBy: { desde: "asc" },
      select: { clave: true, desde: true, hasta: true },
    }),
    prisma.grabacionNube.findFirst({ where: { camaraId: camara.id }, orderBy: { desde: "asc" }, select: { desde: true } }),
    prisma.casa.findUnique({ where: { id: camara.casaId }, select: { memoriaExternaSiempre: true } }),
  ]);
  return {
    tramos: juntarTramos(trozos.map((t) => ({ ...t, nombre: t.clave }))),
    nube: { desde: primero?.desde ?? null, copiadoHasta: camara.copiaHasta, dias: DIAS_GUARDADOS, soloConAlarma: !casa?.memoriaExternaSiempre },
  };
}

/** Días de un mes ("AAAA-MM") con algo guardado: se busca el primero, se salta al día siguiente y así. */
export async function diasEnNube(camaraId: number, mes: string): Promise<string[]> {
  const dias: string[] = [];
  let desde = `${mes}-01 00:00:00`;
  for (;;) {
    const t = await prisma.grabacionNube.findFirst({
      where: { camaraId, desde: { gte: desde, lte: `${mes}-31 23:59:59` } },
      orderBy: { desde: "asc" },
      select: { desde: true },
    });
    if (!t) return dias;
    const dia = t.desde.slice(0, 10);
    dias.push(dia);
    desde = aTexto(aMs(`${dia} 00:00:00`) + DIA_MS);
  }
}

/** Bytes guardados por cámara de una casa. */
export async function usoDeNube(casaId: number): Promise<Map<number, number>> {
  const r = await prisma.grabacionNube.groupBy({ by: ["camaraId"], where: { casaId }, _sum: { bytes: true } });
  return new Map(r.map((x) => [x.camaraId, Number(x._sum.bytes ?? 0)]));
}

// ---------------------------------------------------------------------------
// Reproducir
// ---------------------------------------------------------------------------
// La nube manda mucho más rápido que una cámara: se entrega hasta 4 veces la velocidad normal (alcanza para ver a 2x)
const RITMO = 4;
const ADELANTO_SEG = 10;

/** `alSalir` recibe el video listo para el celular; `alCuadro`, los cuadros sin convertir y sin esperas (descargas). */
type SalidaNube = { alSalir: (s: SalidaVideo) => void } | { alCuadro: (c: Cuadro) => void };

export async function abrirDeNube(camaraId: number, desde: string, hasta: string, salida: SalidaNube) {
  const trozos = await prisma.grabacionNube.findMany({
    where: { camaraId, hasta: { gt: desde }, desde: { lt: hasta } },
    orderBy: { desde: "asc" },
    select: { clave: true },
  });
  return new ReproductorNube(
    trozos.map((t) => t.clave),
    desde,
    hasta,
    salida,
  );
}

export class ReproductorNube {
  private readonly corte = new AbortController();
  private enPausa = false;
  private despertar: (() => void) | null = null;

  constructor(
    private readonly claves: string[],
    private readonly desde: string,
    private readonly hasta: string,
    private readonly salida: SalidaNube,
  ) {}

  async reproducir(): Promise<void> {
    const conversor = new ConversorGrabacion();
    const { alSalir, alCuadro } = { alSalir: undefined, alCuadro: undefined, ...this.salida };
    let inicio = Date.now();
    let segundos = 0;
    // Hora de lo último mostrado: si dos trozos se pisan, no se repite
    let ultimo = this.desde;
    const emitir = (lista: SalidaVideo[]) => {
      for (const s of lista) {
        if (this.corte.signal.aborted) return;
        if (s.tipo === "hora") segundos = s.m;
        alSalir?.(s);
      }
    };
    try {
      for (const clave of this.claves) {
        const separador = new SeparadorCuadros();
        let saltear = true;
        for await (const datos of leerDeNube(clave, this.corte.signal)) {
          for (const c of separador.agregar(datos)) {
            if (c.tipo === "completo") {
              if (c.momento > this.hasta) return emitir(conversor.cerrarGrupo());
              if (saltear && c.momento >= ultimo) saltear = false;
              if (!saltear) ultimo = c.momento;
            }
            if (saltear || this.corte.signal.aborted) continue;
            if (alCuadro) alCuadro(c);
            else emitir(conversor.agregar(c));
          }
          if (this.enPausa) {
            const t = Date.now();
            while (this.enPausa && !this.corte.signal.aborted) await this.esperar();
            inicio += Date.now() - t;
          }
          const sobra = ((segundos - ADELANTO_SEG) / RITMO) * 1000 - (Date.now() - inicio);
          if (alSalir && sobra > 0) await this.esperar(sobra);
          if (this.corte.signal.aborted) return;
        }
        emitir(conversor.nuevoArchivo());
      }
    } catch (err) {
      if (this.corte.signal.aborted) return;
      logger.warn({ err: String(err) }, "Memoria externa: no se pudo leer");
      throw err instanceof ErrorNube ? new HttpError(502, "nube_error", "No se pudo leer la memoria externa. Probá de nuevo en un rato.") : err;
    }
  }

  /** Espera un rato, o hasta que se retome o se cierre. */
  private esperar(ms?: number): Promise<void> {
    return new Promise((r) => {
      const t = ms === undefined ? null : setTimeout(() => this.despertar?.(), ms);
      this.despertar = () => {
        if (t) clearTimeout(t);
        this.despertar = null;
        r();
      };
    });
  }

  pausar(pausa: boolean) {
    this.enPausa = pausa;
    this.despertar?.();
  }

  cerrar() {
    this.corte.abort();
    this.despertar?.();
  }
}

// ---------------------------------------------------------------------------
// Limpieza
// ---------------------------------------------------------------------------
const TANDA = 200;
const JUNTOS = 5;

/** Borra de la nube y después de la base, de lo más viejo a lo más nuevo. `bytes` = hasta liberar esa cantidad. */
async function borrarTrozos(where: Prisma.GrabacionNubeWhereInput, bytes = Infinity): Promise<number> {
  let borrados = 0;
  let liberados = 0;
  for (;;) {
    let filas = await prisma.grabacionNube.findMany({ where, orderBy: { desde: "asc" }, take: TANDA });
    if (bytes !== Infinity) {
      let suma = liberados;
      filas = filas.filter((f) => {
        const hace = suma < bytes;
        suma += f.bytes;
        return hace;
      });
    }
    if (!filas.length) return borrados;
    for (let i = 0; i < filas.length; i += JUNTOS) {
      const grupo = filas.slice(i, i + JUNTOS);
      // Si uno falla se corta acá: la fila queda y se reintenta en la próxima limpieza
      await Promise.all(grupo.map((f) => borrarDeNube(f.clave, f.version)));
      await prisma.grabacionNube.deleteMany({ where: { id: { in: grupo.map((f) => f.id) } } });
      borrados += grupo.length;
      liberados += grupo.reduce((n, f) => n + f.bytes, 0);
    }
  }
}

const vaciando = new Set<number>();
export const seEstaVaciando = (camaraId: number) => vaciando.has(camaraId);

/** Borra todo lo guardado hasta ahora de una cámara. Sigue solo (puede tardar): lo que se copie después no se toca. */
export async function vaciarNube(camaraId: number): Promise<void> {
  if (vaciando.has(camaraId)) return;
  const ultimo = await prisma.grabacionNube.findFirst({ where: { camaraId }, orderBy: { id: "desc" }, select: { id: true } });
  if (!ultimo) return;
  vaciando.add(camaraId);
  void borrarTrozos({ camaraId, id: { lte: ultimo.id } })
    .then((trozos) => logger.info({ camaraId, trozos }, "Memoria externa: vaciada"))
    .catch((err) => logger.error({ camaraId, err: String(err) }, "Memoria externa: no se pudo vaciar del todo"))
    .finally(() => vaciando.delete(camaraId));
}

/** Vencidas, de cámaras borradas, de casas que la dieron de baja y lo que pase el tope. */
export async function limpiarNube(ahora = Date.now(), tope = TOPE_BYTES) {
  const r = { vencidas: 0, sinCamara: 0, bajas: 0, tope: 0 };
  r.vencidas = await borrarTrozos({ desde: { lt: aTexto(ahora - DIAS_GUARDADOS * DIA_MS) } });
  const [camaras, bajas, usos] = await Promise.all([
    prisma.camara.findMany({ select: { id: true } }),
    prisma.casa.findMany({
      where: { memoriaExterna: false, memoriaExternaBaja: { lt: new Date(ahora - DIAS_TRAS_BAJA * DIA_MS) } },
      select: { id: true },
    }),
    prisma.grabacionNube.groupBy({ by: ["camaraId"], _sum: { bytes: true } }),
  ]);
  const existen = new Set(camaras.map((c) => c.id));
  for (const u of usos) {
    if (!existen.has(u.camaraId)) r.sinCamara += await borrarTrozos({ camaraId: u.camaraId });
    else {
      const demas = Number(u._sum.bytes ?? 0) - tope;
      if (demas > 0) r.tope += await borrarTrozos({ camaraId: u.camaraId }, demas);
    }
  }
  if (bajas.length) r.bajas = await borrarTrozos({ casaId: { in: bajas.map((c) => c.id) } });
  if (Object.values(r).some(Boolean)) logger.info(r, "Memoria externa: grabaciones borradas");
  return r;
}
