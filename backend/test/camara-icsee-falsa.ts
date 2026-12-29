import net from "net";
import { armarPaquete, leerPaquetes } from "../src/modules/camaras/dvrip";
import { aMs, aTexto } from "../src/modules/camaras/grabaciones";

/** Cámara ICSee de mentira con tarjeta SD: lista archivos y los reproduce (puerto 34567 de verdad: TCP local). */
export interface ArchivoFalso {
  desde: string;
  hasta: string;
}

/** Un cuadro completo en el formato de Xiongmai (cabecera de 16 bytes con fecha, fps y tamaño). */
export function cuadroCompleto(datos: Buffer, momento: string, fps = 10, ancho = 640, alto = 360): Buffer {
  const d = new Date(aMs(momento));
  const cab = Buffer.alloc(16);
  cab.writeUInt32BE(0x1fc, 0);
  cab.set([2, fps, ancho / 8, alto / 8], 4);
  const fecha =
    ((d.getUTCFullYear() - 2000) * 2 ** 26 + (((d.getUTCMonth() + 1) << 22) | (d.getUTCDate() << 17) | (d.getUTCHours() << 12) | (d.getUTCMinutes() << 6) | d.getUTCSeconds())) >>> 0;
  cab.writeUInt32LE(fecha, 8);
  cab.writeUInt32LE(datos.length, 12);
  return Buffer.concat([cab, datos]);
}

export function cuadroParcial(datos: Buffer): Buffer {
  const cab = Buffer.alloc(8);
  cab.writeUInt32BE(0x1fd, 0);
  cab.writeUInt32LE(datos.length, 4);
  return Buffer.concat([cab, datos]);
}

export function cuadroSonido(): Buffer {
  const cab = Buffer.alloc(8);
  cab.writeUInt32BE(0x1fa, 0);
  cab.writeUInt16LE(40, 6);
  return Buffer.concat([cab, Buffer.alloc(40, 0x55)]);
}

const nombreDe = (a: ArchivoFalso) => `/idea0/${a.desde.slice(0, 10)}/001/${a.desde.slice(11).replace(/:/g, ".")}-${a.hasta.slice(11).replace(/:/g, ".")}[M].h264`;

export async function crearCamaraFalsa(o: {
  archivos: ArchivoFalso[];
  /** Video de un segundo, ya con el formato de la cámara */
  segundo: (momento: string) => Buffer;
  sinTarjeta?: boolean;
  /** Cuánto adelanta el reloj de la cámara (ms) respecto del real */
  adelantoMs?: number;
  /** Milisegundos entre segundo y segundo de video */
  ritmoMs?: number;
}) {
  const abiertas = new Set<net.Socket>();
  const estado = { vaciados: 0, reproducciones: [] as { archivo: string; desde: string }[], conexiones: 0, enviados: 0 };
  const servidor = net.createServer((s) => {
    abiertas.add(s);
    estado.conexiones++;
    let resto: Buffer = Buffer.alloc(0);
    let reloj: NodeJS.Timeout | null = null;
    s.on("error", () => {});
    s.on("close", () => {
      abiertas.delete(s);
      if (reloj) clearInterval(reloj);
    });
    const responder = (codigo: number, datos: object) => s.write(armarPaquete(7, 0, codigo + 1, { SessionID: "0x00000007", ...datos }));
    const video = (datos: Buffer) => {
      const cab = Buffer.alloc(20);
      cab.writeUInt8(0xff, 0);
      cab.writeUInt32LE(7, 4);
      cab.writeUInt16LE(1422, 14);
      cab.writeUInt32LE(datos.length, 16);
      return s.write(Buffer.concat([cab, datos]));
    };
    s.on("data", (d) => {
      const r = leerPaquetes(Buffer.concat([resto, d]));
      resto = r.resto;
      for (const { codigo, datos } of r.paquetes) {
        if (codigo === 1000) responder(codigo, { Ret: 100, AliveInterval: 30 });
        else if (codigo === 1020) {
          const particion = (tipo: number, total: string) => ({
            DirverType: tipo,
            TotalSpace: total,
            RemainSpace: "0x00000400",
            OldStartTime: o.archivos[0]?.desde ?? "2000-00-00 00:00:00",
            NewStartTime: o.archivos[0]?.desde ?? "2000-00-00 00:00:00",
          });
          responder(codigo, { Ret: 100, Name: "StorageInfo", StorageInfo: o.sinTarjeta ? null : [{ Partition: [particion(0, "0x0000e3c9"), particion(4, "0x00000405")] }] });
        } else if (codigo === 1440) {
          const q = datos!.OPFileQuery as { BeginTime: string; EndTime: string };
          const lista = o.archivos.filter((a) => a.hasta > q.BeginTime && a.desde <= q.EndTime).slice(0, 64);
          if (!lista.length) responder(codigo, { Ret: 119, Name: "OPFileQuery" });
          else responder(codigo, { Ret: 100, Name: "OPFileQuery", OPFileQuery: lista.map((a) => ({ FileName: nombreDe(a), BeginTime: a.desde, EndTime: a.hasta, FileLength: "0x00000100" })) });
        } else if (codigo === 1460) {
          const p = datos!.OPStorageManager as { Action: string; Type: string };
          if (p.Action === "Clear" && p.Type === "Data") {
            o.archivos.splice(0);
            estado.vaciados++;
          }
          responder(codigo, { Ret: 100, Name: "OPStorageManager" });
        } else if (codigo === 1452) responder(codigo, { Ret: 100, OPTimeQuery: aTexto(Date.now() + (o.adelantoMs ?? 0)) });
        else if (codigo === 1424) responder(codigo, { Ret: 100, Name: "OPPlayBack" });
        else if (codigo === 1420) {
          const p = datos!.OPPlayBack as { Parameter: { FileName: string }; StartTime: string; EndTime: string };
          estado.reproducciones.push({ archivo: p.Parameter.FileName, desde: p.StartTime });
          let t = aMs(p.StartTime);
          let lleno = false;
          s.on("drain", () => (lleno = false));
          reloj = setInterval(() => {
            if (lleno) return; // la app está en pausa: se espera
            if (t >= aMs(p.EndTime)) {
              clearInterval(reloj!);
              video(Buffer.alloc(0));
              return;
            }
            const trozo = o.segundo(aTexto(t));
            // En dos paquetes: los cuadros llegan partidos, como en la cámara real
            const mitad = Math.floor(trozo.length / 2);
            video(trozo.subarray(0, mitad));
            lleno = !video(trozo.subarray(mitad));
            estado.enviados++;
            t += 1000;
          }, o.ritmoMs ?? 1);
        }
      }
    });
  });
  await new Promise<void>((r) => servidor.listen(0, "127.0.0.1", r));
  return {
    puerto: (servidor.address() as net.AddressInfo).port,
    estado,
    cortar: () => abiertas.forEach((s) => s.destroy()),
    cerrar: () => {
      abiertas.forEach((s) => s.destroy());
      servidor.close();
    },
  };
}
