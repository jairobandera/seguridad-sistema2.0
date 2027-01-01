import { Router } from "express";
import { Camara } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../core/prisma";
import { cifrar } from "../../core/cripto";
import { logger } from "../../core/logger";
import { HttpError, noEncontrado, prohibido } from "../../core/errores";
import { leerId } from "../../core/validar";
import { requerirRol, usuarioDe } from "../../core/auth/middleware";
import { aMs, aTexto, REGEX_MOMENTO } from "./grabaciones";
import { nubeConfigurada, probarNube } from "../../core/nube";
import { cancelarDescarga, crearDescarga, estadoDescarga, MAX_DESCARGA_MIN } from "./descargas";
import { diasEnNube, exigirMemoriaExterna, nubeDelDia, seEstaVaciando, usoDeNube, vaciarNube } from "./grabacionesNube";
import { CODIGOS_MARCA, esDvrip, marcaDe } from "./marcas";
import { go2rtcConfigurado } from "./go2rtc";
import {
  ajustesCamara,
  asegurarStream,
  camaraVisible,
  configDe,
  controlarCamara,
  crearPase,
  crearPaseGrabacion,
  diasConGrabaciones,
  fotoCamara,
  grabacionesDelDia,
  olvidarCamara,
  olvidarDireccionCasa,
  posicionesGuardadas,
  probarCamara,
  senalCamara,
  vaciarMemoriaInterna,
  verificarAccesoCamaras,
} from "./camaras.service";
import { camaraGirando, sincronizar } from "./vigilancia";

/**
 * Cámaras IP (docs/GUIA_CAMARAS.md).
 * - Ver, girar y zoom: miembros de la casa, admin y la guardia si el admin lo habilitó en esa casa.
 * - Cargar, editar, borrar y probar: solo el admin (/api/camaras/admin/...).
 */
export const camarasRouter = Router();

export const MAX_CAMARAS_POR_CASA = 16;

const camaraDTO = (c: Camara, memoriaExterna?: boolean) => ({
  id: c.id,
  casaId: c.casaId,
  nombre: c.nombre,
  marca: c.marca,
  tienePtz: c.tienePtz,
  orden: c.orden,
  activa: c.activa,
  /** La casa tiene contratada la memoria externa (solo en la lista de la casa) */
  ...(memoriaExterna === undefined ? {} : { memoriaExterna }),
});

/** Para el panel admin: todo menos la contraseña. */
const camaraAdminDTO = (c: Camara) => ({
  ...camaraDTO(c),
  ipLocal: c.ipLocal,
  puertoRtsp: c.puertoRtsp,
  puertoOnvif: c.puertoOnvif,
  puertoRtspExterno: c.puertoRtspExterno,
  puertoOnvifExterno: c.puertoOnvifExterno,
  usuario: c.usuario,
  tienePassword: !!c.passwordEnc,
  rutaRtsp: c.rutaRtsp,
  calidad: c.calidad,
});

const ordenCamaras = [{ orden: "asc" as const }, { id: "asc" as const }];

// ---------------------------------------------------------------------------
// Ver y manejar
// ---------------------------------------------------------------------------
camarasRouter.get("/casa/:casaId", async (req, res) => {
  const u = usuarioDe(req);
  const casaId = leerId(req.params.casaId);
  await verificarAccesoCamaras(u, casaId);
  const [camaras, casa] = await Promise.all([
    prisma.camara.findMany({ where: { casaId, activa: true }, orderBy: ordenCamaras }),
    prisma.casa.findUnique({ where: { id: casaId }, select: { memoriaExterna: true } }),
  ]);
  const externa = !!casa?.memoriaExterna && nubeConfigurada();
  res.json(camaras.map((c) => camaraDTO(c, externa)));
});

