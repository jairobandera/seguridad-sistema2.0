import http from "http";
import { AddressInfo } from "net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { WebSocket } from "ws";
import type { Camara, Rol } from "@prisma/client";

/** Memoria externa: cámara, nube y base de mentira (estas pruebas no tocan ninguna base ni servicio real). */
type Fila = { id: number; casaId: number; camaraId: number; clave: string; version: string | null; desde: string; hasta: string; bytes: number };
const base = vi.hoisted(() => ({
  camaras: [] as Record<string, unknown>[],
  casa: { id: 3, activa: true, direccionPublica: "127.0.0.1", guardiaVeCamaras: false, memoriaExterna: true, memoriaExternaSiempre: true, alarmaArmada: false, memoriaExternaBaja: null as Date | null },
  eventos: [] as { tipo: string; fechaHora: Date }[],
  filas: [] as unknown[],
  usuarios: new Map<number, { rol: string }>(),
}));
const filas = () => base.filas as Fila[];

vi.mock("../src/core/prisma", () => {
  const cumple = (f: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([k, v]) => {
      const x = f[k] as never;
      if (v === null || typeof v !== "object" || v instanceof Date) return x === v;
      return Object.entries(v).every(([op, y]) => {
        if (op === "in") return (y as unknown[]).includes(x);
        if (x === null || x === undefined) return false;
        return op === "lt" ? x < (y as never) : op === "lte" ? x <= (y as never) : op === "gt" ? x > (y as never) : x >= (y as never);
      });
    });
  const buscar = (where?: Record<string, unknown>) =>
    (base.filas as Record<string, unknown>[]).filter((f) => cumple(f, where)).sort((a, b) => String(a.desde).localeCompare(String(b.desde)));
  let id = 0;
  return {
    prisma: {
      usuario: { findUnique: async ({ where }: { where: { id: number } }) => (base.usuarios.has(where.id) ? { activo: true, tokenVersion: 0, ...base.usuarios.get(where.id) } : null) },
      camara: {
        findUnique: async ({ where }: { where: { id: number } }) => {
          const c = base.camaras.find((x) => x.id === where.id);
          return c ? { ...c, casa: { guardiaVeCamaras: base.casa.guardiaVeCamaras } } : null;
        },
        findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => base.camaras.filter((c) => cumple(c, where)).map((c) => ({ ...c })),
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => base.camaras.filter((c) => cumple(c, where)).forEach((c) => Object.assign(c, data)),
      },
      casa: {
        findUnique: async () => ({ ...base.casa }),
        findFirst: async () => ({ id: 3 }),
        findMany: async ({ where }: { where: Record<string, unknown> }) => (cumple(base.casa, where) ? [{ ...base.casa, camaras: base.camaras.map((c) => ({ ...c })) }] : []),
        update: async ({ data }: { data: object }) => ({ ...Object.assign(base.casa, data) }),
      },
      casaMiembro: { findUnique: async ({ where }: { where: { casaId_usuarioId: { usuarioId: number } } }) => (where.casaId_usuarioId.usuarioId === 1 ? { rol: "DUENO" } : null) },
      dispositivo: { findFirst: async () => null },
      evento: {
        findFirst: async ({ where }: { where: { fechaHora: object } }) => base.eventos.filter((e) => cumple(e, { fechaHora: where.fechaHora })).at(-1) ?? null,
        findMany: async ({ where }: { where: { fechaHora: object } }) => base.eventos.filter((e) => cumple(e, { fechaHora: where.fechaHora })),
      },
      grabacionNube: {
        findMany: async ({ where, take }: { where?: Record<string, unknown>; take?: number }) => buscar(where).slice(0, take).map((f) => ({ ...f })),
        findFirst: async ({ where, orderBy }: { where?: Record<string, unknown>; orderBy?: { id?: string } }) => (orderBy?.id ? buscar(where).sort((a, b) => Number(b.id) - Number(a.id))[0] : buscar(where)[0]) ?? null,
        upsert: async ({ where, create, update }: { where: { clave: string }; create: object; update: object }) => {
          const f = (base.filas as Record<string, unknown>[]).find((x) => x.clave === where.clave);
          if (f) Object.assign(f, update);
          else base.filas.push({ id: ++id, ...create });
        },
        deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
          base.filas = (base.filas as Record<string, unknown>[]).filter((f) => !cumple(f, where));
        },
        groupBy: async ({ where }: { where?: Record<string, unknown> }) => {
          const m = new Map<number, number>();
          for (const f of buscar(where) as Fila[]) m.set(f.camaraId, (m.get(f.camaraId) ?? 0) + f.bytes);
          return [...m].map(([camaraId, bytes]) => ({ camaraId, _sum: { bytes } }));
        },
      },
    },
  };
});

