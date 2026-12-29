import http from "http";
import { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { WebSocket } from "ws";
import type { Rol } from "@prisma/client";

/**
 * Grabaciones de la tarjeta SD, con una cámara de mentira. Los datos que hacen falta de la base se simulan acá,
 * así que estas pruebas no tocan ninguna base.
 */
const base = vi.hoisted(() => ({
  camara: {} as Record<string, unknown>,
  guardiaVeCamaras: false,
  usuarios: new Map<number, { rol: string }>(),
}));
vi.mock("../src/core/prisma", () => ({
  prisma: {
    usuario: { findUnique: async ({ where }: { where: { id: number } }) => (base.usuarios.has(where.id) ? { activo: true, tokenVersion: 0, ...base.usuarios.get(where.id) } : null) },
    camara: {
      findUnique: async ({ where }: { where: { id: number } }) =>
        where.id === base.camara.id ? { ...base.camara, casa: { guardiaVeCamaras: base.guardiaVeCamaras } } : null,
    },
    casa: { findUnique: async () => ({ id: 3, direccionPublica: "127.0.0.1", guardiaVeCamaras: base.guardiaVeCamaras }), findFirst: async () => ({ id: 3 }) },
    // El usuario 1 es de la casa; el 2, no
    casaMiembro: { findUnique: async ({ where }: { where: { casaId_usuarioId: { usuarioId: number } } }) => (where.casaId_usuarioId.usuarioId === 1 ? { rol: "FAMILIAR" } : null) },
    dispositivo: { findFirst: async () => null },
  },
}));

import { firmarAcceso } from "../src/core/auth/tokens";
import { crearApp } from "../src/app";
import { ClienteDvrip } from "../src/modules/camaras/dvrip";
import { olvidarCamara } from "../src/modules/camaras/camaras.service";
import { archivosDelDia, ConversorGrabacion, diasDelMes, juntarTramos, memoriaDe, ReproductorGrabacion, SalidaVideo, SeparadorCuadros } from "../src/modules/camaras/grabaciones";
import { cerrarVideoGrabaciones, iniciarVideoGrabaciones } from "../src/modules/camaras/grabaciones.ws";
import { aAvcc, separarNal } from "../src/modules/camaras/mp4";
import { ArchivoFalso, crearCamaraFalsa, cuadroCompleto, cuadroParcial, cuadroSonido } from "./camara-icsee-falsa";

const INICIO = Buffer.from([0, 0, 0, 1]);
const SPS = Buffer.from("274d00339da81e008bf8d840", "hex");
const PPS = Buffer.from("28ce3c80", "hex");
const imagen = Buffer.concat([INICIO, SPS, INICIO, PPS, INICIO, Buffer.from([0x25, ...Array(60).fill(0x11)])]);
const parcial = Buffer.concat([INICIO, Buffer.from([0x21, ...Array(30).fill(0x22)])]);
const segundo = (momento: string) =>
  Buffer.concat([cuadroCompleto(imagen, momento), ...Array.from({ length: 9 }, () => Buffer.concat([cuadroSonido(), cuadroParcial(parcial)]))]);

const archivos: ArchivoFalso[] = [
  { desde: "2026-12-22 10:00:00", hasta: "2026-12-22 10:00:10" },
  { desde: "2026-12-22 10:00:10", hasta: "2026-12-22 10:00:15" },
  { desde: "2026-12-22 12:00:00", hasta: "2026-12-22 12:00:05" },
];
const conexion = (puerto: number) => ({ host: "127.0.0.1", puerto, usuario: "u", password: "p", timeoutMs: 2000 });
const horas = (s: SalidaVideo[]) => s.flatMap((x) => (x.tipo === "hora" ? [`${x.m}=${x.r.slice(11)}`] : []));

describe("formato del video de la cámara", () => {
  it("separa los cuadros aunque lleguen en cualquier corte y descarta el sonido", () => {
    const todo = segundo("2026-12-22 23:59:58");
    for (const corte of [1, 7, 16, 33, 1000]) {
      const s = new SeparadorCuadros();
      const cuadros = [];
      for (let i = 0; i < todo.length; i += corte) cuadros.push(...s.agregar(todo.subarray(i, i + corte)));
      expect(cuadros).toHaveLength(10);
      expect(cuadros[0]).toMatchObject({ tipo: "completo", fps: 10, ancho: 640, alto: 360, momento: "2026-12-22 23:59:58", h264: true });
      expect(cuadros[9].datos.equals(parcial)).toBe(true);
    }
  });

  it("arma el video con el códec, las horas y sin los datos de configuración repetidos", () => {
    const c = new ConversorGrabacion();
    const s = new SeparadorCuadros();
    const salida = [...s.agregar(Buffer.concat([segundo("2026-12-22 10:00:00"), segundo("2026-12-22 10:00:01")])).flatMap((x) => c.agregar(x)), ...c.cerrarGrupo()];
    expect(salida[0]).toEqual({ tipo: "formato", mime: 'video/mp4; codecs="avc1.4D0033"' });
    expect(salida.filter((x) => x.tipo === "formato")).toHaveLength(1);
    expect(horas(salida)).toEqual(["0=10:00:00", "1=10:00:01"]);
    const videos = salida.flatMap((x) => (x.tipo === "video" ? [x.datos] : []));
    expect(videos[0].subarray(4, 8).toString()).toBe("ftyp");
    expect(videos[1].subarray(4, 8).toString()).toBe("moof");
    expect(videos).toHaveLength(5); // encabezado + 4 pedazos de medio segundo
  });

  it("no muestra nada hasta la primera imagen completa y avisa si es H.265", () => {
    const c = new ConversorGrabacion();
    expect(c.agregar({ tipo: "parcial", datos: parcial, crudo: parcial })).toEqual([]);
    const h265 = new SeparadorCuadros().agregar(Buffer.concat([segundo("2026-12-22 10:00:00")]))[0];
    expect(() => c.agregar({ ...h265, h264: false } as never)).toThrow(/H\.265/);
  });

  it("separa unidades con los dos códigos de inicio", () => {
    const nals = separarNal(Buffer.from([0, 0, 0, 1, 0x67, 9, 0, 0, 1, 0x68, 8, 0, 0, 0, 1, 0x65, 7]));
    expect(nals.map((n) => [...n])).toEqual([[0x67, 9], [0x68, 8], [0x65, 7]]);
    expect([...aAvcc(nals.slice(0, 1))]).toEqual([0, 0, 0, 2, 0x67, 9]);
  });
});

describe("tarjeta SD", () => {
  it("lista un día con más archivos de los que la cámara manda por vez", async () => {
    const muchos = Array.from({ length: 150 }, (_, i) => {
      const t = (s: number) => new Date(Date.UTC(2026, 11, 22, 8, 0, i * 60 + s)).toISOString().slice(0, 19).replace("T", " ");
      return { desde: t(0), hasta: t(20) };
    });
    const camara = await crearCamaraFalsa({ archivos: muchos, segundo });
    const k = new ClienteDvrip(conexion(camara.puerto));
    expect(await archivosDelDia(k, "2026-12-22")).toHaveLength(150);
    expect(await archivosDelDia(k, "2026-12-23")).toEqual([]);
    expect(await memoriaDe(k)).toEqual({ totalMb: 58313, libreMb: 1024, desde: "2026-12-22 08:00:00" });
    k.cerrar();
    camara.cerrar();
  });

  it("encuentra los días del mes con grabaciones sin recorrer todos los archivos", async () => {
    const texto = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const varios = (dia: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ desde: texto(Date.UTC(2026, 11, dia, 1, i)), hasta: texto(Date.UTC(2026, 11, dia, 1, i, 30)) }));
    const lista = [
      { desde: "2026-11-30 23:59:50", hasta: "2026-12-01 00:00:00" }, // termina justo a medianoche: no es de diciembre
      ...varios(3, 200),
      { desde: "2026-12-07 23:59:50", hasta: "2026-12-08 00:00:20" },
      ...varios(20, 70),
      ...varios(31, 2),
    ];
    const camara = await crearCamaraFalsa({ archivos: lista, segundo });
    const k = new ClienteDvrip(conexion(camara.puerto));
    const pedidos = vi.spyOn(k, "pedir");
    expect(await diasDelMes(k, "2026-12")).toEqual(["2026-12-03", "2026-12-07", "2026-12-08", "2026-12-20", "2026-12-31"]);
    expect(pedidos.mock.calls.length).toBeLessThanOrEqual(4);
    expect(await diasDelMes(k, "2026-10")).toEqual([]);
    k.cerrar();
    camara.cerrar();
  });

  it("junta los archivos pegados y avisa si no hay tarjeta", async () => {
    expect(juntarTramos(archivos.map((a) => ({ ...a, nombre: a.desde })))).toEqual([
      { desde: "2026-12-22 10:00:00", hasta: "2026-12-22 10:00:15" },
      { desde: "2026-12-22 12:00:00", hasta: "2026-12-22 12:00:05" },
    ]);
    const camara = await crearCamaraFalsa({ archivos: [], segundo, sinTarjeta: true });
    const k = new ClienteDvrip(conexion(camara.puerto));
    expect(await memoriaDe(k)).toBeNull();
    k.cerrar();
    camara.cerrar();
  });

  it("reproduce desde una hora, sigue con el próximo archivo y saltea los huecos", async () => {
    const camara = await crearCamaraFalsa({ archivos, segundo });
    const salida: SalidaVideo[] = [];
    const lista = archivos.map((a, i) => ({ ...a, nombre: `a${i}` }));
    await new ReproductorGrabacion({ conexion: conexion(camara.puerto), archivos: lista, desde: "2026-12-22 10:00:07", hasta: "2026-12-22 12:00:02", alSalir: (s) => salida.push(s) }).reproducir();
    expect(camara.estado.reproducciones).toEqual([
      { archivo: "a0", desde: "2026-12-22 10:00:07" },
      { archivo: "a1", desde: "2026-12-22 10:00:10" },
      { archivo: "a2", desde: "2026-12-22 12:00:00" },
    ]);
    // 3 s del primero, 5 del segundo y el tercero hasta las 12:00:02
    expect(horas(salida)).toEqual(["0=10:00:07", "1=10:00:08", "2=10:00:09", "3=10:00:10", "4=10:00:11", "5=10:00:12", "6=10:00:13", "7=10:00:14", "8=12:00:00", "9=12:00:01", "10=12:00:02"]);
    camara.cerrar();
  });

  it("en pausa frena a la cámara y avisa si se corta la conexión", async () => {
    const pesado = (m: string) => Buffer.concat([cuadroCompleto(Buffer.concat([imagen, Buffer.alloc(400_000, 0x33)]), m)]);
    const largo = [{ nombre: "x", desde: "2026-12-22 10:00:00", hasta: "2026-12-22 10:30:00" }];
    const camara = await crearCamaraFalsa({ archivos: largo, segundo: pesado, ritmoMs: 2 });
    let recibidos = 0;
    const r = new ReproductorGrabacion({ conexion: conexion(camara.puerto), archivos: largo, desde: largo[0].desde, hasta: largo[0].hasta, alSalir: (s) => (recibidos += s.tipo === "hora" ? 1 : 0) });
    const fin = r.reproducir();
    const resultado = expect(fin).rejects.toThrow("Se cortó la conexión con la cámara");
    await vi.waitFor(() => expect(recibidos).toBeGreaterThan(3));
    r.pausar(true);
    const alPausar = recibidos;
    await new Promise((x) => setTimeout(x, 300));
    expect(recibidos).toBeLessThanOrEqual(alPausar + 1);
    r.pausar(false);
    await vi.waitFor(() => expect(recibidos).toBeGreaterThan(alPausar + 5));
    camara.cortar();
    await resultado;
    camara.cerrar();
  });
});

