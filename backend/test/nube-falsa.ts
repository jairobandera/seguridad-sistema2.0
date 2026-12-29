import http from "http";
import { AddressInfo } from "net";
import { firmar } from "../src/core/nube";

/** Backblaze de mentira: guarda en memoria y revisa la firma de cada pedido. */
export async function crearNubeFalsa(o: { claveId: string; clave: string; bucket: string }) {
  const archivos = new Map<string, { datos: Buffer; version: string }>();
  const estado = { pedidos: [] as string[], fallarProximos: 0, versiones: 0 };
  const servidor = http.createServer((q, r) => {
    const partes: Buffer[] = [];
    q.on("data", (d: Buffer) => partes.push(d));
    q.on("end", () => {
      const [ruta, consulta = ""] = q.url!.split("?");
      estado.pedidos.push(`${q.method} ${q.url}`);
      const error = (status: number, codigo: string) => r.writeHead(status).end(`<Error><Code>${codigo}</Code></Error>`);
      if (estado.fallarProximos > 0) {
        estado.fallarProximos--;
        return error(503, "ServiceUnavailable");
      }
      const fecha = String(q.headers["x-amz-date"]);
      const esperada = firmar({
        metodo: q.method!,
        host: q.headers.host!,
        ruta,
        consulta,
        hashCuerpo: String(q.headers["x-amz-content-sha256"]),
        region: "us-east-1",
        claveId: o.claveId,
        clave: o.clave,
        ahora: new Date(fecha.replace(/(....)(..)(..)T(..)(..)(..)Z/, "$1-$2-$3T$4:$5:$6Z")),
      });
      if (q.headers.authorization !== esperada.Authorization) return error(403, "SignatureDoesNotMatch");
      if (!ruta.startsWith(`/${o.bucket}/`)) return error(404, "NoSuchBucket");
      const clave = ruta.slice(o.bucket.length + 2);
      const a = archivos.get(clave);
      if (q.method === "PUT") {
        const version = `v${++estado.versiones}`;
        archivos.set(clave, { datos: Buffer.concat(partes), version });
        return r.writeHead(200, { "x-amz-version-id": version }).end();
      }
      if (!a) return error(404, "NoSuchKey");
      if (q.method === "GET") return r.writeHead(200).end(a.datos);
      if (consulta === `versionId=${a.version}`) archivos.delete(clave);
      r.writeHead(204).end();
    });
  });
  await new Promise<void>((x) => servidor.listen(0, "127.0.0.1", x));
  return { direccion: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, archivos, estado, cerrar: () => servidor.close() };
}
