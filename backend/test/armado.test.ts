import net, { AddressInfo } from "net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mqtt, { MqttClient } from "mqtt";
import request from "supertest";
import { prisma } from "../src/core/prisma";
import { cerrarBroker, crearBroker } from "../src/core/mqtt/broker";
import { enviarPush } from "../src/core/notificaciones/push";
import { _reiniciarEstadoInterno } from "../src/modules/alarma/alarma.service";
import { cambiarAlarma, detenerArmados, mandarModo, reintentarArmado, TIEMPOS } from "../src/modules/alarma/armado.service";
import { _olvidarFotos, detenerManejadoresMqtt, iniciarManejadoresMqtt } from "../src/modules/dispositivos/dispositivo.mqtt";
import { app, auth, escenario, limpiarBase, vincularPlaca } from "./ayudas";

vi.mock("../src/core/notificaciones/push", () => ({ enviarPush: vi.fn(async () => 1), esTokenPushValido: () => true }));
vi.mock("../src/core/notificaciones/sms", () => ({ enviarSms: vi.fn(async () => ({ ok: true })), smsHabilitado: () => true }));

const P1 = "A1B2C3D4E5F6";
const P2 = "0A0B0C0D0E0F";
const SIESTA_MS = 1200; // la placa simulada duerme esto en vez de 60 s

/** Placa con el protocolo del firmware 2.3: duerme solo con permiso, se despierta sola o si se abre la puerta. */
class Placa {
  c: MqttClient | null = null;
  abierta = false;
  seq = 0;
  armada = false;
  apagada = false;
  siestas = 0;
  comandos: string[] = [];
  private timer: NodeJS.Timeout | undefined;
  private cola: { tipo: string; en: number }[] = [];
  constructor(
    public id: string,
    private cred: { user: string; pass: string },
    private url: string,
  ) {}
  async despertar() {
    clearTimeout(this.timer);
    if (this.apagada || this.c) return;
    const c = mqtt.connect(this.url, { clientId: this.id, username: this.cred.user, password: this.cred.pass, clean: false, reconnectPeriod: 0,
      will: { topic: `dev/${this.id}/state`, payload: Buffer.from('{"online":false}'), qos: 1, retain: true } });
    this.c = c;
    c.on("error", () => undefined);
    c.on("message", (_t, p) => void this.comando(c, JSON.parse(p.toString())));
    await new Promise((r) => c.once("connect", r));
    await c.subscribeAsync(`dev/${this.id}/cmd`, { qos: 1 });
    await c.publishAsync(`dev/${this.id}/state`, JSON.stringify({ online: true, puerta: this.abierta ? "abierta" : "cerrada", fw: "2.3.0", bat: 80, mv: 3950 }), { qos: 1 });
    for (const e of this.cola.splice(0)) await this.evento(c, e);
  }
  private async evento(c: MqttClient, e: { tipo: string; en: number }) {
    await c.publishAsync(`dev/${this.id}/event`, JSON.stringify({ seq: ++this.seq, tipo: e.tipo, ts: Math.floor(e.en / 1000), hace: Math.floor((Date.now() - e.en) / 1000) }), { qos: 1 });
  }
  private async comando(c: MqttClient, m: { id: string; cmd: string; activo?: boolean; dormir?: number }) {
    this.comandos.push(m.cmd);
    await c.publishAsync(`dev/${this.id}/ack`, JSON.stringify({ id: m.id, ok: true, error: null }), { qos: 1 }).catch(() => undefined);
    if (m.cmd !== "ahorro") return;
    this.armada = m.activo === false;
    if (!m.dormir) return;
    setTimeout(() => void this.dormir(c), 50);
  }
  private async dormir(c: MqttClient) {
    if (this.armada || this.c !== c || this.apagada) return;
    await c.publishAsync(`dev/${this.id}/state`, JSON.stringify({ online: true, duerme: 60 }), { qos: 1 }).catch(() => undefined);
    if (this.armada) return;
    this.siestas++;
    this.c = null;
    await c.endAsync();
    this.timer = setTimeout(() => void this.despertar(), SIESTA_MS);
  }
  async puerta(abierta: boolean, en = Date.now()) {
    this.abierta = abierta;
    const e = { tipo: abierta ? "PUERTA_ABIERTA" : "PUERTA_CERRADA", en };
    if (this.c?.connected) return this.evento(this.c, e);
    this.cola.push(e);
    await this.despertar();
  }
  apagar() {
    this.apagada = true;
    clearTimeout(this.timer);
    this.c?.stream.destroy();
    this.c?.end(true);
    this.c = null;
  }
}