import { config } from "../src/core/config";
import { firmar, guardarEnNube, probarNube } from "../src/core/nube";
import { firmarAcceso } from "../src/core/auth/tokens";
import { crearApp } from "../src/app";
import { copiarCamara, detenerCopias, iniciarCopias } from "../src/modules/camaras/copia";
import { periodosArmada } from "../src/modules/camaras/periodosAlarma";
import { limpiarNube } from "../src/modules/camaras/grabacionesNube";
import { cerrarVideoGrabaciones, iniciarVideoGrabaciones } from "../src/modules/camaras/grabaciones.ws";
import { empezarAMirar } from "../src/modules/camaras/uso";
import { ArchivoFalso, crearCamaraFalsa, cuadroCompleto, cuadroParcial, cuadroSonido } from "./camara-icsee-falsa";
import { crearNubeFalsa } from "./nube-falsa";

const INICIO = Buffer.from([0, 0, 0, 1]);
const imagen = Buffer.concat([INICIO, Buffer.from("274d00339da81e008bf8d840", "hex"), INICIO, Buffer.from("28ce3c80", "hex"), INICIO, Buffer.from([0x25, ...Array(60).fill(0x11)])]);
const parcial = Buffer.concat([INICIO, Buffer.from([0x21, ...Array(30).fill(0x22)])]);
const segundo = (m: string) => Buffer.concat([cuadroCompleto(imagen, m), ...Array.from({ length: 9 }, () => Buffer.concat([cuadroSonido(), cuadroParcial(parcial)]))]);

// Todo pasa "hoy": la copia arranca desde las últimas 24 h
const hoy = new Date().toISOString().slice(0, 10);
const T0 = Math.floor((Date.now() - 10 * 3_600_000) / 4000) * 4000;
const t = (seg: number) => new Date(T0 + seg * 1000).toISOString().slice(0, 19).replace("T", " ");
const arch = (desde: number, hasta: number): ArchivoFalso => ({ desde: t(desde), hasta: t(hasta) });
const resumen = () => filas().map((f) => [f.desde, f.hasta]);

describe("firma de los pedidos", () => {
  it("coincide con el ejemplo publicado por Amazon (GET Bucket Lifecycle)", () => {
    const f = firmar({
      metodo: "GET",
      host: "examplebucket.s3.amazonaws.com",
      ruta: "/",
      consulta: "lifecycle=",
      hashCuerpo: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      region: "us-east-1",
      claveId: "AKIAIOSFODNN7EXAMPLE",
      clave: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      ahora: new Date("2013-05-24T00:00:00Z"),
    });
    expect(f["x-amz-date"]).toBe("20130524T000000Z");
    expect(f.Authorization).toMatch(/Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/);
  });
});

