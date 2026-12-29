import crypto from "crypto";
import { config } from "./config";

/**
 * Almacenamiento en la nube (Backblaze B2, por su API compatible con S3). Solo lo necesario: guardar, leer y borrar.
 * El bucket es privado: la clave la tiene solo el servidor.
 */
export class ErrorNube extends Error {
  constructor(
    mensaje: string,
    public status?: number,
  ) {
    super(mensaje);
  }
}

const TIEMPO_SUBIDA_MS = 120_000;
const TIEMPO_CORTO_MS = 20_000;
const INTENTOS = 3;

export function nubeConfigurada(): boolean {
  return !!(config.B2_ENDPOINT && config.B2_BUCKET && config.B2_KEY_ID && config.B2_APP_KEY);
}

const sha256 = (d: string | Buffer) => crypto.createHash("sha256").update(d).digest("hex");
const hmac = (clave: string | Buffer, d: string) => crypto.createHmac("sha256", clave).update(d).digest();
const codificar = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface DatosFirma {
  metodo: string;
  host: string;
  /** Ruta y consulta ya codificadas */
  ruta: string;
  consulta: string;
  hashCuerpo: string;
  region: string;
  claveId: string;
  clave: string;
  ahora: Date;
}

/** Cabeceras firmadas (AWS Signature V4). */
export function firmar(d: DatosFirma): Record<string, string> {
  const fecha = d.ahora.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const dia = fecha.slice(0, 8);
  const firmadas = "host;x-amz-content-sha256;x-amz-date";
  const pedido = [
    d.metodo,
    d.ruta,
    d.consulta,
    `host:${d.host}`,
    `x-amz-content-sha256:${d.hashCuerpo}`,
    `x-amz-date:${fecha}`,
    "",
    firmadas,
    d.hashCuerpo,
  ].join("\n");
  const alcance = `${dia}/${d.region}/s3/aws4_request`;
  const aFirmar = ["AWS4-HMAC-SHA256", fecha, alcance, sha256(pedido)].join("\n");
  const claveFirma = ["s3", "aws4_request"].reduce((k, x) => hmac(k, x), hmac(hmac(`AWS4${d.clave}`, dia), d.region));
  return {
    "x-amz-content-sha256": d.hashCuerpo,
    "x-amz-date": fecha,
    Authorization: `AWS4-HMAC-SHA256 Credential=${d.claveId}/${alcance}, SignedHeaders=${firmadas}, Signature=${hmac(claveFirma, aFirmar).toString("hex")}`,
  };
}

async function pedir(metodo: string, clave: string, o: { cuerpo?: Buffer; consulta?: string; senal: AbortSignal }): Promise<Response> {
  if (!nubeConfigurada()) throw new ErrorNube("La memoria externa no está configurada en el servidor");
  // Se puede cargar con o sin https:// adelante
  const base = new URL(/^https?:\/\//.test(config.B2_ENDPOINT!) ? config.B2_ENDPOINT! : `https://${config.B2_ENDPOINT}`);
  const ruta = `/${[config.B2_BUCKET!, ...clave.split("/")].map(codificar).join("/")}`;
  const consulta = o.consulta ?? "";
  const cabeceras = firmar({
    metodo,
    host: base.host,
    ruta,
    consulta,
    hashCuerpo: sha256(o.cuerpo ?? ""),
    // s3.us-west-004.backblazeb2.com → us-west-004
    region: /^s3\.([^.]+)\./.exec(base.host)?.[1] ?? "us-east-1",
    claveId: config.B2_KEY_ID!,
    clave: config.B2_APP_KEY!,
    ahora: new Date(),
  });
  let r: Response;
  try {
    r = await fetch(`${base.origin}${ruta}${consulta ? `?${consulta}` : ""}`, { method: metodo, headers: cabeceras, body: o.cuerpo, signal: o.senal });
  } catch {
    throw new ErrorNube("No se pudo conectar con la memoria externa");
  }
  if (r.ok) return r;
  const codigo = /<Code>([^<]+)</.exec(await r.text().catch(() => ""))?.[1];
  throw new ErrorNube(`La memoria externa respondió con un error (${r.status}${codigo ? ` ${codigo}` : ""})`, r.status);
}

/** Fallas pasajeras: sin conexión, demasiados pedidos o error del otro lado (Backblaze pide reintentar los 503). */
const pasajero = (e: unknown) => e instanceof ErrorNube && (e.status === undefined || e.status === 408 || e.status === 429 || e.status >= 500);

async function conReintentos<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= INTENTOS || !nubeConfigurada() || !pasajero(err)) throw err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
}

/** Guarda un archivo. Devuelve su versión: hace falta para borrarlo del todo. */
export function guardarEnNube(clave: string, datos: Buffer): Promise<string | null> {
  return conReintentos(async () => {
    const r = await pedir("PUT", clave, { cuerpo: datos, senal: AbortSignal.timeout(TIEMPO_SUBIDA_MS) });
    await r.arrayBuffer();
    return r.headers.get("x-amz-version-id");
  });
}

/** Lee un archivo a medida que llega. `senal` corta la descarga. */
export async function* leerDeNube(clave: string, senal: AbortSignal): AsyncGenerator<Buffer> {
  const r = await pedir("GET", clave, { senal });
  if (!r.body) return;
  try {
    for await (const d of r.body as unknown as AsyncIterable<Uint8Array>) yield Buffer.from(d.buffer, d.byteOffset, d.byteLength);
  } catch {
    throw new ErrorNube("Se cortó la conexión con la memoria externa");
  }
}

/** Borra un archivo del todo (con su versión). Si ya no estaba, no es un error. */
export function borrarDeNube(clave: string, version: string | null): Promise<void> {
  return conReintentos(async () => {
    try {
      const r = await pedir("DELETE", clave, {
        consulta: version ? `versionId=${codificar(version)}` : "",
        senal: AbortSignal.timeout(TIEMPO_CORTO_MS),
      });
      await r.arrayBuffer();
    } catch (err) {
      if (!(err instanceof ErrorNube) || err.status !== 404) throw err;
    }
  });
}

/** Guarda, lee y borra un archivo chico: comprueba el bucket y los permisos de la clave. */
export async function probarNube(): Promise<{ ok: boolean; mensaje: string }> {
  if (!nubeConfigurada()) return { ok: false, mensaje: "Faltan las variables de Backblaze en el servidor" };
  const clave = `prueba/${crypto.randomUUID()}.txt`;
  const datos = Buffer.from("GuardiEl");
  try {
    const version = await guardarEnNube(clave, datos);
    const partes: Buffer[] = [];
    for await (const d of leerDeNube(clave, AbortSignal.timeout(TIEMPO_CORTO_MS))) partes.push(d);
    await borrarDeNube(clave, version);
    return Buffer.concat(partes).equals(datos)
      ? { ok: true, mensaje: "Backblaze responde: se pudo guardar, leer y borrar" }
      : { ok: false, mensaje: "Backblaze devolvió algo distinto a lo que se guardó" };
  } catch (err) {
    const status = err instanceof ErrorNube ? err.status : undefined;
    const pista = status === 401 || status === 403 ? ": revisá la clave y que tenga permiso Read and Write en ese bucket" : status === 404 ? ": revisá el nombre del bucket" : "";
    return { ok: false, mensaje: `${err instanceof Error ? err.message : "Error con Backblaze"}${pista}` };
  }
}
