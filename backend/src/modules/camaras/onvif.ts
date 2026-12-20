import crypto from "crypto";

/**
 * Cliente ONVIF mínimo (el estándar de casi todas las cámaras IP) para:
 * - saber marca/modelo y si la cámara gira (PTZ),
 * - pedir la dirección del video (RTSP) cuando la marca no tiene una ruta conocida,
 * - girar, hacer zoom, frenar e ir/guardar posiciones.
 *
 * Habla SOAP por HTTP con autenticación WS-Security (PasswordDigest), sin librerías.
 * Las cámaras devuelven direcciones con su IP de adentro de la casa (ej. 192.168.1.51:8899): se
 * reemplazan siempre por la dirección por la que llegamos nosotros (IP pública + puerto abierto).
 */

export type CodigoErrorOnvif = "sin_conexion" | "auth" | "fault" | "sin_ptz" | "respuesta";

export class ErrorOnvif extends Error {
  constructor(
    mensaje: string,
    public codigo: CodigoErrorOnvif,
  ) {
    super(mensaje);
  }
}

const NAMESPACES =
  'xmlns:s="http://www.w3.org/2003/05/soap-envelope" ' +
  'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" ' +
  'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" ' +
  'xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" ' +
  'xmlns:tt="http://www.onvif.org/ver10/schema"';

const escaparXml = (t: string) =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const desescaparXml = (t: string) =>
  t
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** Cabecera WS-Security: Digest = Base64(SHA1(nonce + created + password)). */
export function cabeceraSeguridad(usuario: string, password: string, ahora: Date, nonce = crypto.randomBytes(16)): string {
  const created = ahora.toISOString().replace(/\.\d{3}Z$/, "Z");
  const digest = crypto
    .createHash("sha1")
    .update(Buffer.concat([nonce, Buffer.from(created, "utf8"), Buffer.from(password, "utf8")]))
    .digest("base64");
  return (
    '<Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">' +
    "<UsernameToken>" +
    `<Username>${escaparXml(usuario)}</Username>` +
    `<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>` +
    `<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-soap-message-security-1.0#Base64Binary">${nonce.toString("base64")}</Nonce>` +
    `<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>` +
    "</UsernameToken>" +
    "</Security>"
  );
}

export function sobreSoap(cuerpo: string, seguridad = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?><s:Envelope ${NAMESPACES}><s:Header>${seguridad}</s:Header><s:Body>${cuerpo}</s:Body></s:Envelope>`;
}

// ---------------------------------------------------------------------------
// Lectura de XML (sin parser: las respuestas ONVIF son chicas y de forma conocida).
// Los prefijos de namespace cambian según la marca (tt:, tds:, ns2:...): se ignoran.
// ---------------------------------------------------------------------------
const reElemento = (nombre: string) => new RegExp(`<(?:[\\w-]+:)?${nombre}(\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${nombre}>`, "g");

/** Elementos `<x:Nombre attrs>contenido</x:Nombre>` (attrs y contenido de cada uno). */
export function elementos(xml: string, nombre: string): { attrs: string; contenido: string }[] {
  return [...xml.matchAll(reElemento(nombre))].map((m) => ({ attrs: m[1] ?? "", contenido: m[2] }));
}

export function valorTag(xml: string | null | undefined, nombre: string): string | null {
  if (!xml) return null;
  const e = elementos(xml, nombre)[0];
  return e ? desescaparXml(e.contenido.trim()) : null;
}

export function atributo(attrs: string, nombre: string): string | null {
  const m = new RegExp(`\\b${nombre}="([^"]*)"`).exec(attrs);
  return m ? desescaparXml(m[1]) : null;
}

/** Hora UTC de la cámara (GetSystemDateAndTime) o null si no vino completa. */
export function horaCamara(xml: string): Date | null {
  const utc = valorTag(xml, "UTCDateTime");
  if (!utc) return null;
  const n = (t: string) => Number(valorTag(utc, t));
  const [anio, mes, dia, h, m, s] = [n("Year"), n("Month"), n("Day"), n("Hour"), n("Minute"), n("Second")];
  if (![anio, mes, dia, h, m, s].every(Number.isFinite) || !anio) return null;
  return new Date(Date.UTC(anio, mes - 1, dia, h, m, s));
}

/** Se queda con la ruta de una dirección que devolvió la cámara y la pega a la nuestra. */
export function reescribirDireccion(xaddr: string, base: string): string {
  try {
    const u = new URL(xaddr);
    return `${base}${u.pathname}${u.search}`;
  } catch {
    return `${base}/onvif/device_service`;
  }
}

