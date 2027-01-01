import { Camara } from "@prisma/client";
import { logger } from "../../core/logger";
import { enviarPush } from "../../core/notificaciones/push";
import { prisma } from "../../core/prisma";
import { destinatarios, emitirEstadoCasa, registrarPersona } from "../alarma/alarma.service";
import { aplanarBarrio, selectCasaDireccion } from "../barrios/barrio.service";
import { direccionCasa } from "../eventos/evento.dto";
import { asegurarStream } from "./camaras.service";
import { buscarPersonas, fotoConRecuadro, huella, type Persona } from "./detector";
import { borrarFotosContinuas, fotosContinuas } from "./go2rtc";
import { parteCambiada, Seguimiento } from "./seguimiento";

/**
 * Cámaras que vigilan con la alarma armada: el servidor mira el video y, si ve a una persona moviéndose, dispara la
 * alarma igual que una puerta. Anda con la app cerrada. No usa la detección de movimiento de la cámara ni la cambia.
 *
 * Qué cámaras vigilan lo dice la base (`Camara.vigila` con la casa armada o armándose): `sincronizar` prende y apaga lo
 * que haga falta. Así, si el servidor se reinicia, sigue vigilando.
 */

/** Tiempos (los tests los achican). */
export const TIEMPOS_CAMARA = {
  /** Cada cuánto se analiza, como mucho, mientras algo cambia en la imagen */
  analizarMs: 350,
  /** Si no cambia nada, igual se analiza cada tanto */
  quietaMs: 5_000,
  /** Sin imágenes este tiempo: se vuelve a conectar */
  sinImagenMs: 15_000,
  /** Sin imágenes este tiempo mientras vigilaba: se avisa a la familia */
  caidaMs: 90_000,
  reintentosMs: [1_000, 3_000, 8_000, 15_000, 30_000],
  /** Después de avisar por una persona, esa cámara espera esto para volver a avisar */
  repetirMs: 120_000,
};
/** Si cambió menos que esto de la imagen, no hace falta volver a analizarla */
const SIN_CAMBIOS = 0.004;

/** De dónde salen las imágenes y quién las analiza (los tests ponen otros). */
export const fuentes = {
  async *imagenes(camara: Camara, signal: AbortSignal): AsyncGenerator<Buffer> {
    await asegurarStream(camara);
    yield* fotosContinuas(camara.id, signal);
  },
  cerrar: (camaraId: number) => borrarFotosContinuas(camaraId),
  buscarPersonas: (jpeg: Buffer): Promise<Persona[]> => buscarPersonas(jpeg),
  huella: (jpeg: Buffer): Promise<Uint8Array> => huella(jpeg),
  fotoConRecuadro: (jpeg: Buffer, p: Persona): Promise<Buffer> => fotoConRecuadro(jpeg, p),
};

/** Lo llama el armado cuando una cámara da imagen por primera vez. */
let alDarImagen: (camaraId: number, casaId: number) => Promise<void> = async () => undefined;
export function alConfirmarCamara(fn: typeof alDarImagen) {
  alDarImagen = fn;
}

class Vigilante {
  private parado = false;
  private corte: AbortController | null = null;
  private control: NodeJS.Timeout;
  private ultimaImagen = Date.now();
  private pendiente: Buffer | null = null;
  private analizando = false;
  private huellaPrevia: Uint8Array | null = null;
  private ultimoAnalisis = 0;
  private seguimiento = new Seguimiento();
  private empezo = false;
  private callarHasta = 0;
  private pausaHasta = 0;
  private dioImagen: boolean;
  private caida: boolean;
  private ultimoError = 0;

  constructor(
    private readonly camara: Camara,
    /** Desde cuándo puede avisar. null = la casa todavía se está armando */
    public desde: number | null,
  ) {
    // Si ya estaba vigilando (se reinició el servidor o cambió un dato de la cámara) no hay nada que confirmar
    this.caida = camara.vigilaEstado === "CAIDA";
    this.dioImagen = this.caida || camara.vigilaEstado === "LISTO";
    this.control = setInterval(() => this.revisar(), 1_000);
    this.control.unref?.();
    void this.mirar();
  }

  get casaId() {
    return this.camara.casaId;
  }

