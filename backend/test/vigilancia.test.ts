import http from "http";
import { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { prisma } from "../src/core/prisma";
import { config } from "../src/core/config";
import { enviarPush } from "../src/core/notificaciones/push";
import { enviarSms } from "../src/core/notificaciones/sms";
import { _reiniciarEstadoInterno, registrarPersona } from "../src/modules/alarma/alarma.service";
import { cambiarAlarma, detenerArmados, reintentarArmado, TIEMPOS } from "../src/modules/alarma/armado.service";
import { HUELLA, Persona } from "../src/modules/camaras/detector";
import { fotosContinuas } from "../src/modules/camaras/go2rtc";
import { Seguimiento } from "../src/modules/camaras/seguimiento";
import { detenerVigilancia, fuentes, iniciarVigilancia, TIEMPOS_CAMARA } from "../src/modules/camaras/vigilancia";
import { limpiarViejos } from "../src/modules/mantenimiento/mantenimiento";
import { app, auth, escenario, limpiarBase, vincularPlaca } from "./ayudas";

vi.mock("../src/core/notificaciones/push", () => ({ enviarPush: vi.fn(async () => 1), esTokenPushValido: () => true }));
vi.mock("../src/core/notificaciones/sms", () => ({ enviarSms: vi.fn(async () => ({ ok: true })), smsHabilitado: () => true }));
vi.mock("../src/core/mqtt/comandos", () => ({ enviarComando: vi.fn(async () => ({ ok: true, error: null })), resolverAck: vi.fn() }));

const TOTAL = HUELLA.ancho * HUELLA.alto;
const fondo = (v = 100) => new Uint8Array(TOTAL).fill(v);
/** Huella con una figura pintada donde está la persona */
const conFigura = (p: { x: number; y: number; w: number; h: number }, base = 100) => {
  const h = fondo(base);
  for (let y = Math.floor(p.y * HUELLA.alto); y < (p.y + p.h) * HUELLA.alto; y++)
    for (let x = Math.floor(p.x * HUELLA.ancho); x < (p.x + p.w) * HUELLA.ancho; x++) if (y < HUELLA.alto && x < HUELLA.ancho) h[y * HUELLA.ancho + x] = 200;
  return h;
};
const persona = (x: number, extra: Partial<Persona> = {}): Persona => ({ x, y: 0.3, w: 0.12, h: 0.5, p: 0.8, ...extra });

describe("seguimiento: qué cuenta como una persona", () => {
  const pasar = (pasos: { p: Persona[]; h: Uint8Array }[], cada = 400) => {
    const s = new Seguimiento();
    return pasos.map((x, i) => s.paso(x.p, x.h, 1000 + i * cada)).findIndex((r) => r !== null);
  };
  it("alguien que camina se confirma en pocas imágenes", () => {
    const pasos = [0.1, 0.14, 0.2, 0.26, 0.32].map((x) => ({ p: [persona(x)], h: conFigura(persona(x)) }));
    expect(pasar(pasos)).toBe(2);
  });
  it("un póster (siempre igual) nunca, aunque se lo vea cien veces", () => {
    const h = conFigura(persona(0.4));
    expect(pasar(Array.from({ length: 100 }, () => ({ p: [persona(0.4)], h })))).toBe(-1);
  });
  it("un recuadro que salta sin que cambie la imagen, tampoco", () => {
    const h = conFigura(persona(0.4));
    expect(pasar(Array.from({ length: 40 }, (_, i) => ({ p: [persona(0.4, i % 2 ? { h: 0.25, w: 0.08 } : {})], h })))).toBe(-1);
  });
  it("si prenden la luz o gira la cámara, empieza de nuevo", () => {
    const s = new Seguimiento();
    s.paso([persona(0.1)], conFigura(persona(0.1), 30), 1000);
    s.paso([persona(0.2)], conFigura(persona(0.2), 30), 1500);
    expect(s.paso([persona(0.3)], conFigura(persona(0.3), 120), 2000)).toBeNull();
  });
  it("una cosa muy chiquita no cuenta", () => {
    const pasos = [0.1, 0.14, 0.2, 0.26].map((x) => ({ p: [persona(x, { h: 0.05, w: 0.02 })], h: conFigura(persona(x)) }));
    expect(pasar(pasos)).toBe(-1);
  });
});

it("separa las imágenes que manda go2rtc, aunque lleguen partidas", async () => {
  const jpg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, 7), Buffer.from([0xff, 0xd9])]);
  const s = http.createServer((q, r) => {
    if (q.method === "PUT") return r.end();
    const todo = Buffer.concat([50, 900, 3].flatMap((n) => [Buffer.from(`--frame\r\nContent-Length: ${n + 4}\r\n\r\n`), jpg(n), Buffer.from("\r\n")]));
    for (let i = 0; i < todo.length; i += 37) r.write(todo.subarray(i, i + 37));
    r.end();
  });
  await new Promise<void>((r) => s.listen(0, r));
  const antes = config.GO2RTC_URL;
  config.GO2RTC_URL = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const largos: number[] = [];
  for await (const f of fotosContinuas(1, new AbortController().signal)) largos.push(f.length);
  config.GO2RTC_URL = antes;
  s.close();
  expect(largos).toEqual([54, 904, 7]);
});