export interface Perfil {
  token: string;
  nombre: string | null;
  tienePtz: boolean;
}

export interface Preset {
  token: string;
  nombre: string | null;
}

export interface OpcionesOnvif {
  host: string;
  puerto: number;
  usuario: string;
  password: string;
  timeoutMs?: number;
}

interface Preparado {
  mediaUrl: string;
  ptzUrl: string | null;
  perfiles: Perfil[];
}

const limitar = (v: number) => Math.max(-1, Math.min(1, Math.round(v * 100) / 100));

export class ClienteOnvif {
  private readonly base: string;
  private readonly timeoutMs: number;
  /** Diferencia entre el reloj de la cámara y el nuestro: muchas rechazan la clave si la hora no coincide. */
  private desfaseMs = 0;
  private preparado: Promise<Preparado> | null = null;

  constructor(private readonly o: OpcionesOnvif) {
    const host = o.host.includes(":") && !o.host.startsWith("[") ? `[${o.host}]` : o.host;
    this.base = `http://${host}:${o.puerto}`;
    this.timeoutMs = o.timeoutMs ?? 6000;
  }

  get urlDispositivo() {
    return `${this.base}/onvif/device_service`;
  }

  private async soap(url: string, cuerpo: string, conAuth = true): Promise<string> {
    const seguridad = conAuth ? cabeceraSeguridad(this.o.usuario, this.o.password, new Date(Date.now() + this.desfaseMs)) : "";
    let resp: Response;
    try {
      resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/soap+xml; charset=utf-8" },
        body: sobreSoap(cuerpo, seguridad),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ErrorOnvif(
        "No se pudo conectar con el control de la cámara. Revisá la IP, el puerto de giro y que esté abierto en el router.",
        "sin_conexion",
      );
    }
    const texto = await resp.text();
    if (!resp.ok || /<(?:[\w-]+:)?Fault[\s>]/.test(texto)) {
      if (resp.status === 401 || /NotAuthorized|not authorized|authority|Unauthorized/i.test(texto)) {
        throw new ErrorOnvif("La cámara rechazó el usuario o la contraseña", "auth");
      }
      const razon = valorTag(valorTag(texto, "Reason"), "Text") ?? valorTag(texto, "faultstring");
      throw new ErrorOnvif(`La cámara respondió con un error${razon ? `: ${razon}` : ` (HTTP ${resp.status})`}`, "fault");
    }
    return texto;
  }

  /** Hora, direcciones de los servicios y perfiles. Se hace una sola vez (si falla, se reintenta la próxima). */
  preparar(): Promise<Preparado> {
    if (!this.preparado) {
      this.preparado = this.hacerPreparar().catch((err) => {
        this.preparado = null;
        throw err;
      });
    }
    return this.preparado;
  }

  private async hacerPreparar(): Promise<Preparado> {
    try {
      const hora = horaCamara(await this.soap(this.urlDispositivo, "<tds:GetSystemDateAndTime/>", false));
      if (hora) this.desfaseMs = hora.getTime() - Date.now();
    } catch (err) {
      // Algunas piden clave hasta para la hora: se sigue con nuestro reloj. Sin conexión no tiene sentido seguir.
      if (err instanceof ErrorOnvif && err.codigo === "sin_conexion") throw err;
    }
    const cap = await this.soap(this.urlDispositivo, "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>");
    const media = valorTag(valorTag(cap, "Media"), "XAddr");
    const ptz = valorTag(valorTag(cap, "PTZ"), "XAddr");
    const mediaUrl = media ? reescribirDireccion(media, this.base) : this.urlDispositivo;
    const ptzUrl = ptz ? reescribirDireccion(ptz, this.base) : null;

    const xmlPerfiles = await this.soap(mediaUrl, "<trt:GetProfiles/>");
    const perfiles = elementos(xmlPerfiles, "Profiles")
      .map((p) => ({
        token: atributo(p.attrs, "token") ?? "",
        nombre: valorTag(p.contenido, "Name"),
        tienePtz: /PTZConfiguration[\s>]/.test(p.contenido),
      }))
      .filter((p) => p.token);
    if (!perfiles.length) throw new ErrorOnvif("La cámara no informó ningún perfil de video", "respuesta");
    return { mediaUrl, ptzUrl, perfiles };
  }

