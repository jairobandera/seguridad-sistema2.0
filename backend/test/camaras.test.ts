import http from "http";
import net, { AddressInfo } from "net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { prisma } from "../src/core/prisma";
import { esIpv4Publica, ipDeConexion } from "../src/core/red";
import { armarUrlRtsp, soloRuta } from "../src/modules/camaras/marcas";
import { atributo, ClienteOnvif, elementos, horaCamara, reescribirDireccion, valorTag } from "../src/modules/camaras/onvif";
import { destinoDe, direccionCasa, olvidarDireccionCasa } from "../src/modules/camaras/camaras.service";
import { armarPaquete, ClienteDvrip, comandoMovimiento, hashSofia, leerPaquetes } from "../src/modules/camaras/dvrip";
import { app, auth, escenario, limpiarBase, vincularPlaca } from "./ayudas";

vi.mock("../src/core/notificaciones/push", () => ({ enviarPush: vi.fn(async () => 1), esTokenPushValido: () => true }));
vi.mock("../src/core/notificaciones/sms", () => ({ enviarSms: vi.fn(async () => ({ ok: true })), smsHabilitado: () => false }));

// ---------------------------------------------------------------------------
// Cámara ONVIF de mentira (responde como una Xiongmai/ICSee)
// ---------------------------------------------------------------------------
const pedidos: { accion: string; cuerpo: string }[] = [];
let presets: { token: string; nombre: string }[] = [];

const responder = (cuerpo: string) =>
  `<?xml version="1.0"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tds="x" xmlns:trt="y" xmlns:tptz="z"><SOAP-ENV:Body>${cuerpo}</SOAP-ENV:Body></SOAP-ENV:Envelope>`;

const camaraFalsa = http.createServer((req, res) => {
  let cuerpo = "";
  req.on("data", (d) => (cuerpo += d));
  req.on("end", () => {
    const accion = /<s:Body><(?:\w+:)?(\w+)/.exec(cuerpo)?.[1] ?? "?";
    pedidos.push({ accion, cuerpo });
    const conClave = cuerpo.includes("PasswordDigest");
    if (accion !== "GetSystemDateAndTime" && !conClave) {
      res.writeHead(400);
      return res.end(responder("<SOAP-ENV:Fault><SOAP-ENV:Reason><SOAP-ENV:Text>ter:NotAuthorized</SOAP-ENV:Text></SOAP-ENV:Reason></SOAP-ENV:Fault>"));
    }
    let r = "";
    if (accion === "GetSystemDateAndTime") {
      const a = new Date();
      r = `<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:UTCDateTime><tt:Time><tt:Hour>${a.getUTCHours()}</tt:Hour><tt:Minute>${a.getUTCMinutes()}</tt:Minute><tt:Second>${a.getUTCSeconds()}</tt:Second></tt:Time><tt:Date><tt:Year>${a.getUTCFullYear()}</tt:Year><tt:Month>${a.getUTCMonth() + 1}</tt:Month><tt:Day>${a.getUTCDate()}</tt:Day></tt:Date></tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>`;
    } else if (accion === "GetCapabilities") {
      // Direcciones con la IP de adentro de la casa: el cliente tiene que reemplazarlas
      r = `<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Media><tt:XAddr>http://192.168.1.51:8899/onvif/Media</tt:XAddr></tt:Media><tt:PTZ><tt:XAddr>http://192.168.1.51:8899/onvif/PTZ</tt:XAddr></tt:PTZ></tds:Capabilities></tds:GetCapabilitiesResponse>`;
    } else if (accion === "GetProfiles") {
      r = `<trt:GetProfilesResponse><trt:Profiles token="000" fixed="true"><tt:Name>Principal</tt:Name><tt:PTZConfiguration token="ptz0"/></trt:Profiles><trt:Profiles token="001"><tt:Name>Secundario</tt:Name></trt:Profiles></trt:GetProfilesResponse>`;
    } else if (accion === "GetDeviceInformation") {
      r = `<tds:GetDeviceInformationResponse><tds:Manufacturer>H264</tds:Manufacturer><tds:Model>T889</tds:Model><tds:FirmwareVersion>V5</tds:FirmwareVersion></tds:GetDeviceInformationResponse>`;
    } else if (accion === "GetStreamUri") {
      r = `<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://192.168.1.51:554/user=admin&amp;password=x&amp;channel=1&amp;stream=0.sdp</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>`;
    } else if (accion === "GetPresets") {
      r = `<tptz:GetPresetsResponse>${presets.map((p) => `<tptz:Preset token="${p.token}"><tt:Name>${p.nombre}</tt:Name></tptz:Preset>`).join("")}</tptz:GetPresetsResponse>`;
    } else if (accion === "SetPreset") {
      const nombre = /<tptz:PresetName>([^<]*)</.exec(cuerpo)?.[1] ?? "";
      const token = String(presets.length + 1);
      presets.push({ token, nombre });
      r = `<tptz:SetPresetResponse><tptz:PresetToken>${token}</tptz:PresetToken></tptz:SetPresetResponse>`;
    } else {
      r = `<tptz:${accion}Response/>`;
    }
    res.writeHead(200, { "Content-Type": "application/soap+xml" });
    res.end(responder(r));
  });
});

