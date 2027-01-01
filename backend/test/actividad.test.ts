import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

/** Qué se registra y qué se ve en la actividad, con una base de mentira (no toca ninguna base real). */
type Fila = { id: number; tipo: string; casaId: number; fechaHora: Date; alarmaArmada: boolean; severidad: string; valor: string | null };
const base = vi.hoisted(() => ({ casa: { id: 3, alarmaArmada: false, retardoEntradaSeg: 0 }, disp: {} as Record<string, unknown>, eventos: [] as Fila[], emitidos: [] as string[], pushes: 0 }));

vi.mock("../src/core/socket", () => ({ emitirCasa: (_c: number, n: string) => base.emitidos.push(n) }));
vi.mock("../src/core/notificaciones/push", () => ({ enviarPush: async () => void base.pushes++ }));
vi.mock("../src/core/notificaciones/sms", () => ({ enviarSms: async () => ({ ok: true }) }));
vi.mock("../src/modules/barrios/barrio.service", async (orig) => ({ ...(await orig<object>()), barrioConGuardiaDeCasa: async () => null, guardiasDeCasa: async () => [] }));
vi.mock("../src/core/prisma", () => {
  const cumple = (f: Record<string, unknown>, w: Record<string, unknown>): boolean =>
    Object.entries(w).every(([k, v]) => {
      if (k === "NOT") return !cumple(f, v as Record<string, unknown>);
      if (v === null || typeof v !== "object") return f[k] === v;
      const x = f[k] as never;
      return Object.entries(v).every(([op, y]) => (op === "in" ? (y as unknown[]).includes(x) : op === "lt" ? x < (y as never) : op === "lte" ? x <= (y as never) : x >= (y as never)));
    });
  const completo = (f: Fila) => ({ ...f, casa: null, dispositivo: null, usuario: null, estado: null });
  return {
    prisma: {
      usuario: { findUnique: async () => ({ activo: true, tokenVersion: 0, rol: "CLIENTE" }) },
      casaMiembro: { findUnique: async () => ({ rol: "DUENO" }), findMany: async () => [] },
      dispositivo: { updateMany: async () => ({ count: 1 }), update: async ({ data }: { data: object }) => Object.assign(base.disp, data) },
      casa: { findUnique: async () => ({ ...base.casa, dispositivos: [], camaras: [] }), findFirst: async () => ({ id: 3 }) },
      evento: {
        create: async ({ data }: { data: Fila }) => {
          const f = { ...data, id: base.eventos.length + 1 };
          base.eventos.push(f);
          return completo(f);
        },
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          base.eventos.filter((f) => cumple(f, where)).sort((a, b) => +b.fechaHora - +a.fechaHora)[0] ?? null,
        findMany: async ({ where, orderBy, take }: { where: Record<string, unknown>; orderBy: { id?: string }; take?: number }) =>
          base.eventos.filter((f) => cumple(f, where)).sort((a, b) => (orderBy.id ? b.id - a.id : +a.fechaHora - +b.fechaHora)).slice(0, take).map(completo),
      },
    },
  };
});

import { crearApp } from "../src/app";
import { firmarAcceso } from "../src/core/auth/tokens";
import { procesarEventoPuerta } from "../src/modules/alarma/alarma.service";

const hace = (min: number) => new Date(Date.now() - min * 60_000);
const anotar = (tipo: string, min: number, alarmaArmada: boolean) =>
  base.eventos.push({ id: base.eventos.length + 1, tipo, casaId: 3, fechaHora: hace(min), alarmaArmada, severidad: "INFO", valor: null });
const puerta = (abierta: boolean, min = 0) =>
  procesarEventoPuerta(base.disp as never, { abierta, ts: Math.floor(hace(min).getTime() / 1000) });

beforeEach(() => {
  base.casa.alarmaArmada = false;
  base.disp = { id: 1, casaId: 3, deviceId: "A", excluidoAlarma: false, puertaAbierta: null };
  base.eventos = [];
  base.emitidos = [];
  base.pushes = 0;
});

describe("registro de aberturas", () => {
  it("desarmada: no registra, pero el inicio se entera de que está abierta", async () => {
    anotar("ALARMA_DESARMADA", 60, false);
    expect(await puerta(true)).toBeNull();
    expect(base.eventos).toHaveLength(1);
    expect(base.disp.puertaAbierta).toBe(true);
    expect(base.emitidos).toEqual(["casa:estado"]);
    expect(base.pushes).toBe(0);
  });

  it("armada: registra y dispara la alarma igual que siempre", async () => {
    base.casa.alarmaArmada = true;
    anotar("ALARMA_ARMADA", 60, true);
    expect(await puerta(true)).toMatchObject({ tipo: "PUERTA_ABIERTA", severidad: "CRITICA", alarmaArmada: true });
    expect(base.pushes).toBe(1);
    expect(await puerta(false)).toMatchObject({ tipo: "PUERTA_CERRADA", severidad: "INFO" });
  });

  it("lo que llega tarde se registra según cómo estaba la alarma cuando pasó", async () => {
    anotar("ALARMA_ARMADA", 120, true);
    anotar("ALARMA_DESARMADA", 30, false);
    expect(await puerta(true, 60)).toMatchObject({ severidad: "INFO", valor: "registrado_sin_conexion" });
    expect(await puerta(true, 20)).toBeNull();
    // Se cortó internet unos minutos y la desarmaron antes de que llegue
    base.eventos = [];
    anotar("ALARMA_ARMADA", 120, true);
    anotar("ALARMA_DESARMADA", 2, false);
    expect(await puerta(true, 5)).toMatchObject({ tipo: "PUERTA_ABIERTA" });
    // Ahora está armada, pero cuando pasó no
    base.casa.alarmaArmada = true;
    base.eventos = [];
    anotar("ALARMA_DESARMADA", 120, false);
    anotar("ALARMA_ARMADA", 1, true);
    expect(await puerta(true, 60)).toBeNull();
    expect(base.pushes).toBe(0);
  });
});

it("la actividad no muestra aberturas ni conexiones con la alarma desarmada, tampoco las viejas", async () => {
  anotar("PUERTA_ABIERTA", 100, false);
  anotar("DISPOSITIVO_OFFLINE", 95, false);
  anotar("ALARMA_ARMADA", 90, true);
  anotar("PUERTA_ABIERTA", 80, true);
  anotar("DISPOSITIVO_ONLINE", 70, true);
  anotar("ALARMA_DESARMADA", 60, false);
  anotar("PUERTA_CERRADA", 50, false);
  anotar("BATERIA_BAJA", 40, false);
  const r = await request(crearApp()).get("/api/casas/3/eventos?limit=100").set({ Authorization: `Bearer ${firmarAcceso({ id: 1, rol: "CLIENTE", ver: 0 })}` });
  expect(r.body.items.map((x: Fila) => x.tipo)).toEqual(["BATERIA_BAJA", "ALARMA_DESARMADA", "DISPOSITIVO_ONLINE", "PUERTA_ABIERTA", "ALARMA_ARMADA"]);
});