describe("memoria externa", () => {
  let nube: Awaited<ReturnType<typeof crearNubeFalsa>>;
  let camara: Awaited<ReturnType<typeof crearCamaraFalsa>>;
  let archivos: ArchivoFalso[] = [];
  const cam = () => ({ ...base.camaras[0] }) as unknown as Camara;
  const copiar = (sigue?: () => boolean, bytes?: number) => copiarCamara(cam(), sigue, { trozoBytes: bytes });

  beforeAll(async () => {
    nube = await crearNubeFalsa({ claveId: "id", clave: "secreta", bucket: "mi-bucket" });
    Object.assign(config, { B2_ENDPOINT: nube.direccion, B2_BUCKET: "mi-bucket", B2_KEY_ID: "id", B2_APP_KEY: "secreta" });
    base.usuarios.set(1, { rol: "CLIENTE" }).set(2, { rol: "CLIENTE" }).set(4, { rol: "ADMIN" }).set(5, { rol: "GUARDIA" });
  });
  let numero = 100;
  beforeEach(async () => {
    archivos = [arch(0, 10), arch(10, 15), arch(3600, 3605)];
    camara = await crearCamaraFalsa({ archivos, segundo });
    base.camaras = [{ id: ++numero, casaId: 3, nombre: "Frente", marca: "ICSEE_DVRIP", activa: true, orden: 0, tienePtz: true, ipLocal: "127.0.0.1", puertoRtsp: camara.puerto, puertoRtspExterno: null, puertoOnvif: null, puertoOnvifExterno: null, usuario: "u", passwordEnc: null, rutaRtsp: null, calidad: "BAJA", copiaHasta: null, copiaEn: null, copiaError: null }];
    Object.assign(base.casa, { memoriaExterna: true, memoriaExternaSiempre: true, alarmaArmada: false, memoriaExternaBaja: null });
    base.eventos = [];
    base.filas = [];
    nube.archivos.clear();
    nube.estado.pedidos = [];
  });
  afterEach(() => {
    detenerCopias();
    camara.cerrar();
  });
  afterAll(() => nube.cerrar());

  it("prueba el bucket y explica qué está mal", async () => {
    expect(await probarNube()).toMatchObject({ ok: true });
    expect(nube.archivos.size).toBe(0);
    config.B2_APP_KEY = "otra";
    expect((await probarNube()).mensaje).toMatch(/403.*revisá la clave/);
    config.B2_APP_KEY = "secreta";
    config.B2_BUCKET = "no-existe";
    expect((await probarNube()).mensaje).toMatch(/404.*nombre del bucket/);
    config.B2_BUCKET = "mi-bucket";
  });

  it("reintenta cuando la nube está ocupada", async () => {
    nube.estado.fallarProximos = 1;
    expect(await guardarEnNube("a b/ñ.txt", Buffer.from("x"))).toMatch(/^v/);
    expect(nube.archivos.has(encodeURIComponent("a b") + "/" + encodeURIComponent("ñ.txt"))).toBe(true);
  });

  it("copia lo terminado, deja para después lo que se está grabando y no repite", async () => {
    // El último puede estar grabándose: recién se copia si en la vuelta siguiente sigue igual
    expect(await copiar()).toBe(2);
    expect(resumen()).toEqual([[t(0), t(10)], [t(10), t(15)]]);
    expect(base.camaras[0].copiaHasta).toBe(t(15));
    expect(await copiar()).toBe(1);
    expect(base.camaras[0].copiaHasta).toBe(t(3605));
    expect(await copiar()).toBe(0);
    archivos.push(arch(4000, 4005), arch(4100, 4105));
    expect(await copiar()).toBe(1);
    expect(filas()).toHaveLength(4);
    // Se guarda sin sonido
    const [a] = nube.archivos.values();
    expect(a.datos.includes(Buffer.from([0, 0, 1, 0xfa]))).toBe(false);
    expect(filas()[0].bytes).toBe(a.datos.length);
  });

  it("parte los archivos largos y, si se corta la cámara, sigue desde donde quedó", async () => {
    archivos.splice(0, 3, arch(0, 60), arch(100, 101));
    camara.cerrar();
    camara = await crearCamaraFalsa({ archivos, segundo, ritmoMs: 15 });
    base.camaras[0].puertoRtsp = camara.puerto;
    const intento = copiar(undefined, 2000);
    const corte = expect(intento).rejects.toThrow("Se cortó la conexión con la cámara");
    await vi.waitFor(() => expect(filas().length).toBeGreaterThan(2));
    camara.cortar();
    await corte;
    const antes = filas().length;
    expect(base.camaras[0].copiaHasta).toBe(filas().at(-1)!.hasta);
    expect(antes).toBeLessThan(15);
    await copiar(undefined, 2000);
    // Todo cubierto, sin huecos ni partes repetidas
    const r = resumen().filter(([d]) => d < t(60));
    expect(r[0][0]).toBe(t(0));
    expect(r.at(-1)![1]).toBe(t(60));
    r.slice(1).forEach(([d], i) => expect(d).toBe(r[i][1]));
  });

  it("no pierde segundos al retomar aunque haya una imagen completa cada 4 segundos", async () => {
    // Como la Testigo real: entre imágenes completas solo hay parciales
    const cada4 = (m: string) => (Number(m.slice(17)) % 4 ? Buffer.concat(Array.from({ length: 10 }, () => cuadroParcial(parcial))) : segundo(m));
    archivos.splice(0, 3, arch(0, 41), arch(41, 42), arch(44, 80), arch(100, 101));
    camara.cerrar();
    camara = await crearCamaraFalsa({ archivos, segundo: cada4, ritmoMs: 15 });
    base.camaras[0].puertoRtsp = camara.puerto;
    await copiar(undefined, 1500).catch(() => {}); // solo mira cuál es el último
    base.filas = [];
    base.camaras[0].copiaHasta = null;
    let vueltas = 0;
    while (base.camaras[0].copiaHasta !== t(101) && vueltas++ < 12) {
      const inicio = Date.now();
      await copiar(() => Date.now() - inicio < 700, 1500).catch((e: Error) => expect(e.message).toMatch(/no entrega/));
    }
    const r = resumen().filter(([d]) => d < t(41));
    expect(r[0][0]).toBe(t(0));
    expect(r.at(-1)![1]).toBe(t(41));
    r.slice(1).forEach(([d], i) => expect(d).toBe(r[i][1]));
    expect(vueltas).toBeGreaterThan(1);
  });

  it("si la nube falla no se pierde nada: queda para la próxima", async () => {
    config.B2_APP_KEY = "vencida";
    await expect(copiar()).rejects.toThrow("403");
    expect(filas()).toHaveLength(0);
    expect(base.camaras[0].copiaHasta).toBeNull();
    config.B2_APP_KEY = "secreta";
    // El último archivo ya se había visto igual: esta vez van los tres
    expect(await copiar()).toBe(3);
  });

  it("frena cuando se lo piden (alguien está mirando)", async () => {
    archivos.splice(0, 3, arch(0, 600), arch(700, 701));
    camara.cerrar();
    camara = await crearCamaraFalsa({ archivos, segundo, ritmoMs: 20 });
    base.camaras[0].puertoRtsp = camara.puerto;
    const inicio = Date.now();
    await copiar(() => Date.now() - inicio < 300);
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("saltea un archivo roto después de tres intentos", async () => {
    // Un archivo que la cámara lista pero entrega vacío
    camara.cerrar();
    camara = await crearCamaraFalsa({ archivos, segundo: (m) => (m >= t(10) && m < t(15) ? Buffer.alloc(0) : segundo(m)) });
    base.camaras[0].puertoRtsp = camara.puerto;
    for (let i = 0; i < 3; i++) await expect(copiar()).rejects.toThrow("no entrega");
    expect(base.camaras[0].copiaHasta).toBe(t(15));
    await copiar();
    expect(resumen()).toEqual([[t(0), t(10)], [t(3600), t(3605)]]);
  });

  it("copia sola las casas contratadas y espera si alguien mira", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout"], shouldAdvanceTime: true });
    try {
      const dejar = empezarAMirar(numero);
      iniciarCopias();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(filas()).toHaveLength(0);
      dejar();
      await vi.advanceTimersByTimeAsync(90_000);
      await vi.waitFor(() => expect(base.camaras[0].copiaEn).not.toBeNull());
      expect(filas()).toHaveLength(2);
      expect(base.camaras[0].copiaError).toBeNull();
    } finally {
      detenerCopias();
      vi.useRealTimers();
    }
  });

  describe("solo con la alarma armada", () => {
    // La cámara va con la hora de Uruguay (3 h atrás del servidor)
    const URUGUAY = -3 * 3_600_000;
    const AHORA = () => Date.now();
    const min = (n: number) => n * 60_000;
    const evento = (tipo: "ARMADA" | "DESARMADA", haceMin: number) => base.eventos.push({ tipo: `ALARMA_${tipo}`, fechaHora: new Date(AHORA() - min(haceMin)) });
    /** Grabación de 5 s que empezó hace tantos minutos, con la hora de la cámara */
    const grabado = (haceMin: number): ArchivoFalso => {
      const d = Math.floor((AHORA() - min(haceMin) + URUGUAY) / 1000) * 1000;
      const texto = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
      return { desde: texto(d), hasta: texto(d + 5000) };
    };
    const preparar = async (lista: ArchivoFalso[]) => {
      camara.cerrar();
      camara = await crearCamaraFalsa({ archivos: lista, segundo, adelantoMs: URUGUAY });
      base.camaras[0].puertoRtsp = camara.puerto;
      base.camaras[0].copiaHasta = lista[0].desde;
    };
    const copiarConAlarma = async () => {
      await copiarCamara(cam(), undefined, { siempre: false }); // la primera vuelta solo mira cuál es el último
      return copiarCamara(cam(), undefined, { siempre: false });
    };
    const guardados = () => filas().map((f) => f.desde);

    it("guarda lo de mientras estuvo armada, con 1 minuto antes y 5 después", async () => {
      const l = [300, 243, 240.5, 200, 178, 170, 100, 20].map(grabado);
      await preparar(l);
      evento("ARMADA", 240);
      evento("ARMADA", 220); // cambió qué sensores quedan afuera: sigue armada
      evento("DESARMADA", 180);
      await copiarConAlarma();
      expect(guardados()).toEqual([l[2], l[3], l[4]].map((a) => a.desde));
      // Lo descartado ya está visto: no se vuelve a pedir
      expect(base.camaras[0].copiaHasta).toBe(l.at(-1)!.hasta);
    });

    it("lo recién grabado sin alarma espera: si la arman enseguida, se guarda", async () => {
      const l = [60, 30, 0.8, 0.6].map(grabado);
      await preparar(l);
      evento("DESARMADA", 500);
      await copiarConAlarma();
      expect(guardados()).toEqual([]);
      expect(base.camaras[0].copiaHasta).toBe(l[1].hasta);
      evento("ARMADA", 0.2);
      await copiarConAlarma();
      expect(guardados()).toEqual([l[2], l[3]].map((a) => a.desde));
    });

    it("sabe cómo estaba antes del primer evento", async () => {
      const [a, b] = [AHORA() - min(100), AHORA()];
      base.casa.alarmaArmada = true;
      expect(await periodosArmada(3, a, b)).toEqual([{ desde: a, hasta: b }]);
      evento("DESARMADA", 50);
      base.casa.alarmaArmada = false;
      expect(await periodosArmada(3, a, b)).toEqual([{ desde: a, hasta: base.eventos[0].fechaHora.getTime() }]);
      base.eventos = [];
      evento("DESARMADA", 200);
      expect(await periodosArmada(3, a, b)).toEqual([]);
      evento("ARMADA", 150);
      expect(await periodosArmada(3, a, b)).toEqual([{ desde: a, hasta: b }]);
    });

    it("si se corta a mitad de camino no da por visto lo que faltaba", async () => {
      const l = [100, 90, 80, 20].map(grabado);
      await preparar(l);
      evento("ARMADA", 110);
      evento("DESARMADA", 70);
      await copiarCamara(cam(), undefined, { siempre: false }).catch(() => {});
      base.filas = [];
      base.camaras[0].copiaHasta = l[0].desde;
      nube.estado.fallarProximos = 99;
      await expect(copiarCamara(cam(), undefined, { siempre: false })).rejects.toThrow("503");
      nube.estado.fallarProximos = 0;
      expect(base.camaras[0].copiaHasta).toBe(l[0].desde);
    });
  });

  it("borra lo vencido, lo de cámaras borradas, lo que pasa el tope y las bajas a los 7 días", async () => {
    const poner = async (camaraId: number, desde: string, bytes = 100) => {
      const clave = `c${camaraId}/${desde}`.replace(/[ :]/g, "-");
      const version = await guardarEnNube(clave, Buffer.alloc(bytes));
      base.filas.push({ id: 1000 + base.filas.length, casaId: 3, camaraId, clave, version, desde, hasta: desde, bytes });
    };
    const dia = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
    await poner(numero, dia(31));
    await poner(numero, dia(5));
    await poner(numero, dia(4));
    await poner(numero, dia(3));
    await poner(9999, dia(1));
    expect(await limpiarNube(Date.now(), 200)).toEqual({ vencidas: 1, sinCamara: 1, bajas: 0, tope: 1 });
    expect(filas().map((f) => f.desde)).toEqual([dia(4), dia(3)].map((x) => expect.stringContaining(x.slice(0, 13))));
    expect(nube.archivos.size).toBe(2);
    Object.assign(base.casa, { memoriaExterna: false, memoriaExternaBaja: new Date(Date.now() - 6 * 86_400_000) });
    expect((await limpiarNube()).bajas).toBe(0);
    base.casa.memoriaExternaBaja = new Date(Date.now() - 8 * 86_400_000);
    expect((await limpiarNube()).bajas).toBe(2);
    expect(nube.archivos.size).toBe(0);
  });

  describe("API", () => {
    const app = crearApp();
    const servidor = http.createServer(app);
    let ws = "";
    const con = (id: number) => ({ Authorization: `Bearer ${firmarAcceso({ id, rol: base.usuarios.get(id)!.rol as Rol, ver: 0 })}` });
    const dia0 = t(0).slice(0, 10);
    beforeAll(async () => {
      iniciarVideoGrabaciones(servidor);
      await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
      ws = `ws://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
    });
    afterAll(() => {
      cerrarVideoGrabaciones();
      servidor.close();
    });
    const ver = (url: string) =>
      new Promise<{ tipo: string; r?: string; mensaje?: string }[]>((resolve, reject) => {
        const avisos: { tipo: string }[] = [];
        const c = new WebSocket(`${ws}${url}`);
        c.on("message", (d, binario) => !binario && avisos.push(JSON.parse(String(d))));
        c.on("close", () => resolve(avisos));
        c.on("error", reject);
      });

    it("se ve igual que la tarjeta aunque la cámara esté apagada", async () => {
      await copiar();
      await copiar();
      camara.cerrar();
      const r = await request(app).get(`/api/camaras/${numero}/grabaciones?fecha=${dia0}&origen=EXTERNA`).set(con(1));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ origen: "EXTERNA", memoria: null, nube: { desde: t(0), copiadoHasta: t(3605), dias: 30 } });
      expect(r.body.tramos[0]).toEqual({ desde: t(0), hasta: t(15) });
      const dias = await request(app).get(`/api/camaras/${numero}/grabaciones/dias?mes=${dia0.slice(0, 7)}&origen=EXTERNA`).set(con(1));
      expect(dias.body.dias).toContain(dia0);
      expect(dias.body.dias).toEqual([...new Set(filas().map((f) => f.desde.slice(0, 10)))].filter((d) => d.startsWith(dia0.slice(0, 7))));
      const s = await request(app).post(`/api/camaras/${numero}/grabaciones/sesion`).set(con(1)).send({ desde: t(7), hasta: `${dia0} 23:59:59`, origen: "EXTERNA" });
      const avisos = await ver(s.body.url);
      const horas = avisos.filter((a) => a.tipo === "hora").map((a) => a.r);
      expect(horas.slice(0, 8)).toEqual([7, 8, 9, 10, 11, 12, 13, 14].map(t));
      expect(avisos.at(-1)).toEqual({ tipo: "fin" });
    });

    it("prepara un pedazo para descargar, de la nube o de la tarjeta", async () => {
      await copiar();
      await copiar();
      const pedirla = (id: number, cuerpo: object) => request(app).post(`/api/camaras/${numero}/grabaciones/descarga`).set(con(id)).send(cuerpo);
      const esperar = async (id: string) => {
        let e = { estado: "", url: "", bytes: 0, mensaje: "" };
        await vi.waitFor(async () => {
          e = (await request(app).get(`/api/camaras/descargas/${id}`).set(con(1))).body;
          expect(e.estado).not.toBe("preparando");
        }, 8000);
        return e;
      };
      const archivos: Buffer[] = [];
      for (const origen of ["EXTERNA", "INTERNA"]) {
        const r = await pedirla(1, { desde: t(4), hasta: t(12), origen });
        expect(r.status).toBe(202);
        expect((await request(app).get(`/api/camaras/descargas/${r.body.id}`).set(con(4))).status).toBe(404); // es de otra persona
        const e = await esperar(r.body.id);
        expect(e).toMatchObject({ estado: "listo" });
        // Sin sesión, con el pase
        const f = await request(app).get(e.url).buffer(true).parse((x, cb) => {
          const p: Buffer[] = [];
          x.on("data", (d: Buffer) => p.push(d));
          x.on("end", () => cb(null, Buffer.concat(p)));
        });
        expect(f.status).toBe(200);
        expect(f.headers["content-type"]).toBe("video/mp4");
        expect(f.headers["content-disposition"]).toContain("GuardiEl_Frente_");
        expect(f.body.length).toBe(e.bytes);
        expect((await request(app).get(e.url).set("Range", "bytes=0-99")).status).toBe(206);
        archivos.push(f.body as Buffer);
      }
      // 13 segundos (arranca hasta 4 s antes) de 10 cuadros, y las dos memorias dan lo mismo
      const v = archivos[0];
      const stsz = v.indexOf("stsz");
      expect(v.subarray(4, 8).toString()).toBe("ftyp");
      expect(v.readUInt32BE(stsz + 12)).toBe(130);
      const inicio = v.readUInt32BE(v.indexOf("stco") + 12);
      expect(v.subarray(inicio - 4, inicio).toString()).toBe("mdat");
      expect(v.readUInt32BE(inicio - 8)).toBe(v.length - inicio + 8);
      expect(archivos[1].equals(v)).toBe(true);
    });

    it("limita las descargas y avisa si no hay video", async () => {
      const pedirla = (id: number, desde: string, hasta: string) => request(app).post(`/api/camaras/${numero}/grabaciones/descarga`).set(con(id)).send({ desde, hasta, origen: "EXTERNA" });
      expect((await pedirla(1, `${hoy} 10:00:00`, `${hoy} 10:10:01`)).body.error).toBe("descarga_larga");
      expect((await pedirla(2, `${hoy} 10:00:00`, `${hoy} 10:01:00`)).status).toBe(404);
      base.casa.guardiaVeCamaras = true;
      expect((await pedirla(5, `${hoy} 10:00:00`, `${hoy} 10:01:00`)).status).toBeGreaterThanOrEqual(403);
      base.casa.guardiaVeCamaras = false;
      const r = await pedirla(1, `${hoy} 10:00:00`, `${hoy} 10:01:00`);
      await vi.waitFor(async () => expect((await request(app).get(`/api/camaras/descargas/${r.body.id}`).set(con(1))).body).toMatchObject({ estado: "error", mensaje: "No hay video grabado en ese rato", url: null }));
      expect((await request(app).get("/api/camaras/descarga/cualquiera")).status).toBe(404);
    });

    it("vacía una memoria sin tocar la otra, solo el admin", async () => {
      await copiar();
      await copiar();
      const vaciar = (id: number, origen: string) => request(app).post(`/api/camaras/admin/${numero}/vaciar`).set(con(id)).send({ origen });
      expect((await vaciar(1, "EXTERNA")).status).toBe(403);
      expect(filas()).toHaveLength(3);
      expect((await vaciar(4, "INTERNA")).status).toBe(200);
      expect(camara.estado.vaciados).toBe(1);
      expect(filas()).toHaveLength(3);
      expect((await vaciar(4, "EXTERNA")).status).toBe(202);
      await vi.waitFor(() => expect(filas()).toHaveLength(0));
      expect(nube.archivos.size).toBe(0);
      expect(camara.estado.vaciados).toBe(1);
      // Lo que ya se había copiado no se vuelve a subir
      expect(base.camaras[0].copiaHasta).toBe(t(3605));
    });

    it("solo con el plan que la incluye y con los permisos de siempre", async () => {
      const pedir = (id: number) => request(app).get(`/api/camaras/${numero}/grabaciones?fecha=${hoy}&origen=EXTERNA`).set(con(id));
      expect((await pedir(2)).status).toBe(404);
      expect((await request(app).get("/api/camaras/casa/3").set(con(1))).body[0].memoriaExterna).toBe(true);
      base.casa.memoriaExterna = false;
      expect((await pedir(1)).body).toMatchObject({ error: "sin_memoria_externa" });
      expect((await request(app).post(`/api/camaras/${numero}/grabaciones/sesion`).set(con(1)).send({ desde: `${hoy} 00:00:00`, hasta: `${hoy} 01:00:00`, origen: "EXTERNA" })).status).toBe(403);
      expect((await request(app).get("/api/camaras/casa/3").set(con(1))).body[0].memoriaExterna).toBe(false);
    });

    it("la prende y apaga solo el admin", async () => {
      const ajustar = (id: number, memoriaExterna: boolean) => request(app).put("/api/camaras/admin/casa/3/ajustes").set(con(id)).send({ memoriaExterna });
      expect((await ajustar(1, false)).status).toBe(403);
      expect((await ajustar(4, false)).body.memoriaExterna).toBe(false);
      expect(base.casa.memoriaExternaBaja).toBeInstanceOf(Date);
      base.camaras[0].copiaHasta = "2026-01-01 00:00:00";
      expect((await ajustar(4, true)).body.memoriaExterna).toBe(true);
      expect(base.casa.memoriaExternaBaja).toBeNull();
      expect(base.camaras[0].copiaHasta).toBeNull();
      expect((await request(app).put("/api/camaras/admin/casa/3/ajustes").set(con(4)).send({ memoriaExternaSiempre: false })).body.memoriaExternaSiempre).toBe(false);
      expect((await request(app).get(`/api/camaras/${numero}/grabaciones?fecha=${hoy}&origen=EXTERNA`).set(con(1))).body.nube.soloConAlarma).toBe(true);
      expect((await request(app).post("/api/camaras/admin/nube/probar").set(con(4))).body.ok).toBe(true);
      expect((await request(app).post("/api/camaras/admin/nube/probar").set(con(1))).status).toBe(403);
    });
  });
});