/** Foto de la persona que disparó la alarma. Solo quien puede ver las cámaras de esa casa. */
camarasRouter.get("/detecciones/:eventoId", async (req, res) => {
  const evento = await prisma.evento.findUnique({
    where: { id: leerId(req.params.eventoId) },
    select: { casaId: true, foto: { select: { datos: true } } },
  });
  if (!evento?.casaId || !evento.foto) throw noEncontrado("Ya no está la foto");
  await verificarAccesoCamaras(usuarioDe(req), evento.casaId);
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.send(evento.foto.datos);
});

camarasRouter.get("/:id/foto", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  const foto = await fotoCamara(camara);
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "private, max-age=10");
  res.send(foto);
});

/** Pase de un solo uso para abrir el video en vivo (WebSocket en /api/camaras/video?pase=...). */
camarasRouter.post("/:id/sesion", async (req, res) => {
  const u = usuarioDe(req);
  const camara = await camaraVisible(u, leerId(req.params.id));
  if (!go2rtcConfigurado()) {
    throw new HttpError(503, "video_no_configurado", "El video de las cámaras todavía no está configurado en el servidor");
  }
  await asegurarStream(camara);
  // La guardia ve la imagen, pero no escucha lo que se habla en la casa
  const { pase, venceEn } = crearPase(camara.id, u.id, u.rol !== "GUARDIA");
  res.json({ url: `/api/camaras/video?pase=${pase}`, venceEn });
});

// Dónde están guardadas: INTERNA = tarjeta SD de la cámara. EXTERNA = nube (si la casa la tiene contratada).
const origenGrabacion = z.enum(["INTERNA", "EXTERNA"]).default("INTERNA");
const fechaGrabacion = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida")
  .refine((f) => aTexto(aMs(`${f} 00:00:00`) || 0).slice(0, 10) === f, "Fecha inválida");
const momentoGrabacion = z
  .string()
  .regex(REGEX_MOMENTO, "Horario inválido")
  .refine((t) => aTexto(aMs(t) || 0) === t, "Horario inválido");

/** Qué hay grabado un día (hora de la cámara) y estado de la memoria. */
camarasRouter.get("/:id/grabaciones", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  const { fecha, origen } = z.object({ fecha: fechaGrabacion, origen: origenGrabacion }).parse(req.query);
  if (origen === "EXTERNA") {
    await exigirMemoriaExterna(camara);
    return void res.json({ origen, fecha, memoria: null, ...(await nubeDelDia(camara, fecha)) });
  }
  res.json({ origen, ...(await grabacionesDelDia(camara, fecha)) });
});