let server: net.Server;
let url: string;
let e: Awaited<ReturnType<typeof escenario>>;
let p1: Placa, p2: Placa;
const original = { ...TIEMPOS };

const esperar = async (cond: () => unknown, ms = 8000) => {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
};
const casa = async () => (await request(app).get(`/api/casas/${e.casa.id}`).set(auth(e.t.dueno))).body.estado;
const disp = (deviceId: string) => prisma.dispositivo.findUniqueOrThrow({ where: { deviceId } });
const pushes = (tipo: string) => vi.mocked(enviarPush).mock.calls.filter((c) => c[1].tipo === tipo);
const durmiendo = (p: Placa) => esperar(async () => p.siestas > 0 && !p.c && (await disp(p.id)).durmiendo);

beforeAll(async () => {
  const broker = crearBroker();
  iniciarManejadoresMqtt();
  server = net.createServer(broker.handle);
  await new Promise<void>((r) => server.listen(0, r));
  url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await limpiarBase();
  _reiniciarEstadoInterno();
  _olvidarFotos();
  vi.mocked(enviarPush).mockClear();
  Object.assign(TIEMPOS, { maxMs: 5000, insistirMs: 300 });
  e = await escenario();
  p1 = new Placa(P1, (await vincularPlaca(e.casa.id, P1, "Puerta principal")).mqtt, url);
  p2 = new Placa(P2, (await vincularPlaca(e.casa.id, P2, "Puerta trasera")).mqtt, url);
});
afterEach(async () => {
  p1.apagar();
  p2.apagar();
  detenerArmados();
  await new Promise((r) => setTimeout(r, 200));
});
afterAll(async () => {
  Object.assign(TIEMPOS, original);
  await detenerManejadoresMqtt();
  await cerrarBroker();
  server.close();
});

describe("dormir con la alarma desarmada", () => {
  it("duerme y se despierta sola varias veces sin figurar desconectada ni llenar la actividad", async () => {
    await p1.despertar();
    expect(await esperar(() => p1.siestas >= 4, 12000)).toBe(true);
    const d = await disp(P1);
    expect(d.online).toBe(true);
    expect((await casa()).dispositivos[0]).toMatchObject({ online: true, durmiendo: true });
    expect(await prisma.evento.count({ where: { dispositivoId: d.id, tipo: "DISPOSITIVO_OFFLINE" } })).toBe(0);
    expect(await prisma.evento.count({ where: { dispositivoId: d.id, tipo: "DISPOSITIVO_ONLINE" } })).toBe(1);
    expect(d.bateria).toBe(80);
  });

  it("la puerta la despierta y se ve abierta aunque esté desarmada, sin alarma", async () => {
    await p1.despertar();
    await durmiendo(p1);
    await p1.puerta(true);
    expect(await esperar(async () => (await disp(P1)).puertaAbierta === true)).toBe(true);
    expect(pushes("ALARMA")).toHaveLength(0);
  });

  it("un comando para una placa dormida se hace cuando se despierta", async () => {
    await p1.despertar();
    await durmiendo(p1);
    const r = await request(app).post(`/api/dispositivos/${(await disp(P1)).id}/reiniciar`).set(auth(e.t.dueno));
    expect(r.status).toBe(202);
    expect(r.body.mensaje).toContain("durmiendo");
    expect(await esperar(() => p1.comandos.includes("reboot"))).toBe(true);
  });
});

