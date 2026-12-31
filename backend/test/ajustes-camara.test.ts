import net from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { Rol } from "@prisma/client";

/** Posiciones, detección de movimiento y luz, con una cámara ICSee y una base de mentira (no toca ninguna base real). */
const base = vi.hoisted(() => ({ camara: {} as Record<string, unknown>, usuarios: new Map<number, { rol: string }>() }));
vi.mock("../src/core/prisma", () => ({
  prisma: {
    usuario: { findUnique: async ({ where }: { where: { id: number } }) => (base.usuarios.has(where.id) ? { activo: true, tokenVersion: 0, ...base.usuarios.get(where.id) } : null) },
    camara: { findUnique: async ({ where }: { where: { id: number } }) => (where.id === base.camara.id ? { ...base.camara, casa: { guardiaVeCamaras: true } } : null) },
    casa: { findUnique: async () => ({ id: 3, direccionPublica: "127.0.0.1", guardiaVeCamaras: true }), findFirst: async () => ({ id: 3 }) },
    casaMiembro: { findUnique: async ({ where }: { where: { casaId_usuarioId: { usuarioId: number } } }) => (where.casaId_usuarioId.usuarioId === 1 ? { rol: "FAMILIAR" } : null) },
    dispositivo: { findFirst: async () => null },
  },
}));

import { crearApp } from "../src/app";
import { firmarAcceso } from "../src/core/auth/tokens";
import { armarPaquete, leerPaquetes } from "../src/modules/camaras/dvrip";
import { olvidarCamara } from "../src/modules/camaras/camaras.service";
import { interpretarSenal } from "../src/modules/camaras/wifi";
import { pedidoSinSonido } from "../src/modules/camaras/video.ws";

const app = crearApp();
const auth = (id: number, rol: Rol) => {
  base.usuarios.set(id, { rol });
  return { Authorization: `Bearer ${firmarAcceso({ id, rol, ver: 0 })}` };
};

const cam = { config: {} as Record<string, unknown>, ptz: [] as string[], ignora: false, wifi: null as object | null, pedidosWifi: 0 };
let servidor: net.Server;
const abiertas = new Set<net.Socket>();