describe("cámaras que vigilan", () => {
  let e: Awaited<ReturnType<typeof escenario>>;
  let comedor: number, frente: number;
  /** Qué ve cada cámara ahora: null = no da imagen */
  let ve: Map<number, number | "nadie" | null>;
  const original = { ...fuentes };
  const tiempos = { ...TIEMPOS };
  const tiemposCamara = { ...TIEMPOS_CAMARA };
  const esperar = async (cond: () => unknown, ms = 6000) => {
    for (const fin = Date.now() + ms; Date.now() < fin; ) {
      if (await cond()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  const casa = async () => (await request(app).get(`/api/casas/${e.casa.id}`).set(auth(e.t.dueno))).body.estado;
  const pushes = (tipo: string) => vi.mocked(enviarPush).mock.calls.filter((c) => c[1].tipo === tipo);
  const camina = async (id: number) => {
    for (const x of [0.1, 0.16, 0.22, 0.28, 0.34, 0.4, 0.46]) {
      ve.set(id, x);
      await new Promise((r) => setTimeout(r, 180));
    }
    ve.set(id, "nadie");
  };

  beforeEach(async () => {
    await limpiarBase();
    _reiniciarEstadoInterno();
    vi.mocked(enviarPush).mockClear();
    vi.mocked(enviarSms).mockClear();
    Object.assign(TIEMPOS, { maxMs: 1500, insistirMs: 150, salidaMs: 0 });
    Object.assign(TIEMPOS_CAMARA, { analizarMs: 30, quietaMs: 100, sinImagenMs: 600, caidaMs: 900, reintentosMs: [100], repetirMs: 60_000 });
    e = await escenario();
    await vincularPlaca(e.casa.id, "A1B2C3D4E5F6");
    const crear = (nombre: string, orden: number, casaId = e.casa.id) => prisma.camara.create({ data: { nombre, orden, casaId, ipLocal: `10.0.0.${orden}` } });
    comedor = (await crear("Comedor", 1)).id;
    frente = (await crear("Frente", 2)).id;
    ve = new Map([
      [comedor, "nadie"],
      [frente, "nadie"],
    ]);
    Object.assign(fuentes, {
      async *imagenes(c: { id: number }, signal: AbortSignal) {
        while (!signal.aborted) {
          const v = ve.get(c.id);
          if (v === null) throw new Error("sin imagen");
          yield Buffer.from(String(v));
          await new Promise((r) => setTimeout(r, 25));
        }
      },
      cerrar: async () => undefined,
      buscarPersonas: async (j: Buffer) => (String(j) === "nadie" ? [] : [persona(Number(String(j)))]),
      huella: async (j: Buffer) => (String(j) === "nadie" ? fondo() : conFigura(persona(Number(String(j))))),
      fotoConRecuadro: async () => Buffer.from("la-foto"),
    });
  });
  afterEach(() => {
    detenerVigilancia();
    detenerArmados();
    Object.assign(fuentes, original);
    Object.assign(TIEMPOS, tiempos);
    Object.assign(TIEMPOS_CAMARA, tiemposCamara);
  });

  it("la cámara elegida ve a alguien: alarma igual que una puerta, con su nombre, SMS y foto", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    expect(await esperar(async () => (await casa()).alarmaArmada)).toBe(true);
    expect((await casa()).camaras).toEqual([
      { id: comedor, nombre: "Comedor", vigila: true, estado: "LISTO" },
      { id: frente, nombre: "Frente", vigila: false, estado: null },
    ]);
    await camina(comedor);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
    const [a, msg] = pushes("ALARMA")[0];
    expect(a).toEqual(expect.arrayContaining([e.dueno.id, e.familiar.id, e.guardia.id]));
    expect(msg).toMatchObject({ alarma: true, titulo: "🚨 ¡ALARMA! Persona detectada en Comedor", datos: { camaraId: comedor } });
    expect(await esperar(() => vi.mocked(enviarSms).mock.calls.length > 0)).toBe(true);
    expect(vi.mocked(enviarSms).mock.calls[0][1]).toContain("la cámara Comedor vio a una persona");

    const ev = (await request(app).get(`/api/casas/${e.casa.id}/eventos`).set(auth(e.t.dueno))).body.items.find((x: { tipo: string }) => x.tipo === "PERSONA_DETECTADA");
    expect(ev).toMatchObject({ severidad: "CRITICA", camara: { id: comedor, nombre: "Comedor" }, tieneFoto: true, dispositivo: null });
    const foto = (t: string) => request(app).get(`/api/camaras/detecciones/${ev.id}`).set(auth(t));
    expect(String((await foto(e.t.familiar)).body)).toBe("la-foto");
    expect((await foto(e.t.ajeno)).status).toBe(404);
    expect((await foto(e.t.guardia)).status).toBe(403); // el admin no habilitó las cámaras para la guardia
    // Sigue caminando: no manda una notificación por paso
    await camina(comedor);
    expect(pushes("ALARMA")).toHaveLength(1);
  });

  it("la que no se eligió no avisa; desarmada tampoco", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    await esperar(async () => (await casa()).alarmaArmada);
    await camina(frente);
    await cambiarAlarma(e.dueno.id, e.casa.id, false);
    await camina(comedor);
    expect(pushes("ALARMA")).toHaveLength(0);
    expect((await casa()).camaras.every((c: { vigila: boolean }) => !c.vigila)).toBe(true);
    expect(await registrarPersona(comedor, Buffer.from("x"))).toBeNull();
  });

  it("sin elegir cámaras (o con la app vieja, que no las manda) arma como siempre", async () => {
    const r = await request(app).put(`/api/casas/${e.casa.id}/alarma`).set(auth(e.t.dueno)).send({ armada: true });
    expect(r.body.estado.alarmaArmada).toBe(true);
    await camina(comedor);
    expect(pushes("ALARMA")).toHaveLength(0);
  });

  it("da tiempo a salir: no avisa por el que se está yendo", async () => {
    TIEMPOS.salidaMs = 2500;
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    await esperar(async () => (await casa()).alarmaArmada);
    await camina(comedor);
    expect(pushes("ALARMA")).toHaveLength(0);
    await esperar(async () => Date.parse((await casa()).camarasDesde) < Date.now());
    await new Promise((r) => setTimeout(r, 200));
    await camina(comedor);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("una cámara que no da imagen: arma lo demás, avisa cuál y se reintenta solo esa", async () => {
    ve.set(comedor, null);
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor, frente]);
    expect((await casa()).alarmaArmada).toBe(false);
    expect(await esperar(async () => (await casa()).alarmaArmada)).toBe(true);
    expect((await casa()).camaras.map((c: { estado: string }) => c.estado)).toEqual(["FALLO", "LISTO"]);
    expect(await esperar(() => pushes("ARMADO").length === 1)).toBe(true);
    expect(pushes("ARMADO")[0][1].titulo).toContain("Comedor");
    expect((await prisma.evento.findFirstOrThrow({ where: { tipo: "ALARMA_ARMADA" } })).valor).toBe("no respondió: Comedor · vigila: Frente");
    void reintentarArmado(e.dueno.id, e.casa.id);
    await esperar(async () => (await casa()).armando);
    ve.set(comedor, "nadie");
    expect(await esperar(async () => (await casa()).camaras[0].estado === "LISTO" && !(await casa()).armando)).toBe(true);
  });

  it("dejar afuera una cámara no reinicia el tiempo de salida de las otras", async () => {
    TIEMPOS.salidaMs = 60_000;
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor, frente]);
    await esperar(async () => (await casa()).alarmaArmada);
    const antes = (await casa()).camarasDesde;
    await new Promise((r) => setTimeout(r, 50));
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    expect((await casa()).camarasDesde).toBe(antes);
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor, frente]);
    expect((await casa()).camarasDesde).not.toBe(antes);
  });

  it("si se corta mientras vigilaba avisa, y cuando vuelve también (y sigue vigilando)", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    await esperar(async () => (await casa()).alarmaArmada);
    ve.set(comedor, null);
    expect(await esperar(() => pushes("ARMADO").some((c) => c[1].titulo.includes("dejó de vigilar")))).toBe(true);
    expect((await casa()).camaras[0].estado).toBe("CAIDA");
    ve.set(comedor, "nadie");
    expect(await esperar(() => pushes("ARMADO").some((c) => c[1].titulo.includes("volvió a vigilar")))).toBe(true);
    await camina(comedor);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("si se reinicia el servidor con la alarma armada, sigue vigilando", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    await esperar(async () => (await casa()).alarmaArmada);
    detenerVigilancia();
    await camina(comedor);
    expect(pushes("ALARMA")).toHaveLength(0);
    await iniciarVigilancia();
    await new Promise((r) => setTimeout(r, 300));
    await camina(comedor);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("armar, desarmar y volver a armar enseguida no la deja sin confirmar", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    for (let i = 0; i < 6; i++) {
      await cambiarAlarma(e.dueno.id, e.casa.id, false);
      await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    }
    expect(await esperar(async () => (await casa()).camaras[0].estado === "LISTO" && (await casa()).alarmaArmada, 3000)).toBe(true);
    await camina(comedor);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("con retardo de entrada, desarmar a tiempo evita la alarma", async () => {
    await prisma.casa.update({ where: { id: e.casa.id }, data: { retardoEntradaSeg: 2 } });
    await cambiarAlarma(e.dueno.id, e.casa.id, true, [], [comedor]);
    await esperar(async () => (await casa()).alarmaArmada);
    await camina(comedor);
    expect(await esperar(async () => (await prisma.evento.count({ where: { tipo: "PERSONA_DETECTADA", severidad: "ALERTA" } })) === 1)).toBe(true);
    await cambiarAlarma(e.dueno.id, e.casa.id, false);
    await new Promise((r) => setTimeout(r, 2300));
    expect(pushes("ALARMA")).toHaveLength(0);
  });

  it("no acepta cámaras de otra casa, y una casa solo con cámaras también se arma", async () => {
    const ajena = await prisma.camara.create({ data: { nombre: "Otra", casaId: e.casaAjena.id, ipLocal: "10.0.0.9" } });
    ve.set(ajena.id, "nadie");
    const r = await request(app).put(`/api/casas/${e.casa.id}/alarma`).set(auth(e.t.dueno)).send({ armada: true, camaras: [ajena.id] });
    expect(r.body.error).toBe("camara_invalida");
    await cambiarAlarma(e.ajeno.id, e.casaAjena.id, true, [], [ajena.id]);
    expect(await esperar(async () => (await prisma.casa.findUniqueOrThrow({ where: { id: e.casaAjena.id } })).alarmaArmada)).toBe(true);
  });

  it("las fotos se borran a los 30 días y el evento queda", async () => {
    const ev = await prisma.evento.create({
      data: { tipo: "PERSONA_DETECTADA", severidad: "CRITICA", casaId: e.casa.id, fechaHora: new Date(Date.now() - 31 * 86_400_000), foto: { create: { datos: Buffer.from("x") } } },
    });
    await limpiarViejos();
    expect(await prisma.eventoFoto.count()).toBe(0);
    expect(await prisma.evento.count({ where: { id: ev.id } })).toBe(1);
  });
});