  async info(): Promise<{ fabricante: string | null; modelo: string | null; firmware: string | null; ptz: boolean }> {
    const p = await this.preparar();
    let fabricante: string | null = null;
    let modelo: string | null = null;
    let firmware: string | null = null;
    try {
      const xml = await this.soap(this.urlDispositivo, "<tds:GetDeviceInformation/>");
      fabricante = valorTag(xml, "Manufacturer");
      modelo = valorTag(xml, "Model");
      firmware = valorTag(xml, "FirmwareVersion");
    } catch {
      // No es grave: hay cámaras que no lo responden
    }
    return { fabricante, modelo, firmware, ptz: !!p.ptzUrl && p.perfiles.some((x) => x.tienePtz) };
  }

  /** Dirección RTSP que informa la cámara. `indice`: 0 = calidad principal, 1 = secundaria. */
  async direccionVideo(indice = 0): Promise<string> {
    const p = await this.preparar();
    const perfil = p.perfiles[Math.min(indice, p.perfiles.length - 1)];
    const xml = await this.soap(
      p.mediaUrl,
      "<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>" +
        `<trt:ProfileToken>${escaparXml(perfil.token)}</trt:ProfileToken></trt:GetStreamUri>`,
    );
    const uri = valorTag(xml, "Uri");
    if (!uri) throw new ErrorOnvif("La cámara no informó la dirección del video", "respuesta");
    return uri;
  }

  private async ptz(): Promise<{ url: string; perfil: string }> {
    const p = await this.preparar();
    if (!p.ptzUrl) throw new ErrorOnvif("Esta cámara no se puede girar", "sin_ptz");
    const perfil = p.perfiles.find((x) => x.tienePtz) ?? p.perfiles[0];
    return { url: p.ptzUrl, perfil: escaparXml(perfil.token) };
  }

  /**
   * Gira/zoom continuo. x: izquierda (-1) a derecha (1); y: abajo (-1) a arriba (1); zoom: alejar (-1) a acercar (1).
   * `segundos`: la cámara frena sola pasado ese tiempo (si respeta el Timeout; igual frenamos nosotros).
   */
  async mover(x: number, y: number, zoom: number, segundos = 2): Promise<void> {
    const { url, perfil } = await this.ptz();
    const [vx, vy, vz] = [limitar(x), limitar(y), limitar(zoom)];
    if (!vx && !vy && !vz) return this.detener();
    const velocidad =
      (vx || vy ? `<tt:PanTilt x="${vx}" y="${vy}"/>` : "") + (vz ? `<tt:Zoom x="${vz}"/>` : "");
    await this.soap(
      url,
      `<tptz:ContinuousMove><tptz:ProfileToken>${perfil}</tptz:ProfileToken><tptz:Velocity>${velocidad}</tptz:Velocity>` +
        `<tptz:Timeout>PT${Math.max(1, Math.round(segundos))}S</tptz:Timeout></tptz:ContinuousMove>`,
    );
  }

  async detener(): Promise<void> {
    const { url, perfil } = await this.ptz();
    await this.soap(
      url,
      `<tptz:Stop><tptz:ProfileToken>${perfil}</tptz:ProfileToken><tptz:PanTilt>true</tptz:PanTilt><tptz:Zoom>true</tptz:Zoom></tptz:Stop>`,
    );
  }

  async presets(): Promise<Preset[]> {
    const { url, perfil } = await this.ptz();
    const xml = await this.soap(url, `<tptz:GetPresets><tptz:ProfileToken>${perfil}</tptz:ProfileToken></tptz:GetPresets>`);
    return elementos(xml, "Preset")
      .map((p) => ({ token: atributo(p.attrs, "token") ?? "", nombre: valorTag(p.contenido, "Name") }))
      .filter((p) => p.token);
  }

  async irAPreset(token: string): Promise<void> {
    const { url, perfil } = await this.ptz();
    await this.soap(
      url,
      `<tptz:GotoPreset><tptz:ProfileToken>${perfil}</tptz:ProfileToken><tptz:PresetToken>${escaparXml(token)}</tptz:PresetToken></tptz:GotoPreset>`,
    );
  }

  /** Guarda la posición actual con ese nombre. Con `token` pisa una que ya existía. Devuelve el token. */
  async guardarPreset(nombre: string, token?: string): Promise<string> {
    const { url, perfil } = await this.ptz();
    const xml = await this.soap(
      url,
      `<tptz:SetPreset><tptz:ProfileToken>${perfil}</tptz:ProfileToken><tptz:PresetName>${escaparXml(nombre)}</tptz:PresetName>` +
        (token ? `<tptz:PresetToken>${escaparXml(token)}</tptz:PresetToken>` : "") +
        "</tptz:SetPreset>",
    );
    return valorTag(xml, "PresetToken") ?? token ?? "";
  }
}