/** Días del mes con algo grabado (los puntos del calendario). */
camarasRouter.get("/:id/grabaciones/dias", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  const { mes, origen } = z
    .object({ mes: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Mes inválido"), origen: origenGrabacion })
    .parse(req.query);
  if (origen === "EXTERNA") {
    await exigirMemoriaExterna(camara);
    return void res.json({ mes, dias: await diasEnNube(camara.id, mes) });
  }
  res.json({ mes, dias: await diasConGrabaciones(camara, mes) });
});

const rangoGrabacion = z
  .object({ desde: momentoGrabacion, hasta: momentoGrabacion, origen: origenGrabacion })
  .refine((d) => d.desde < d.hasta && d.desde.slice(0, 10) === d.hasta.slice(0, 10), {
    message: "El horario de fin tiene que ser posterior al de inicio, en el mismo día",
    path: ["hasta"],
  });

/** Prepara un pedazo de video para descargar. Tarda: la app pregunta cómo va en /descargas/:id. */
camarasRouter.post("/:id/grabaciones/descarga", async (req, res) => {
  const u = usuarioDe(req);
  const camara = await camaraVisible(u, leerId(req.params.id));
  if (u.rol === "GUARDIA") throw prohibido("La guardia no puede descargar grabaciones");
  const { desde, hasta, origen } = rangoGrabacion.parse(req.body);
  if (aMs(hasta) - aMs(desde) > MAX_DESCARGA_MIN * 60_000) {
    throw new HttpError(400, "descarga_larga", `Se pueden descargar hasta ${MAX_DESCARGA_MIN} minutos por vez`);
  }
  if (origen === "EXTERNA") await exigirMemoriaExterna(camara);
  res.status(202).json({ id: await crearDescarga({ camara, origen, desde, hasta }, u.id) });
});

camarasRouter.get("/descargas/:id", (req, res) => {
  res.json(estadoDescarga(String(req.params.id), usuarioDe(req).id));
});

camarasRouter.delete("/descargas/:id", (req, res) => {
  cancelarDescarga(String(req.params.id), usuarioDe(req).id);
  res.status(204).end();
});

/** Pase de un solo uso para ver una grabación (WebSocket en /api/camaras/grabacion?pase=...). */
camarasRouter.post("/:id/grabaciones/sesion", async (req, res) => {
  const u = usuarioDe(req);
  const camara = await camaraVisible(u, leerId(req.params.id));
  const { desde, hasta, origen } = rangoGrabacion.parse(req.body);
  if (origen === "EXTERNA") await exigirMemoriaExterna(camara);
  const { pase, venceEn } = crearPaseGrabacion({ camara, origen, desde, hasta }, u.id);
  res.json({ url: `/api/camaras/grabacion?pase=${pase}`, venceEn });
});

const esquemaPtz = z.discriminatedUnion("accion", [
  z.object({
    accion: z.literal("mover"),
    x: z.number().min(-1).max(1).default(0),
    y: z.number().min(-1).max(1).default(0),
    zoom: z.number().min(-1).max(1).default(0),
  }),
  z.object({ accion: z.literal("detener") }),
  z.object({ accion: z.literal("ir"), posicion: z.number().int().min(1).max(8) }),
  z.object({ accion: z.literal("guardar"), posicion: z.number().int().min(1).max(8) }),
]);

camarasRouter.post("/:id/ptz", async (req, res) => {
  const u = usuarioDe(req);
  const camara = await camaraVisible(u, leerId(req.params.id));
  const accion = esquemaPtz.parse(req.body);
  // Guardar una posición cambia la cámara para todos: la guardia solo mira y gira
  if (accion.accion === "guardar" && u.rol === "GUARDIA") throw prohibido("La guardia no puede guardar posiciones");
  camaraGirando(camara.id);
  await controlarCamara(camara, accion);
  res.status(204).end();
});

camarasRouter.get("/:id/posiciones", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  res.json({ posiciones: await posicionesGuardadas(camara) });
});

/** Señal WiFi que mide la cámara. La app la pregunta cada tanto mientras se la mira. */
camarasRouter.get("/:id/senal", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  res.json(await senalCamara(camara));
});

/** Detección de movimiento y luz de la cámara. null = esa cámara no lo permite. */
camarasRouter.get("/:id/ajustes", async (req, res) => {
  const camara = await camaraVisible(usuarioDe(req), leerId(req.params.id));
  res.json(await ajustesCamara(camara));
});

const esquemaAjustes = z
  .object({ movimiento: z.boolean().optional(), luz: z.enum(["APAGADA", "AUTOMATICA", "PRENDIDA"]).optional() })
  .refine((d) => d.movimiento !== undefined || d.luz !== undefined, "No hay nada para cambiar");

camarasRouter.put("/:id/ajustes", async (req, res) => {
  const u = usuarioDe(req);
  const camara = await camaraVisible(u, leerId(req.params.id));
  if (u.rol === "GUARDIA") throw prohibido("La guardia no puede cambiar los ajustes de la cámara");
  const cambios = esquemaAjustes.parse(req.body);
  const quedo = await ajustesCamara(camara, cambios);
  logger.info({ camaraId: camara.id, usuarioId: u.id, ...cambios }, "Cámara: ajustes cambiados");
  res.json(quedo);
});

// ---------------------------------------------------------------------------
// Panel admin
// ---------------------------------------------------------------------------
const adminCamaras = Router();
adminCamaras.use(requerirRol("ADMIN"));
camarasRouter.use("/admin", adminCamaras);