let puertoFalso = 0;
let e: Awaited<ReturnType<typeof escenario>>;

beforeAll(async () => {
  await new Promise<void>((r) => camaraFalsa.listen(0, "127.0.0.1", () => r()));
  puertoFalso = (camaraFalsa.address() as AddressInfo).port;
  await limpiarBase();
  e = await escenario();
});

afterAll(() => {
  camaraFalsa.close();
});

// ---------------------------------------------------------------------------
describe("ayudas de red y direcciones", () => {
  it("solo guarda IPv4 públicas (no privadas, CGNAT ni IPv6)", () => {
    expect(esIpv4Publica("190.135.74.194")).toBe(true);
    expect(esIpv4Publica("::ffff:190.135.74.194")).toBe(true);
    for (const ip of ["192.168.1.42", "10.137.186.190", "100.70.1.1", "172.20.0.5", "127.0.0.1", "2800:a4:1b73::1", "", null]) {
      expect(esIpv4Publica(ip)).toBe(false);
    }
  });

  it("toma la IP que agregó nuestro proxy (la última de X-Forwarded-For)", () => {
    const req = { headers: { "x-forwarded-for": "1.1.1.1, 190.135.74.194" }, socket: { remoteAddress: "10.0.0.2" } };
    expect(ipDeConexion(req as never)).toBe("190.135.74.194");
    expect(ipDeConexion({ headers: {}, socket: { remoteAddress: "::ffff:8.8.8.8" } } as never)).toBe("8.8.8.8");
    expect(ipDeConexion(undefined, "9.9.9.9")).toBe("9.9.9.9");
  });

  it("arma la dirección del video de cada marca", () => {
    const base = { host: "190.135.74.194", puerto: 5541, usuario: "admin", password: "cl@ve", calidad: "ALTA" as const };
    expect(armarUrlRtsp({ ...base, marca: "ICSEE" })).toBe(
      "rtsp://190.135.74.194:5541/user=admin&password=cl%40ve&channel=1&stream=0.sdp?real_stream",
    );
    expect(armarUrlRtsp({ ...base, marca: "ICSEE", calidad: "BAJA" })).toContain("stream=1.sdp");
    expect(armarUrlRtsp({ ...base, marca: "HIKVISION" })).toBe("rtsp://admin:cl%40ve@190.135.74.194:5541/Streaming/Channels/101");
    // Ruta a mano (pegada entera desde otra app): se usa solo la ruta, con nuestra IP y puerto
    expect(armarUrlRtsp({ ...base, marca: "RTSP", ruta: "rtsp://192.168.1.9:554/live/ch0" })).toBe(
      "rtsp://admin:cl%40ve@190.135.74.194:5541/live/ch0",
    );
    expect(soloRuta("stream1")).toBe("/stream1");
  });

  it("desde internet usa los puertos abiertos en el router; en la misma red, los de la cámara", () => {
    const c = {
      marca: "ICSEE",
      ipLocal: "192.168.1.51",
      puertoRtsp: 554,
      puertoOnvif: 8899,
      puertoRtspExterno: 5541,
      puertoOnvifExterno: 8891,
      usuario: "admin",
      password: "",
      rutaRtsp: null,
      calidad: "ALTA" as const,
    };
    expect(destinoDe(c, { host: "190.135.74.194", origen: "placa" })).toEqual({
      host: "190.135.74.194",
      puertoRtsp: 5541,
      puertoOnvif: 8891,
      origen: "placa",
    });
    expect(destinoDe(c, null)).toEqual({ host: "192.168.1.51", puertoRtsp: 554, puertoOnvif: 8899, origen: "local" });
  });
});

