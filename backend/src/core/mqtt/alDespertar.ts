import { Comando, enviarComando } from "./comandos";

/**
 * Comandos para una placa que está durmiendo (WiFi apagado): se guardan y se mandan apenas se despierta, antes de
 * darle permiso para volver a dormir. Uno por placa: el último reemplaza al anterior.
 */
const VENCE_MS = 10 * 60_000;
const pendientes = new Map<string, { cmd: Comando; hasta: number; alHacerlo?: () => Promise<unknown> }>();

export function mandarAlDespertar(deviceId: string, cmd: Comando, alHacerlo?: () => Promise<unknown>) {
  pendientes.set(deviceId, { cmd, hasta: Date.now() + VENCE_MS, alHacerlo });
}

/** La placa se conectó: manda lo que quedó pendiente. */
export async function despertoPlaca(deviceId: string) {
  const p = pendientes.get(deviceId);
  if (!p) return;
  pendientes.delete(deviceId);
  if (Date.now() > p.hasta) return;
  const r = await enviarComando(deviceId, p.cmd);
  if (r?.ok) await p.alHacerlo?.();
}