const host = z
  .string()
  .trim()
  .min(1, "Poné la IP de la cámara")
  .max(253)
  .regex(/^[A-Za-z0-9.\-:]+$/, "Escribí solo la IP o la dirección, sin http:// ni barras");
const puerto = z.number().int().min(1, "Puerto inválido").max(65535, "Puerto inválido");

const esquemaCamara = z.object({
  nombre: z.string().trim().min(1, "Poné un nombre").max(40, "Máximo 40 caracteres"),
  marca: z.enum(CODIGOS_MARCA),
  ipLocal: host,
  puertoRtsp: puerto.optional(),
  puertoOnvif: puerto.nullable().optional(),
  puertoRtspExterno: puerto.nullable().optional(),
  puertoOnvifExterno: puerto.nullable().optional(),
  usuario: z.string().trim().max(64).optional(),
  // undefined = no cambia; "" = sin contraseña
  password: z.string().max(128).optional(),
  rutaRtsp: z.string().trim().max(500).nullable().optional(),
  calidad: z.enum(["ALTA", "BAJA"]).optional(),
  tienePtz: z.boolean().optional(),
  orden: z.number().int().min(0).max(99).optional(),
  activa: z.boolean().optional(),
});

type DatosCamara = z.infer<typeof esquemaCamara>;

/** Lo que se guarda en la base (la contraseña, cifrada). */
function datosParaBase(d: Partial<DatosCamara>) {
  const { password, rutaRtsp, ...resto } = d;
  return {
    ...resto,
    ...(rutaRtsp !== undefined ? { rutaRtsp: rutaRtsp || null } : {}),
    ...(password !== undefined ? { passwordEnc: password ? cifrar(password) : null } : {}),
  };
}

const ajustesCasa = { id: true, direccionPublica: true, guardiaVeCamaras: true, memoriaExterna: true, memoriaExternaSiempre: true } as const;

adminCamaras.get("/casa/:casaId", async (req, res) => {
  const casaId = leerId(req.params.casaId);
  const casa = await prisma.casa.findUnique({ where: { id: casaId }, select: ajustesCasa });
  if (!casa) throw noEncontrado("Casa no encontrada");
  const [camaras, placa, uso] = await Promise.all([
    prisma.camara.findMany({ where: { casaId }, orderBy: ordenCamaras }),
    prisma.dispositivo.findFirst({
      where: { casaId, ipPublica: { not: null } },
      orderBy: [{ online: "desc" }, { ultimaConexion: { sort: "desc", nulls: "last" } }],
      select: { ipPublica: true },
    }),
    usoDeNube(casaId),
  ]);
  res.json({
    ajustes: { ...casa, ipPublicaPlaca: placa?.ipPublica ?? null },
    videoDisponible: go2rtcConfigurado(),
    nubeDisponible: nubeConfigurada(),
    camaras: camaras.map((c) => ({
      ...camaraAdminDTO(c),
      nube: { bytes: uso.get(c.id) ?? 0, copiaHasta: c.copiaHasta, copiaEn: c.copiaEn, copiaError: c.copiaError, vaciando: seEstaVaciando(c.id) },
    })),
  });
});

adminCamaras.put("/casa/:casaId/ajustes", async (req, res) => {
  const casaId = leerId(req.params.casaId);
  const datos = z
    .object({
      direccionPublica: host.nullable().or(z.literal("").transform(() => null)).optional(),
      guardiaVeCamaras: z.boolean().optional(),
      memoriaExterna: z.boolean().optional(),
      // false = solo lo grabado con la alarma armada
      memoriaExternaSiempre: z.boolean().optional(),
    })
    .parse(req.body);
  const actual = await prisma.casa.findUnique({ where: { id: casaId } });
  if (!actual) throw noEncontrado("Casa no encontrada");
  olvidarDireccionCasa(casaId);
  const cambiaNube = datos.memoriaExterna !== undefined && datos.memoriaExterna !== actual.memoriaExterna;
  if (cambiaNube && datos.memoriaExterna) {
    if (!nubeConfigurada()) throw new HttpError(503, "nube_no_configurada", "Faltan las variables de Backblaze en el servidor");
    // Si estuvo apagada mucho tiempo, no se sube todo lo atrasado: se empieza desde el último día
    await prisma.camara.updateMany({ where: { casaId, copiaHasta: { lt: aTexto(Date.now() - 24 * 3_600_000) } }, data: { copiaHasta: null } });
  }
  const casa = await prisma.casa.update({
    where: { id: casaId },
    data: { ...datos, ...(cambiaNube ? { memoriaExternaBaja: datos.memoriaExterna ? null : new Date() } : {}) },
    select: ajustesCasa,
  });
  res.json(casa);
});