describe("armado con confirmación", () => {
  it("con las placas despiertas responde 'armada' enseguida", async () => {
    await cambiarAlarma(e.dueno.id, e.casa.id, false);
    await p1.despertar();
    await p2.despertar();
    const r = await cambiarAlarma(e.dueno.id, e.casa.id, true);
    expect(r.estado).toMatchObject({ alarmaArmada: true, armando: false });
    expect(p1.armada && p2.armada).toBe(true);
  });

  it("dormidas: primero 'armando', se despiertan solas y recién ahí 'armada'; después no duermen más", async () => {
    await Promise.all([p1.despertar(), p2.despertar()]);
    await Promise.all([durmiendo(p1), durmiendo(p2)]);
    void cambiarAlarma(e.dueno.id, e.casa.id, true);
    expect(await esperar(async () => (await casa()).armando)).toBe(true);
    expect((await casa()).alarmaArmada).toBe(false);
    expect(await esperar(async () => (await casa()).alarmaArmada)).toBe(true);
    const est = await casa();
    expect(est.armando).toBe(false);
    expect(est.dispositivos.map((d: { armado: string }) => d.armado)).toEqual(["LISTO", "LISTO"]);
    const siestas = [p1.siestas, p2.siestas];
    await new Promise((r) => setTimeout(r, SIESTA_MS * 2));
    expect([p1.siestas, p2.siestas]).toEqual(siestas);
    await p1.puerta(true);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("mientras dice 'armando' abrir una puerta no dispara", async () => {
    p2.apagada = true;
    await p1.despertar();
    await durmiendo(p1);
    void cambiarAlarma(e.dueno.id, e.casa.id, true);
    await esperar(async () => (await casa()).armando);
    await p1.puerta(true);
    await p1.puerta(false);
    await new Promise((r) => setTimeout(r, 300));
    expect((await casa()).armando).toBe(true);
    expect(pushes("ALARMA")).toHaveLength(0);
  });

  it("si una no responde: arma la otra, avisa cuál falló y se puede reintentar solo esa", async () => {
    await p1.despertar();
    await durmiendo(p1);
    void cambiarAlarma(e.dueno.id, e.casa.id, true);
    expect(await esperar(async () => (await casa()).alarmaArmada, 9000)).toBe(true);
    const est = await casa();
    expect(est.dispositivos.map((d: { armado: string }) => d.armado)).toEqual(["LISTO", "FALLO"]);
    await esperar(() => pushes("ARMADO").length === 1);
    expect(pushes("ARMADO")[0][1].titulo).toContain("Puerta trasera");
    const ev = await prisma.evento.findFirstOrThrow({ where: { tipo: "ALARMA_ARMADA" } });
    expect(ev.valor).toBe("no respondió: Puerta trasera");
    expect(ev.usuarioId).toBe(e.dueno.id);

    // La que sí se armó ya protege, también durante el reintento
    void request(app).post(`/api/casas/${e.casa.id}/alarma/reintentar`).set(auth(e.t.familiar)).then(() => undefined);
    await esperar(async () => (await casa()).armando);
    expect((await casa()).alarmaArmada).toBe(true);
    await p1.puerta(true);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);

    await p2.despertar();
    expect(await esperar(async () => !(await casa()).armando)).toBe(true);
    expect((await casa()).dispositivos[1].armado).toBe("LISTO");
    expect(await prisma.evento.count({ where: { tipo: "ALARMA_ARMADA" } })).toBe(1);
  });

  it("si no responde ninguna, la casa NO queda armada y lo dice", async () => {
    const t = Date.now();
    await cambiarAlarma(e.dueno.id, e.casa.id, true);
    expect(await esperar(async () => !(await casa()).armando, 9000)).toBe(true);
    expect(Date.now() - t).toBeGreaterThan(4500);
    expect((await casa()).alarmaArmada).toBe(false);
    await esperar(() => pushes("ARMADO").length === 1);
    expect(pushes("ARMADO")[0][1].titulo).toContain("NO se armó");
    expect(await prisma.evento.count({ where: { tipo: "ALARMA_ARMADA" } })).toBe(0);
    // Al reintentar con una ya prendida, se arma esa
    await p1.despertar();
    await reintentarArmado(e.dueno.id, e.casa.id);
    expect(await esperar(async () => (await casa()).alarmaArmada, 9000)).toBe(true);
  });

  it("la que falló se arma sola si aparece después, y avisa", async () => {
    await p1.despertar();
    await cambiarAlarma(e.dueno.id, e.casa.id, true);
    await esperar(async () => (await casa()).alarmaArmada, 9000);
    await p2.despertar();
    expect(await esperar(async () => (await casa()).dispositivos[1].armado === "LISTO")).toBe(true);
    expect(await esperar(() => pushes("ARMADO").some((c) => c[1].titulo.includes("Ya quedó")))).toBe(true);
    await p2.puerta(true);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("desarmar mientras se arma lo cancela sin registrar nada", async () => {
    await p1.despertar();
    await durmiendo(p1);
    void cambiarAlarma(e.dueno.id, e.casa.id, true);
    await esperar(async () => (await casa()).armando);
    await cambiarAlarma(e.dueno.id, e.casa.id, false);
    await new Promise((r) => setTimeout(r, SIESTA_MS * 2));
    const est = await casa();
    expect(est).toMatchObject({ armando: false, alarmaArmada: false });
    expect(est.dispositivos.every((d: { armado: unknown }) => d.armado === null)).toBe(true);
    expect(await prisma.evento.count({ where: { tipo: { in: ["ALARMA_ARMADA", "ALARMA_DESARMADA"] } } })).toBe(0);
  });

  it("dejar afuera la que falló: queda armado parcial sin esperar", async () => {
    await p1.despertar();
    await cambiarAlarma(e.dueno.id, e.casa.id, true);
    await esperar(async () => (await casa()).alarmaArmada, 9000);
    const r = await cambiarAlarma(e.dueno.id, e.casa.id, true, [(await disp(P2)).id]);
    expect(r.estado).toMatchObject({ alarmaArmada: true, armando: false, armadoParcial: true });
    expect(r.estado!.dispositivos[1].armado).toBeNull();
  });

  it("lo que pasó antes de armar y llega después no dispara; lo posterior sí", async () => {
    await p1.despertar();
    await p2.despertar();
    await cambiarAlarma(e.dueno.id, e.casa.id, true);
    await p1.puerta(true, Date.now() - 20_000);
    await p1.puerta(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(pushes("ALARMA")).toHaveLength(0);
    await p1.puerta(true);
    expect(await esperar(() => pushes("ALARMA").length === 1)).toBe(true);
  });

  it("armar y desarmar muchas veces seguidas mientras se duermen nunca deja una armada durmiendo", async () => {
    await Promise.all([p1.despertar(), p2.despertar()]);
    for (let i = 0; i < 25; i++) {
      void mandarModo(P1);
      void cambiarAlarma(e.dueno.id, e.casa.id, i % 2 === 0).catch(() => undefined);
      void mandarModo(P2);
      await new Promise((r) => setTimeout(r, Math.random() * 180));
    }
    await cambiarAlarma(e.dueno.id, e.casa.id, false);
    await cambiarAlarma(e.dueno.id, e.casa.id, true);
    expect(await esperar(async () => (await casa()).alarmaArmada && !(await casa()).armando, 9000)).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(p1.armada && p2.armada && !!p1.c && !!p2.c).toBe(true);
    await p1.puerta(true);
    await p2.puerta(true);
    expect(await esperar(() => pushes("ALARMA").length === 2)).toBe(true);
  });

  it("armada y despierta: si se corta de golpe, avisa al instante", async () => {
    await Promise.all([p1.despertar(), p2.despertar()]);
    await Promise.all([durmiendo(p1), durmiendo(p2)]);
    void cambiarAlarma(e.dueno.id, e.casa.id, true);
    await esperar(async () => (await casa()).alarmaArmada);
    p1.apagar();
    expect(await esperar(() => pushes("OFFLINE").length === 1, 5000)).toBe(true);
  });
});
