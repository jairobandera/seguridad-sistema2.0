import type { IncomingMessage } from "http";
import net from "net";

/** Quita el prefijo IPv4-mapeado ("::ffff:1.2.3.4" → "1.2.3.4"). */
export function normalizarIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const limpia = ip.trim().replace(/^::ffff:/i, "");
  return net.isIP(limpia) ? limpia : null;
}

/**
 * IPv4 pública (sirve para llegar a la casa por los puertos abiertos en el router).
 * Descarta las privadas, las de CGNAT (100.64/10: ahí no se pueden abrir puertos) y las IPv6
 * (los reenvíos de puertos del router son de IPv4).
 */
export function esIpv4Publica(ip: string | null | undefined): boolean {
  const n = normalizarIp(ip);
  if (!n || net.isIP(n) !== 4) return false;
  const [a, b] = n.split(".").map(Number);
  if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}

/**
 * IP de quien se conecta. Detrás del proxy del VPS (Coolify/Traefik) llega en X-Forwarded-For: se toma la
 * última, que es la que agregó nuestro proxy (las anteriores las puede inventar el cliente).
 */
export function ipDeConexion(req: IncomingMessage | undefined, remota?: string | null): string | null {
  const xff = req?.headers["x-forwarded-for"];
  const lista = (Array.isArray(xff) ? xff.join(",") : xff ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return normalizarIp(lista[lista.length - 1]) ?? normalizarIp(req?.socket?.remoteAddress) ?? normalizarIp(remota);
}