/**
 * No deja cargar dos veces la misma cámara en una casa (misma IP y puerto) ni dos cámaras con el mismo puerto
 * del router (el router manda cada puerto a una sola cámara).
 */
async function verificarNoRepetida(
  casaId: number,
  d: { ipLocal: string; puertoRtsp: number; puertoRtspExterno: number | null; puertoOnvifExterno: number | null },
  excluirId?: number,
) {
  const otras = await prisma.camara.findMany({ where: { casaId, ...(excluirId ? { NOT: { id: excluirId } } : {}) } });
  const misma = otras.find((c) => c.ipLocal.toLowerCase() === d.ipLocal.toLowerCase() && c.puertoRtsp === d.puertoRtsp);
  if (misma) throw new HttpError(409, "camara_repetida", `Esa cámara ya está cargada en esta casa (se llama "${misma.nombre}")`);
  for (const puerto of [d.puertoRtspExterno, d.puertoOnvifExterno]) {
    if (puerto === null) continue;
    const usa = otras.find((c) => c.puertoRtspExterno === puerto || c.puertoOnvifExterno === puerto);
    if (usa) {
      throw new HttpError(409, "puerto_repetido", `El puerto ${puerto} del router ya lo usa la cámara "${usa.nombre}": cada cámara necesita el suyo`);
    }
  }
}

adminCamaras.post("/casa/:casaId", async (req, res) => {
  const casaId = leerId(req.params.casaId);
  const datos = esquemaCamara.parse(req.body);
  if (!(await prisma.casa.findUnique({ where: { id: casaId } }))) throw noEncontrado("Casa no encontrada");
  const cantidad = await prisma.camara.count({ where: { casaId } });
  if (cantidad >= MAX_CAMARAS_POR_CASA) {
    throw new HttpError(400, "limite_camaras", `Una casa puede tener hasta ${MAX_CAMARAS_POR_CASA} cámaras`);
  }
  const m = marcaDe(datos.marca);
  await verificarNoRepetida(casaId, {
    ipLocal: datos.ipLocal,
    puertoRtsp: datos.puertoRtsp ?? m.puertoRtsp,
    puertoRtspExterno: datos.puertoRtspExterno ?? null,
    puertoOnvifExterno: datos.puertoOnvifExterno ?? null,
  });
  const camara = await prisma.camara.create({
    data: {
      casaId,
      puertoRtsp: m.puertoRtsp,
      puertoOnvif: m.puertoOnvif,
      usuario: m.usuario,
      orden: cantidad,
      ...datosParaBase(datos),
      nombre: datos.nombre,
      marca: datos.marca,
      ipLocal: datos.ipLocal,
      // Sin ONVIF no hay giro (salvo ICSee por el 34567, que gira por ese mismo puerto)
      ...(m.protocolo === "rtsp" && (datos.puertoOnvif === null || (datos.puertoOnvif === undefined && m.puertoOnvif === null))
        ? { tienePtz: false }
        : {}),
    },
  });
  res.status(201).json(camaraAdminDTO(camara));
});