  parar() {
    this.parado = true;
    clearInterval(this.control);
    this.corte?.abort();
    void fuentes.cerrar(this.camara.id).catch(() => undefined);
  }

  /** Se volvió a armar sin que llegara a pararse: tiene que confirmar otra vez. */
  confirmarDeNuevo() {
    this.dioImagen = this.caida = false;
    this.ultimoAnalisis = 0;
  }

  /** La están girando desde la app: se mueve toda la imagen, no hay que confundirlo con alguien. */
  girando() {
    this.pausaHasta = Date.now() + 5_000;
  }

  private async mirar() {
    for (let intento = 0; !this.parado; intento++) {
      const corte = (this.corte = new AbortController());
      try {
        for await (const jpeg of fuentes.imagenes(this.camara, corte.signal)) {
          if (this.parado) return;
          intento = 0;
          this.ultimaImagen = Date.now();
          this.pendiente = jpeg;
          void this.analizar();
        }
      } catch (err) {
        if (!this.parado) logger.warn({ camaraId: this.camara.id, err: String(err) }, "Cámara que vigila: se cortó la imagen");
      }
      corte.abort();
      const r = TIEMPOS_CAMARA.reintentosMs;
      await new Promise((ok) => setTimeout(ok, r[Math.min(intento, r.length - 1)]).unref?.());
    }
  }

  /** Cada segundo: ¿sigue llegando imagen? */
  private revisar() {
    const hace = Date.now() - this.ultimaImagen;
    if (hace > TIEMPOS_CAMARA.sinImagenMs) this.corte?.abort();
    if (this.dioImagen && !this.caida && hace > TIEMPOS_CAMARA.caidaMs) {
      this.caida = true;
      void avisarCaida(this.camara, true);
    }
  }

  /** Analiza siempre la última imagen: si el servidor va atrasado, las del medio se saltean. */
  private async analizar() {
    if (this.analizando) return;
    this.analizando = true;
    try {
      while (this.pendiente && !this.parado) {
        const falta = this.ultimoAnalisis + TIEMPOS_CAMARA.analizarMs - Date.now();
        if (falta > 0) await new Promise((ok) => setTimeout(ok, falta).unref?.());
        const jpeg: Buffer = this.pendiente;
        this.pendiente = null;
        await this.analizarUna(jpeg);
      }
    } catch (err) {
      // Si falla, falla en todas: una línea por minuto alcanza
      if (Date.now() - this.ultimoError > 60_000) {
        this.ultimoError = Date.now();
        logger.error({ camaraId: this.camara.id, err }, "Cámara que vigila: no se pudo analizar la imagen");
      }
    } finally {
      this.analizando = false;
    }
  }

  private async analizarUna(jpeg: Buffer) {
    const h = await fuentes.huella(jpeg);
    let ahora = Date.now();
    const igual = this.huellaPrevia && parteCambiada(this.huellaPrevia, h) < SIN_CAMBIOS;
    const toca = !this.empezo && this.desde !== null && ahora >= this.desde;
    if (igual && !toca && ahora - this.ultimoAnalisis < TIEMPOS_CAMARA.quietaMs) return;
    this.huellaPrevia = h;
    this.ultimoAnalisis = ahora;
    const personas = await fuentes.buscarPersonas(jpeg);
    if (this.parado) return;
    // Recién acá se sabe que anda todo: la cámara da imagen y el servidor la puede analizar
    if (!this.dioImagen) {
      this.dioImagen = true;
      await alDarImagen(this.camara.id, this.camara.casaId);
    } else if (this.caida) {
      await avisarCaida(this.camara, false);
    }
    this.caida = false;

    ahora = Date.now();
    if (ahora < this.pausaHasta) return this.seguimiento.reiniciar();
    if (this.desde === null || ahora < this.desde) {
      this.empezo = false;
      this.seguimiento.paso(personas, h, ahora);
      return;
    }
    if (!this.empezo) {
      this.empezo = true;
      this.seguimiento.empezar(h, ahora);
    }
    const persona = this.seguimiento.paso(personas, h, ahora);
    if (!persona || ahora < this.callarHasta) return;
    this.callarHasta = ahora + TIEMPOS_CAMARA.repetirMs;
    logger.info({ camaraId: this.camara.id, confianza: Number(persona.p.toFixed(2)) }, "Cámara que vigila: persona detectada");
    const foto = await fuentes.fotoConRecuadro(jpeg, persona).catch(() => jpeg);
    // Sin esperar: avisar puede tardar y mientras tanto hay que seguir mirando
    void registrarPersona(this.camara.id, foto).catch((err) => logger.error({ camaraId: this.camara.id, err }, "No se pudo disparar la alarma por la cámara"));
  }
}

