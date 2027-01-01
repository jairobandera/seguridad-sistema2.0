import { prisma } from "../../core/prisma";

export interface Periodo {
  desde: number;
  hasta: number;
}

/** Cuándo estuvo armada la alarma de una casa entre dos momentos (ms), según los eventos de armar y desarmar. */
export async function periodosArmada(casaId: number, desde: number, hasta: number): Promise<Periodo[]> {
  const tipo = { in: ["ALARMA_ARMADA", "ALARMA_DESARMADA"] };
  const [previo, eventos, casa] = await Promise.all([
    prisma.evento.findFirst({ where: { casaId, tipo, fechaHora: { lt: new Date(desde) } }, orderBy: { fechaHora: "desc" }, select: { tipo: true } }),
    prisma.evento.findMany({
      where: { casaId, tipo, fechaHora: { gte: new Date(desde), lte: new Date(hasta) } },
      orderBy: { fechaHora: "asc" },
      select: { tipo: true, fechaHora: true },
    }),
    prisma.casa.findUnique({ where: { id: casaId }, select: { alarmaArmada: true } }),
  ]);
  // Cómo estaba al principio: lo dice el evento anterior. Si ya no hay (se limpian a los 90 días), el que sigue
  // o, si no cambió en todo este rato, cómo está ahora
  const primero =
    eventos[0] ??
    (previo
      ? null
      : await prisma.evento.findFirst({ where: { casaId, tipo, fechaHora: { gt: new Date(hasta) } }, orderBy: { fechaHora: "asc" }, select: { tipo: true } }));
  let armada = previo ? previo.tipo === "ALARMA_ARMADA" : primero ? primero.tipo === "ALARMA_DESARMADA" : !!casa?.alarmaArmada;
  let inicio = desde;
  const out: Periodo[] = [];
  for (const e of eventos) {
    const arma = e.tipo === "ALARMA_ARMADA";
    if (arma === armada) continue; // se cambió qué sensores quedan afuera, sin desarmar
    if (armada) out.push({ desde: inicio, hasta: e.fechaHora.getTime() });
    else inicio = e.fechaHora.getTime();
    armada = arma;
  }
  if (armada) out.push({ desde: inicio, hasta });
  return out;
}