adminCamaras.put("/:id", async (req, res) => {
  const id = leerId(req.params.id);
  const datos = esquemaCamara.partial().parse(req.body);
  const actual = await prisma.camara.findUnique({ where: { id } });
  if (!actual) throw noEncontrado("Cámara no encontrada");
  const dvrip = esDvrip(datos.marca ?? actual.marca);
  await verificarNoRepetida(
    actual.casaId,
    {
      ipLocal: datos.ipLocal ?? actual.ipLocal,
      puertoRtsp: datos.puertoRtsp ?? actual.puertoRtsp,
      puertoRtspExterno: datos.puertoRtspExterno === undefined ? actual.puertoRtspExterno : datos.puertoRtspExterno,
      puertoOnvifExterno: datos.puertoOnvifExterno === undefined ? actual.puertoOnvifExterno : datos.puertoOnvifExterno,
    },
    id,
  );
  const camara = await prisma.camara.update({
    where: { id },
    data: { ...datosParaBase(datos), ...(datos.puertoOnvif === null && !dvrip ? { tienePtz: false } : {}) },
  });
  await olvidarCamara(id);
  void sincronizar(camara.casaId, id);
  res.json(camaraAdminDTO(camara));
});

adminCamaras.delete("/:id", async (req, res) => {
  const id = leerId(req.params.id);
  const camara = await prisma.camara.findUnique({ where: { id } });
  if (!camara) throw noEncontrado("Cámara no encontrada");
  await prisma.camara.delete({ where: { id } });
  await olvidarCamara(id, true);
  void sincronizar(camara.casaId, id);
  res.status(204).end();
});

/** Borra todas las grabaciones de una cámara: INTERNA = formatea la tarjeta; EXTERNA = lo guardado en la nube. */
adminCamaras.post("/:id/vaciar", async (req, res) => {
  const { origen } = z.object({ origen: z.enum(["INTERNA", "EXTERNA"]) }).parse(req.body);
  const camara = await prisma.camara.findUnique({ where: { id: leerId(req.params.id) } });
  if (!camara) throw noEncontrado("Cámara no encontrada");
  logger.warn({ camaraId: camara.id, origen, usuarioId: usuarioDe(req).id }, "Cámara: se piden borrar todas las grabaciones");
  if (origen === "EXTERNA") {
    await vaciarNube(camara.id);
    return void res.status(202).json({ memoria: null });
  }
  res.json({ memoria: await vaciarMemoriaInterna(camara) });
});

/** Prueba la memoria externa: guarda, lee y borra un archivo chico en Backblaze. */
adminCamaras.post("/nube/probar", async (_req, res) => {
  res.json(await probarNube());
});

/**
 * Prueba la conexión con los datos del formulario (antes de guardar). Con `camaraId` y sin `password`
 * usa la contraseña ya guardada.
 */
adminCamaras.post("/probar", async (req, res) => {
  const datos = esquemaCamara
    .extend({ casaId: z.number().int().positive(), camaraId: z.number().int().positive().optional() })
    .parse(req.body);
  if (!(await prisma.casa.findUnique({ where: { id: datos.casaId } }))) throw noEncontrado("Casa no encontrada");
  const m = marcaDe(datos.marca);
  let password = datos.password ?? "";
  if (datos.password === undefined && datos.camaraId) {
    const guardada = await prisma.camara.findFirst({ where: { id: datos.camaraId, casaId: datos.casaId } });
    if (guardada) password = configDe(guardada).password;
  }
  const resultado = await probarCamara(
    {
      marca: datos.marca,
      ipLocal: datos.ipLocal,
      puertoRtsp: datos.puertoRtsp ?? m.puertoRtsp,
      puertoOnvif: datos.puertoOnvif === undefined ? m.puertoOnvif : datos.puertoOnvif,
      puertoRtspExterno: datos.puertoRtspExterno ?? null,
      puertoOnvifExterno: datos.puertoOnvifExterno ?? null,
      usuario: datos.usuario ?? m.usuario,
      password,
      rutaRtsp: datos.rutaRtsp || null,
      calidad: datos.calidad ?? "ALTA",
    },
    datos.casaId,
  );
  res.json(resultado);
});