describe("lectura de respuestas ONVIF", () => {
  it("ignora los prefijos de cada marca y lee atributos", () => {
    const xml = `<ns2:Profiles token="000"><tt:Name>A&amp;B</tt:Name></ns2:Profiles><Profiles token="001"><Name>C</Name></Profiles>`;
    const perfiles = elementos(xml, "Profiles");
    expect(perfiles.map((p) => atributo(p.attrs, "token"))).toEqual(["000", "001"]);
    expect(valorTag(perfiles[0].contenido, "Name")).toBe("A&B");
    // "Preset" no confunde "PresetToken"
    expect(elementos("<tptz:PresetToken>5</tptz:PresetToken>", "Preset")).toHaveLength(0);
    expect(reescribirDireccion("http://192.168.1.51:8899/onvif/PTZ", "http://190.1.2.3:8891")).toBe("http://190.1.2.3:8891/onvif/PTZ");
  });

  it("lee la hora de la cámara", () => {
    const xml =
      "<tt:UTCDateTime><tt:Time><tt:Hour>3</tt:Hour><tt:Minute>4</tt:Minute><tt:Second>5</tt:Second></tt:Time><tt:Date><tt:Year>2026</tt:Year><tt:Month>12</tt:Month><tt:Day>19</tt:Day></tt:Date></tt:UTCDateTime>";
    expect(horaCamara(xml)?.toISOString()).toBe("2026-12-19T03:04:05.000Z");
  });

  it("habla con una cámara: info, video, giro y posiciones", async () => {
    pedidos.length = 0;
    const cam = new ClienteOnvif({ host: "127.0.0.1", puerto: puertoFalso, usuario: "admin", password: "x" });
    expect(await cam.info()).toMatchObject({ fabricante: "H264", modelo: "T889", ptz: true });
    expect(await cam.direccionVideo(0)).toContain("stream=0.sdp");
    await cam.mover(-0.5, 0, 0);
    const mover = pedidos.find((p) => p.accion === "ContinuousMove")!;
    expect(mover.cuerpo).toContain('<tt:PanTilt x="-0.5" y="0"/>');
    expect(mover.cuerpo).toContain("<tptz:ProfileToken>000</tptz:ProfileToken>");
    expect(mover.cuerpo).not.toContain("<tt:Zoom");
    await cam.detener();
    expect(pedidos.some((p) => p.accion === "Stop")).toBe(true);
  });

  it("avisa si la cámara rechaza la clave", async () => {
    const cam = new ClienteOnvif({ host: "127.0.0.1", puerto: puertoFalso, usuario: "", password: "" });
    // Un pedido sin la cabecera de seguridad: la cámara lo rechaza y se avisa como clave incorrecta
    await expect(
      (cam as unknown as { soap: (u: string, c: string, a: boolean) => Promise<string> }).soap(cam.urlDispositivo, "<tds:GetCapabilities/>", false),
    ).rejects.toMatchObject({ codigo: "auth" });
  });

  it("avisa si no llega a la cámara", async () => {
    const cam = new ClienteOnvif({ host: "127.0.0.1", puerto: 1, usuario: "a", password: "b", timeoutMs: 2000 });
    await expect(cam.info()).rejects.toMatchObject({ codigo: "sin_conexion" });
  });
});