describe("API de grabaciones", () => {
  const app = crearApp();
  const servidor = http.createServer(app);
  let camara: Awaited<ReturnType<typeof crearCamaraFalsa>>;
  let ws: string;
  const con = (id: number) => ({ Authorization: `Bearer ${firmarAcceso({ id, rol: base.usuarios.get(id)!.rol as Rol, ver: 0 })}` });

  beforeAll(async () => {
    camara = await crearCamaraFalsa({ archivos, segundo });
    base.usuarios.set(1, { rol: "CLIENTE" }).set(2, { rol: "CLIENTE" }).set(3, { rol: "GUARDIA" });
    iniciarVideoGrabaciones(servidor);
    await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
    ws = `ws://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    base.guardiaVeCamaras = false;
    base.camara = { id: 9, casaId: 3, nombre: "Frente", marca: "ICSEE_DVRIP", activa: true, ipLocal: "127.0.0.1", puertoRtsp: camara.puerto, puertoRtspExterno: null, puertoOnvif: null, puertoOnvifExterno: null, usuario: "u", passwordEnc: null, rutaRtsp: null, calidad: "BAJA" };
    await olvidarCamara(9);
  });
  afterAll(() => {
    cerrarVideoGrabaciones();
    servidor.close();
    camara.cerrar();
  });

  const pedir = (id: number, q = "fecha=2026-12-22") => request(app).get(`/api/camaras/9/grabaciones?${q}`).set(con(id));
  const sesion = (id: number, cuerpo: object) => request(app).post("/api/camaras/9/grabaciones/sesion").set(con(id)).send(cuerpo);
  const rango = { desde: "2026-12-22 10:00:12", hasta: "2026-12-22 23:59:59" };

  function ver(url: string) {
    return new Promise<{ avisos: { tipo: string; r?: string; mensaje?: string }[]; videos: Buffer[] }>((resolve, reject) => {
      const avisos: { tipo: string }[] = [];
      const videos: Buffer[] = [];
      const c = new WebSocket(`${ws}${url}`);
      c.on("message", (d, binario) => (binario ? videos.push(d as Buffer) : avisos.push(JSON.parse(String(d)))));
      c.on("close", () => resolve({ avisos, videos }));
      c.on("error", reject);
    });
  }

  it("la familia ve qué hay grabado; una persona ajena, no", async () => {
    const r = await pedir(1);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ origen: "INTERNA", fecha: "2026-12-22", memoria: { totalMb: 58313 } });
    expect(r.body.tramos).toHaveLength(2);
    expect((await pedir(1, "fecha=2026-12-21")).body.tramos).toEqual([]);
    expect((await pedir(2)).status).toBe(404);
    expect((await sesion(2, rango)).status).toBe(404);
  });

  it("valida la fecha y el horario, y la memoria externa todavía no está", async () => {
    for (const q of ["", "fecha=2026-13-01", "fecha=2026-02-30", "fecha=ayer"]) expect((await pedir(1, q)).status).toBe(400);
    // La casa no la tiene contratada
    expect((await pedir(1, "fecha=2026-12-22&origen=EXTERNA")).body.error).toBe("sin_memoria_externa");
    expect((await sesion(1, { desde: rango.hasta, hasta: rango.desde })).status).toBe(400);
    expect((await sesion(1, { ...rango, hasta: "2026-12-23 10:00:00" })).status).toBe(400);
    expect((await sesion(1, { ...rango, desde: "2026-12-22 25:00:00" })).status).toBe(400);
  });

  it("dice qué días del mes tienen grabaciones, con los mismos permisos", async () => {
    const dias = (id: number, q: string) => request(app).get(`/api/camaras/9/grabaciones/dias?${q}`).set(con(id));
    expect((await dias(1, "mes=2026-12")).body).toEqual({ mes: "2026-12", dias: ["2026-12-22"] });
    expect((await dias(1, "mes=2026-13")).status).toBe(400);
    expect((await dias(1, "mes=2026-12&origen=EXTERNA")).body.error).toBe("sin_memoria_externa");
    expect((await dias(2, "mes=2026-12")).status).toBe(404);
    // La guardia, solo con permiso del cliente
    expect((await dias(3, "mes=2026-12")).status).toBeGreaterThanOrEqual(403);
  });

  it("las cámaras de otro tipo avisan que no se puede", async () => {
    base.camara.marca = "HIKVISION";
    expect((await pedir(1)).body.error).toBe("sin_grabaciones");
  });

  it("manda el video por WebSocket con un pase que sirve una sola vez", async () => {
    const { body } = await sesion(1, rango);
    expect(body.url).toMatch(/^\/api\/camaras\/grabacion\?pase=/);
    const r = await ver(body.url);
    expect(r.avisos.at(-1)).toEqual({ tipo: "fin" });
    expect(r.avisos.filter((a) => a.tipo === "hora").map((a) => a.r!.slice(11))).toEqual(["10:00:12", "10:00:13", "10:00:14", "12:00:00", "12:00:01", "12:00:02", "12:00:03", "12:00:04"]);
    expect(r.videos.length).toBeGreaterThan(8);
    await expect(ver(body.url)).rejects.toThrow("401");
  });

  it("si la cámara no responde, la app recibe el motivo", async () => {
    base.camara.puertoRtsp = 1;
    expect((await pedir(1)).status).toBe(504);
    const r = await ver((await sesion(1, rango)).body.url);
    expect(r.avisos).toEqual([{ tipo: "error", mensaje: expect.stringContaining("No se pudo conectar con la cámara") }]);
  });
});