beforeAll(async () => {
  servidor = net.createServer((s) => {
    abiertas.add(s);
    let resto: Buffer = Buffer.alloc(0);
    s.on("error", () => {});
    s.on("data", (d) => {
      const r = leerPaquetes(Buffer.concat([resto, d]));
      resto = r.resto;
      for (const { codigo, datos } of r.paquetes) {
        const responder = (x: object) => s.write(armarPaquete(7, 0, codigo + 1, { SessionID: "0x00000007", Ret: 100, ...x }));
        const nombre = String(datos?.Name);
        if (codigo === 1042) responder(nombre in cam.config ? { Name: nombre, [nombre]: cam.config[nombre] } : { Ret: 102 });
        else if (codigo === 1040) {
          if (!cam.ignora) cam.config[nombre] = datos![nombre];
          responder({ Name: nombre });
        } else if (codigo === 1400) {
          const p = datos!.OPPTZControl as { Command: string; Parameter: { Preset: number } };
          cam.ptz.push(`${p.Command}:${p.Parameter.Preset}`);
          const lista = (cam.config["Uart.PTZPreset"] as ({ Id: number }[] | null)[] | undefined)?.[0] ?? [];
          if (p.Command === "SetPreset" && !cam.ignora && !lista.some((x) => x.Id === p.Parameter.Preset)) {
            cam.config["Uart.PTZPreset"] = [[...lista, { Id: p.Parameter.Preset, PresetName: "" }]];
          }
          responder({}); // la cámara real contesta "bien" siempre, exista o no la posición
        } else if (codigo === 1020 && nombre === "WifiRouteInfo") {
          cam.pedidosWifi++;
          responder(cam.wifi ? { Name: nombre, [nombre]: cam.wifi } : { Ret: 102 });
        } else responder({ AliveInterval: 30 });
      }
    });
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
});

beforeEach(async () => {
  await olvidarCamara(5);
  Object.assign(cam, {
    ptz: [],
    ignora: false,
    wifi: { SignalLevel: 78, Eth0Status: 0, WlanStatus: 1, WlanMac: "00:11:22:33:44:55" },
    pedidosWifi: 0,
    config: {
      "Uart.PTZPreset": [null],
      "Detect.MotionDetect": [{ Enable: true, Level: 3, EventHandler: { RecordEnable: true } }],
      "Camera.WhiteLight": { Brightness: 50, WorkMode: "Intelligent" },
    },
  });
  base.camara = {
    id: 5, casaId: 3, nombre: "Patio", marca: "ICSEE_DVRIP", ipLocal: "192.168.1.8", puertoRtsp: (servidor.address() as net.AddressInfo).port, puertoOnvif: null,
    puertoRtspExterno: null, puertoOnvifExterno: null, usuario: "u", passwordEnc: null, rutaRtsp: null, calidad: "BAJA", tienePtz: true, orden: 0, activa: true,
  };
});

afterAll(async () => {
  await olvidarCamara(5);
  abiertas.forEach((s) => s.destroy());
  servidor.close();
});

const ptz = (accion: string, posicion: number) => request(app).post("/api/camaras/5/ptz").set(auth(1, "CLIENTE")).send({ accion, posicion });
const posiciones = async () => (await request(app).get("/api/camaras/5/posiciones").set(auth(1, "CLIENTE"))).body.posiciones;

describe("posiciones en cámaras ICSee", () => {
  it("informa las guardadas, va de una a otra y se pueden pisar", async () => {
    expect(await posiciones()).toEqual([]);
    expect((await ptz("guardar", 1)).status).toBe(204);
    expect((await ptz("guardar", 2)).status).toBe(204);
    expect(await posiciones()).toEqual([1, 2]);
    expect((await ptz("ir", 1)).status).toBe(204);
    expect((await ptz("ir", 2)).status).toBe(204);
    expect((await ptz("guardar", 2)).status).toBe(204);
    expect(await posiciones()).toEqual([1, 2]);
    expect(cam.ptz).toEqual(["SetPreset:1", "SetPreset:2", "GotoPreset:1", "GotoPreset:2", "SetPreset:2"]);
  });

  it("avisa si está vacía o si la cámara no la guardó", async () => {
    const vacia = await ptz("ir", 3);
    expect([vacia.status, vacia.body.error]).toEqual([404, "sin_posicion"]);
    expect(cam.ptz).toEqual([]);
    cam.ignora = true;
    const r = await ptz("guardar", 3);
    expect([r.status, r.body.error]).toEqual([502, "posicion_no_guardada"]);
  });

  it("si la cámara no informa la lista, igual deja usarlas", async () => {
    delete cam.config["Uart.PTZPreset"];
    cam.ignora = true;
    expect(await posiciones()).toBeNull();
    expect((await ptz("guardar", 1)).status).toBe(204);
    expect((await ptz("ir", 1)).status).toBe(204);
  });
});

describe("detección de movimiento y luz", () => {
  const leer = () => request(app).get("/api/camaras/5/ajustes").set(auth(1, "CLIENTE"));
  const cambiar = (c: object, quien = auth(1, "CLIENTE")) => request(app).put("/api/camaras/5/ajustes").set(quien).send(c);

  it("cambia solo lo pedido y conserva el resto de la configuración", async () => {
    expect((await leer()).body).toEqual({ movimiento: true, luz: "AUTOMATICA" });
    expect((await cambiar({ movimiento: false })).body).toEqual({ movimiento: false, luz: "AUTOMATICA" });
    expect((await cambiar({ luz: "APAGADA" })).body).toEqual({ movimiento: false, luz: "APAGADA" });
    expect((await cambiar({ luz: "PRENDIDA" })).body).toEqual({ movimiento: false, luz: "PRENDIDA" });
    expect(cam.config["Detect.MotionDetect"]).toEqual([{ Enable: false, Level: 3, EventHandler: { RecordEnable: true } }]);
    expect(cam.config["Camera.WhiteLight"]).toEqual({ Brightness: 50, WorkMode: "KeepOpen" });
  });

  it("avisa si la cámara no aplicó el cambio, y qué no tiene", async () => {
    cam.ignora = true;
    expect((await cambiar({ luz: "APAGADA" })).status).toBe(502);
    delete cam.config["Camera.WhiteLight"];
    expect((await leer()).body).toEqual({ movimiento: true, luz: null });
    expect((await cambiar({ luz: "APAGADA" })).status).toBe(502);
    base.camara.marca = "TAPO";
    expect((await leer()).body).toEqual({ movimiento: null, luz: null });
    expect((await cambiar({ movimiento: false })).status).toBe(400);
  });

  it("la guardia no cambia nada, un ajeno no la ve y se valida lo que llega", async () => {
    expect((await cambiar({ movimiento: false }, auth(9, "CLIENTE"))).status).toBe(404);
    expect((await cambiar({ movimiento: false }, auth(8, "GUARDIA"))).status).toBeGreaterThanOrEqual(403);
    expect((await cambiar({})).status).toBe(400);
    expect((await cambiar({ luz: "ROJA" })).status).toBe(400);
    expect((cam.config["Detect.MotionDetect"] as { Enable: boolean }[])[0].Enable).toBe(true);
  });
});

describe("señal WiFi", () => {
  const senal = (quien = auth(1, "CLIENTE")) => request(app).get("/api/camaras/5/senal").set(quien);

  it("da la que mide la cámara y no le repite la pregunta si la miran varios", async () => {
    const r = await Promise.all([senal(), senal(), senal()]);
    r.forEach((x) => expect(x.body).toEqual({ conexion: "WIFI", senal: 78 }));
    expect((await senal()).body.senal).toBe(78);
    expect(cam.pedidosWifi).toBe(1);
  });

  it("si no lo informa o es de otra marca, no inventa nada", async () => {
    cam.wifi = null;
    expect((await senal()).body).toEqual({ conexion: null, senal: null });
    await olvidarCamara(5);
    base.camara.marca = "TAPO";
    expect((await senal()).body).toEqual({ conexion: null, senal: null });
    expect(cam.pedidosWifi).toBe(1);
  });

  it("avisa si la cámara no responde", async () => {
    base.camara.puertoRtsp = 1; // cerrado
    const r = await senal();
    expect([r.status, r.body]).toEqual([200, { conexion: "SIN_CONEXION", senal: null }]);
  });

  it("un ajeno no la ve", async () => {
    expect((await senal(auth(9, "CLIENTE"))).status).toBe(404);
    expect(cam.pedidosWifi).toBe(0);
  });

  it("distingue cable de WiFi y descarta valores sin sentido", () => {
    expect(interpretarSenal({ SignalLevel: 60, Eth0Status: 1, WlanStatus: 1 })).toEqual({ conexion: "CABLE", senal: null });
    expect(interpretarSenal({ SignalLevel: 84 })).toEqual({ conexion: "WIFI", senal: 84 });
    for (const x of [{ SignalLevel: 0, WlanStatus: 1 }, { SignalLevel: 200, WlanStatus: 1 }, { SignalLevel: 50, WlanStatus: 0 }, {}, null, "x"]) {
      expect(interpretarSenal(x).conexion).toBeNull();
    }
  });
});

it("a la guardia se le saca el sonido del pedido de video", () => {
  expect(pedidoSinSonido('{"type":"mse","value":"avc1.640029,hvc1.1.6.L153.B0,mp4a.40.2,flac,opus"}')).toBe('{"type":"mse","value":"avc1.640029,hvc1.1.6.L153.B0"}');
  expect(pedidoSinSonido('{"type":"webrtc/offer","value":"x"}')).toBeNull();
  expect(pedidoSinSonido('{"type":"mse","value":"flac"}')).toBeNull();
  expect(pedidoSinSonido("basura")).toBeNull();
});