// ---------------------------------------------------------------------------
describe("API de cámaras", () => {
  let camaraId: number;

  const nueva = () => ({
    nombre: "Patio",
    marca: "ICSEE",
    ipLocal: "127.0.0.1",
    puertoOnvif: puertoFalso,
    usuario: "admin",
    password: "secreta123",
    tienePtz: true,
  });

  it("solo el admin carga cámaras", async () => {
    expect((await request(app).post(`/api/camaras/admin/casa/${e.casa.id}`).set(auth(e.t.dueno)).send(nueva())).status).toBe(403);
    const r = await request(app).post(`/api/camaras/admin/casa/${e.casa.id}`).set(auth(e.t.admin)).send(nueva());
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ nombre: "Patio", puertoRtsp: 554, tienePassword: true, tienePtz: true });
    expect(r.body.password).toBeUndefined();
    expect(r.body.passwordEnc).toBeUndefined();
    camaraId = r.body.id;
    // La clave se guarda cifrada
    const fila = await prisma.camara.findUniqueOrThrow({ where: { id: camaraId } });
    expect(fila.passwordEnc).toBeTruthy();
    expect(fila.passwordEnc).not.toContain("secreta123");
  });

  it("no deja cargar la misma cámara dos veces ni repetir el puerto del router", async () => {
    const repetida = await request(app).post(`/api/camaras/admin/casa/${e.casa.id}`).set(auth(e.t.admin)).send({ ...nueva(), nombre: "Otra" });
    expect(repetida.status).toBe(409);
    expect(repetida.body.error).toBe("camara_repetida");
    const base = { nombre: "Garage", marca: "ICSEE_DVRIP", ipLocal: "192.168.1.52", usuario: "u", password: "p" };
    const a = await request(app).post(`/api/camaras/admin/casa/${e.casa.id}`).set(auth(e.t.admin)).send({ ...base, puertoRtspExterno: 34562 });
    expect(a.status).toBe(201);
    const b = await request(app)
      .post(`/api/camaras/admin/casa/${e.casa.id}`)
      .set(auth(e.t.admin))
      .send({ ...base, ipLocal: "192.168.1.53", puertoRtspExterno: 34562 });
    expect(b.status).toBe(409);
    expect(b.body.error).toBe("puerto_repetido");
    // Editarse a sí misma con sus mismos datos no cuenta como repetida
    expect((await request(app).put(`/api/camaras/admin/${a.body.id}`).set(auth(e.t.admin)).send({ ...base, puertoRtspExterno: 34562 })).status).toBe(200);
    await request(app).delete(`/api/camaras/admin/${a.body.id}`).set(auth(e.t.admin));
  });

  it("valida los datos (sin http:// en la IP)", async () => {
    const r = await request(app)
      .post(`/api/camaras/admin/casa/${e.casa.id}`)
      .set(auth(e.t.admin))
      .send({ ...nueva(), ipLocal: "http://192.168.1.5/" });
    expect(r.status).toBe(400);
  });

  it("la familia ve las cámaras sin datos de conexión; una casa ajena no existe", async () => {
    const r = await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.familiar));
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toEqual({ id: camaraId, casaId: e.casa.id, nombre: "Patio", marca: "ICSEE", tienePtz: true, orden: 0, activa: true });
    expect((await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.ajeno))).status).toBe(404);
    expect((await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.ajeno)).send({ accion: "detener" })).status).toBe(404);
  });

  it("la guardia no ve las cámaras hasta que el admin lo habilita", async () => {
    expect((await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.guardia))).status).toBe(403);
    expect((await request(app).put(`/api/camaras/admin/casa/${e.casa.id}/ajustes`).set(auth(e.t.dueno)).send({ guardiaVeCamaras: true })).status).toBe(403);
    const a = await request(app).put(`/api/camaras/admin/casa/${e.casa.id}/ajustes`).set(auth(e.t.admin)).send({ guardiaVeCamaras: true });
    expect(a.body.guardiaVeCamaras).toBe(true);
    expect((await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.guardia))).status).toBe(200);
    // Puede girar pero no guardar posiciones
    expect((await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.guardia)).send({ accion: "guardar", posicion: 1 })).status).toBe(403);
    await request(app).put(`/api/camaras/admin/casa/${e.casa.id}/ajustes`).set(auth(e.t.admin)).send({ guardiaVeCamaras: false });
    expect((await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.guardia))).status).toBe(403);
  });

  it("girar manda la orden a la cámara y la frena sola si la app deja de avisar", async () => {
    pedidos.length = 0;
    const r = await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.dueno)).send({ accion: "mover", x: 0.5 });
    expect(r.status).toBe(204);
    expect(pedidos.some((p) => p.accion === "ContinuousMove")).toBe(true);
    expect(pedidos.some((p) => p.accion === "Stop")).toBe(false);
    await new Promise((res) => setTimeout(res, 3000));
    expect(pedidos.some((p) => p.accion === "Stop")).toBe(true);
  });

  it("guarda posiciones y vuelve a ellas", async () => {
    presets = [];
    expect((await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.dueno)).send({ accion: "ir", posicion: 2 })).status).toBe(404);
    expect((await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.dueno)).send({ accion: "guardar", posicion: 2 })).status).toBe(204);
    const p = await request(app).get(`/api/camaras/${camaraId}/posiciones`).set(auth(e.t.familiar));
    expect(p.body.posiciones).toEqual([2]);
    pedidos.length = 0;
    expect((await request(app).post(`/api/camaras/${camaraId}/ptz`).set(auth(e.t.familiar)).send({ accion: "ir", posicion: 2 })).status).toBe(204);
    expect(pedidos.find((x) => x.accion === "GotoPreset")?.cuerpo).toContain("<tptz:PresetToken>1</tptz:PresetToken>");
  });

  it("sin go2rtc configurado el video avisa que no está disponible", async () => {
    const r = await request(app).post(`/api/camaras/${camaraId}/sesion`).set(auth(e.t.dueno));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("video_no_configurado");
  });

  it("el admin ve la configuración (sin la clave) y la IP pública de la placa", async () => {
    const { disp } = await vincularPlaca(e.casa.id, "C1C2C3D4E5F6");
    await prisma.dispositivo.update({ where: { id: disp.id }, data: { ipPublica: "190.135.74.194" } });
    olvidarDireccionCasa(e.casa.id); // la dirección se guarda 30 s
    const r = await request(app).get(`/api/camaras/admin/casa/${e.casa.id}`).set(auth(e.t.admin));
    expect(r.status).toBe(200);
    expect(r.body.ajustes).toMatchObject({ guardiaVeCamaras: false, direccionPublica: null, ipPublicaPlaca: "190.135.74.194" });
    expect(r.body.camaras[0]).toMatchObject({ ipLocal: "127.0.0.1", tienePassword: true });
    expect(JSON.stringify(r.body)).not.toContain("secreta123");
    expect(await direccionCasa(e.casa.id)).toEqual({ host: "190.135.74.194", origen: "placa" });
    // La dirección a mano (DDNS) tiene prioridad
    await request(app).put(`/api/camaras/admin/casa/${e.casa.id}/ajustes`).set(auth(e.t.admin)).send({ direccionPublica: "micasa.ddns.net" });
    expect(await direccionCasa(e.casa.id)).toEqual({ host: "micasa.ddns.net", origen: "manual" });
    await request(app).put(`/api/camaras/admin/casa/${e.casa.id}/ajustes`).set(auth(e.t.admin)).send({ direccionPublica: "" });
    expect(await direccionCasa(e.casa.id)).toMatchObject({ origen: "placa" });
    await prisma.dispositivo.update({ where: { id: disp.id }, data: { ipPublica: null } });
  });

  it("probar conexión avisa qué anda y qué no", async () => {
    const r = await request(app)
      .post("/api/camaras/admin/probar")
      .set(auth(e.t.admin))
      .send({ ...nueva(), password: undefined, camaraId, casaId: e.casa.id, puertoRtsp: 1 });
    expect(r.status).toBe(200);
    expect(r.body.destino).toMatchObject({ host: "127.0.0.1", origen: "local" });
    expect(r.body.video.ok).toBe(false);
    expect(r.body.control).toMatchObject({ ok: true, modelo: "T889", ptz: true });
  });

  it("editar mantiene la clave si no se manda y borrar la elimina", async () => {
    const r = await request(app).put(`/api/camaras/admin/${camaraId}`).set(auth(e.t.admin)).send({ nombre: "Frente" });
    expect(r.body).toMatchObject({ nombre: "Frente", tienePassword: true });
    expect((await request(app).delete(`/api/camaras/admin/${camaraId}`).set(auth(e.t.dueno))).status).toBe(403);
    expect((await request(app).delete(`/api/camaras/admin/${camaraId}`).set(auth(e.t.admin))).status).toBe(204);
    expect((await request(app).get(`/api/camaras/casa/${e.casa.id}`).set(auth(e.t.dueno))).body).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// ICSee nuevas (Testigo T889): solo puerto 34567, protocolo propio (DVRIP)
// ---------------------------------------------------------------------------
describe("protocolo propio de ICSee (puerto 34567)", () => {
  it("calcula el hash de la clave y elige el comando de giro", () => {
    expect(hashSofia("")).toBe("tlJwpbo6");
    expect(comandoMovimiento(-0.5, 0.5, 0)).toBe("DirectionRightUp");
    expect(comandoMovimiento(0, 0, -0.5)).toBe("ZoomWide");
    expect(comandoMovimiento(0, 0, 0)).toBeNull();
    expect(
      armarUrlRtsp({ marca: "ICSEE_DVRIP", host: "190.1.2.3", puerto: 34561, usuario: "mjua", password: "a b", calidad: "ALTA" }),
    ).toBe("dvrip://mjua:a%20b@190.1.2.3:34561?channel=0&subtype=0");
  });

  it("inicia sesión una vez, gira, frena y va a posiciones", async () => {
    const recibidos: { codigo: number; datos: Record<string, any> | null }[] = [];
    const srv = net.createServer((s) => {
      let buf: Buffer = Buffer.alloc(0);
      s.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        const r = leerPaquetes(buf);
        buf = r.resto;
        for (const p of r.paquetes) {
          recibidos.push(p);
          const resp =
            p.codigo === 1000
              ? p.datos?.PassWord === hashSofia("clave") ? { Ret: 100, SessionID: "0x0000000B" } : { Ret: 203 }
              : p.codigo === 1020
                ? { Ret: 100, SystemInfo: { HardWare: "XM210_X2P" } }
                : { Ret: 100 };
          const pk = armarPaquete(11, p.secuencia, p.codigo + 1, resp);
          // Partida en dos pedazos: el cliente tiene que rearmarla
          s.write(pk.subarray(0, 7));
          setTimeout(() => s.write(pk.subarray(7)), 10);
        }
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const puerto = (srv.address() as AddressInfo).port;
    try {
      await expect(new ClienteDvrip({ host: "127.0.0.1", puerto, usuario: "mjua", password: "mal" }).info()).rejects.toMatchObject({
        codigo: "auth",
      });
      const c = new ClienteDvrip({ host: "127.0.0.1", puerto, usuario: "mjua", password: "clave" });
      recibidos.length = 0;
      expect((await c.info()).modelo).toBe("XM210_X2P");
      await c.mover(-0.5, 0, 0);
      await c.mover(-0.5, 0, 0); // repetir la misma orden no se manda otra vez a la cámara
      await c.mover(0, 0.5, 0);
      await c.detener();
      await c.guardarPosicion(2);
      await c.irAPosicion(2);
      c.cerrar();
      const ptz = recibidos.filter((p) => p.codigo === 1400).map((p) => `${p.datos?.OPPTZControl.Command}:${p.datos?.OPPTZControl.Parameter.Preset}`);
      expect(ptz).toEqual(["DirectionRight:65535", "DirectionRight:-1", "DirectionUp:65535", "DirectionUp:-1", "SetPreset:2", "GotoPreset:2"]);
      expect(recibidos.filter((p) => p.codigo === 1000)).toHaveLength(1);
      expect(recibidos.slice(1).every((p) => p.datos?.SessionID === "0x0000000B")).toBe(true);
    } finally {
      srv.close();
    }
  });
});