const vigilantes = new Map<number, Vigilante>();
const turnos = new Map<number, Promise<void>>();

/** Deja vigilando exactamente las cámaras que dice la base. Se llama al armar, al desarmar y al cambiar una cámara. */
export function sincronizar(casaId: number, reiniciar?: number): Promise<void> {
  const r = (turnos.get(casaId) ?? Promise.resolve()).then(async () => {
    const casa = await prisma.casa.findUnique({ where: { id: casaId }, include: { camaras: { where: { vigila: true, activa: true } } } });
    const activa = !!casa && (casa.alarmaArmada || casa.armandoDesde !== null);
    const quiero = new Map((activa ? casa.camaras : []).map((c) => [c.id, c]));
    for (const [id, v] of vigilantes) {
      if (v.casaId !== casaId || (quiero.has(id) && id !== reiniciar)) continue;
      v.parar();
      vigilantes.delete(id);
    }
    const desde = casa?.alarmaArmada ? (casa.camarasDesde?.getTime() ?? 0) : null;
    for (const [id, c] of quiero) {
      const v = vigilantes.get(id);
      if (v) {
        v.desde = desde;
        if (c.vigilaEstado === "PENDIENTE") v.confirmarDeNuevo();
      }
      if (!v) vigilantes.set(id, new Vigilante(c, desde));
    }
  });
  const fin = r.catch((err) => logger.error({ err, casaId }, "No se pudo actualizar qué cámaras vigilan"));
  turnos.set(casaId, fin);
  void fin.then(() => turnos.get(casaId) === fin && turnos.delete(casaId));
  return fin;
}

/** La están girando desde la app. */
export const camaraGirando = (camaraId: number) => vigilantes.get(camaraId)?.girando();

/** Dejó de dar imagen mientras vigilaba, o volvió. */
async function avisarCaida(camara: Camara, caida: boolean) {
  try {
    const r = await prisma.camara.updateMany({
      where: { id: camara.id, vigila: true, vigilaEstado: caida ? "LISTO" : "CAIDA" },
      data: { vigilaEstado: caida ? "CAIDA" : "LISTO" },
    });
    if (r.count === 0) return;
    await emitirEstadoCasa(camara.casaId);
    const casa = await prisma.casa.findUnique({ where: { id: camara.casaId }, select: { ...selectCasaDireccion, alarmaArmada: true } });
    if (!casa?.alarmaArmada) return;
    const { miembrosIds } = await destinatarios(camara.casaId);
    const lugar = direccionCasa(aplanarBarrio(casa));
    await enviarPush(miembrosIds, {
      titulo: caida ? `⚠️ ${camara.nombre} dejó de vigilar` : `✅ ${camara.nombre} volvió a vigilar`,
      cuerpo: caida ? `${lugar}: la cámara no da imagen. Puede ser el internet o la luz de la casa.` : `${lugar}: la cámara da imagen de nuevo.`,
      datos: { tipo: "ARMADO", casaId: camara.casaId },
      tipo: "ARMADO",
    });
  } catch (err) {
    logger.error({ err, camaraId: camara.id }, "No se pudo avisar por la cámara que vigila");
  }
}

/** Al arrancar el servidor: retoma las casas armadas. */
export async function iniciarVigilancia() {
  const casas = await prisma.casa.findMany({
    where: { OR: [{ alarmaArmada: true }, { armandoDesde: { not: null } }], camaras: { some: { vigila: true } } },
    select: { id: true },
  });
  await Promise.all(casas.map((c) => sincronizar(c.id)));
}

export function detenerVigilancia() {
  vigilantes.forEach((v) => v.parar());
  vigilantes.clear();
}
