/**
 * Arma video fMP4 (el formato que reproduce el celular) a partir de cuadros H.264, sin recomprimir ni usar ffmpeg:
 * solo se cambia el "envoltorio", así que casi no usa procesador. Solo imagen, sin sonido.
 */

export const ESCALA = 90_000; // unidades de tiempo por segundo

export interface CuadroMp4 {
  /** Datos con el largo adelante de cada unidad (formato AVCC) */
  datos: Buffer;
  duracion: number;
  clave: boolean;
}

/** Separa las unidades (NAL) de un cuadro H.264 con códigos de inicio 00 00 01 / 00 00 00 01. */
export function separarNal(b: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let ini = -1;
  let i = 0;
  while (i + 2 < b.length) {
    if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) {
      if (ini >= 0) out.push(b.subarray(ini, i > ini && b[i - 1] === 0 ? i - 1 : i));
      ini = i + 3;
      i += 3;
    } else i++;
  }
  if (ini >= 0) out.push(b.subarray(ini));
  return out.filter((n) => n.length > 0);
}

export const tipoNal = (n: Buffer) => n[0] & 0x1f;

/** Une las unidades con su largo adelante (4 bytes), como las pide el MP4. */
export function aAvcc(nals: Buffer[]): Buffer {
  return Buffer.concat(
    nals.flatMap((n) => {
      const largo = Buffer.alloc(4);
      largo.writeUInt32BE(n.length);
      return [largo, n];
    }),
  );
}

export const codecDe = (sps: Buffer) => `avc1.${sps.subarray(1, 4).toString("hex").toUpperCase()}`;

const u8 = (...n: number[]) => Buffer.from(n);
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const u32 = (...n: number[]) => {
  const b = Buffer.alloc(4 * n.length);
  n.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};
const caja = (tipo: string, ...partes: Buffer[]) => {
  const cuerpo = Buffer.concat(partes);
  return Buffer.concat([u32(cuerpo.length + 8), Buffer.from(tipo, "latin1"), cuerpo]);
};

const MATRIZ = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

interface DatosVideo {
  ancho: number;
  alto: number;
  sps: Buffer;
  pps: Buffer;
}

/** La descripción del video. `tablas` = dónde está cada cuadro (vacías si va en pedazos). */
function descripcion(o: DatosVideo, tablas: Buffer[], duracion: number, extra: Buffer[] = []): Buffer {
  const avcC = caja("avcC", u8(1, o.sps[1], o.sps[2], o.sps[3], 0xff, 0xe1), u16(o.sps.length), o.sps, u8(1), u16(o.pps.length), o.pps);
  const avc1 = caja(
    "avc1",
    Buffer.alloc(6),
    u16(1),
    Buffer.alloc(16),
    u16(o.ancho),
    u16(o.alto),
    u32(0x480000, 0x480000, 0),
    u16(1),
    Buffer.alloc(32),
    u16(0x18),
    u16(0xffff),
    avcC,
  );
  const stbl = caja("stbl", caja("stsd", u32(0, 1), avc1), ...tablas);
  const minf = caja("minf", caja("vmhd", u32(1, 0, 0)), caja("dinf", caja("dref", u32(0, 1), caja("url ", u32(1)))), stbl);
  const mdia = caja(
    "mdia",
    caja("mdhd", u32(0, 0, 0, ESCALA, duracion), u16(0x55c4), u16(0)),
    caja("hdlr", u32(0, 0), Buffer.from("vide", "latin1"), u32(0, 0, 0), Buffer.from("video\0", "latin1")),
    minf,
  );
  const tkhd = caja("tkhd", u32(3, 0, 0, 1, 0, duracion, 0, 0, 0, 0), MATRIZ, u32(o.ancho * 65536, o.alto * 65536));
  const mvhd = caja("mvhd", u32(0, 0, 0, ESCALA, duracion, 0x10000), u16(0x100), Buffer.alloc(10), MATRIZ, Buffer.alloc(24), u32(2));
  return caja("moov", mvhd, caja("trak", tkhd, mdia), ...extra);
}

/** Encabezado del video en vivo o en pedazos: va una vez, antes de los pedazos. */
export function segmentoInicial(o: DatosVideo): Buffer {
  const tablas = [caja("stts", u32(0, 0)), caja("stsc", u32(0, 0)), caja("stsz", u32(0, 0, 0)), caja("stco", u32(0, 0))];
  return Buffer.concat([
    caja("ftyp", Buffer.from("iso5", "latin1"), u32(512), Buffer.from("iso5iso6mp41", "latin1")),
    descripcion(o, tablas, 0, [caja("mvex", caja("trex", u32(0, 1, 1, 0, 0, 0)))]),
  ]);
}

/**
 * Principio de un archivo MP4 común (el que se abre en la galería o se manda por WhatsApp). Después van los cuadros,
 * uno atrás del otro, en el mismo orden que `cuadros`.
 */
export function encabezadoArchivo(o: DatosVideo, cuadros: { largo: number; duracion: number; clave: boolean }[]): Buffer {
  const ftyp = caja("ftyp", Buffer.from("isom", "latin1"), u32(512), Buffer.from("isomiso2avc1mp41", "latin1"));
  const tiempos: number[] = [];
  for (const c of cuadros) {
    if (tiempos.length && tiempos[tiempos.length - 1] === c.duracion) tiempos[tiempos.length - 2]++;
    else tiempos.push(1, c.duracion);
  }
  const claves = cuadros.flatMap((c, i) => (c.clave ? [i + 1] : []));
  const largo = cuadros.reduce((n, c) => n + c.largo, 0);
  const duracion = cuadros.reduce((n, c) => n + c.duracion, 0);
  const armar = (inicio: number) =>
    descripcion(
      o,
      [
        caja("stts", u32(0, tiempos.length / 2, ...tiempos)),
        caja("stss", u32(0, claves.length, ...claves)),
        caja("stsc", u32(0, 1, 1, cuadros.length, 1)),
        caja("stsz", u32(0, 0, cuadros.length, ...cuadros.map((c) => c.largo))),
        caja("stco", u32(0, 1, inicio)),
      ],
      duracion,
    );
  const inicio = ftyp.length + armar(0).length + 8;
  return Buffer.concat([ftyp, armar(inicio), u32(largo + 8), Buffer.from("mdat", "latin1")]);
}

/** Un pedazo de video. `inicio` = momento del primer cuadro, en unidades de ESCALA. */
export function pedazo(numero: number, inicio: number, cuadros: CuadroMp4[]): Buffer {
  const armar = (desplazamiento: number) => {
    const muestras = Buffer.concat(cuadros.map((c) => u32(c.duracion, c.datos.length, c.clave ? 0x02000000 : 0x01010000)));
    return caja(
      "moof",
      caja("mfhd", u32(0, numero)),
      caja(
        "traf",
        caja("tfhd", u32(0x020000, 1)),
        caja("tfdt", u32(0x01000000, Math.floor(inicio / 2 ** 32), inicio % 2 ** 32)),
        // 0x701: trae dónde empiezan los datos y, por cuadro, duración + tamaño + si es completo
        caja("trun", u32(0x000701, cuadros.length, desplazamiento), muestras),
      ),
    );
  };
  const largoMoof = armar(0).length;
  return Buffer.concat([armar(largoMoof + 8), caja("mdat", ...cuadros.map((c) => c.datos))]);
}
