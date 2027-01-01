import { View } from "react-native";
import { Icon, List, Text } from "react-native-paper";
import type { DispositivoCasa } from "@/api/tipos";
import { barrasSenal, colorBateria, iconoBateria, textoBateria } from "@/utils/formato";
import { colores } from "@/tema";

/** Nombre del dispositivo o uno genérico si todavía no tiene. */
export const nombreDispositivo = (d: Pick<DispositivoCasa, "nombre">) => d.nombre?.trim() || "Dispositivo";

/** Cómo está el dispositivo, en pocas palabras. */
export function textoConexion(d: DispositivoCasa): string {
  if (d.armado === "FALLO") return "No se armó";
  if (d.armado === "PENDIENTE") return "Armando…";
  if (!d.online) return "Sin conexión";
  return d.durmiendo ? "Durmiendo" : "Conectado";
}

/** Una fila por dispositivo: nombre, puerta/ventana, conexión y batería. */
export function DispositivoFila({ d, alTocar }: { d: DispositivoCasa; alTocar?: () => void }) {
  const abierta = d.puertaAbierta === true;
  return (
    <List.Item
      title={nombreDispositivo(d)}
      description={`${d.puertaAbierta == null ? "Sin datos" : abierta ? "Abierta" : "Cerrada"} · ${textoConexion(d)}${d.excluido ? " · Fuera de la alarma" : ""}`}
      onPress={alTocar}
      left={(p) => (
        <List.Icon {...p} icon={abierta ? "door-open" : "door-closed"} color={!d.online || d.armado === "FALLO" ? colores.peligro : abierta ? colores.aviso : colores.ok} />
      )}
      right={() => (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {d.bateria != null && d.online ? (
            <>
              <Icon source={iconoBateria(d.bateria, d.cargando)} size={20} color={colorBateria(d.bateria, d.cargando)} />
              <Text variant="labelMedium">{d.cargando ? textoBateria(d.bateria, true) : `${d.bateria} %`}</Text>
            </>
          ) : d.online ? (
            <Icon source="power-plug" size={20} color={colores.ok} />
          ) : null}
          <Icon source={d.online && d.durmiendo ? "sleep" : d.online ? `wifi-strength-${barrasSenal(d.rssi)}` : "wifi-off"} size={20} color={d.online ? colores.ok : colores.peligro} />
        </View>
      )}
    />
  );
}

/** Texto corto del estado de las puertas: "Todo cerrado", "Abierta: Puerta trasera", "2 abiertas". */
export function resumenPuertas(dispositivos: DispositivoCasa[]): { texto: string; abierta: boolean } {
  const abiertas = dispositivos.filter((d) => d.puertaAbierta === true);
  if (abiertas.length === 0) return { texto: dispositivos.length > 1 ? "Todo cerrado" : "Cerrada", abierta: false };
  if (abiertas.length === 1) return { texto: dispositivos.length > 1 ? nombreDispositivo(abiertas[0]) : "Abierta", abierta: true };
  return { texto: `${abiertas.length} abiertas`, abierta: true };
}

/** Texto corto de la conexión: "Conectado", "3 conectados", "1 sin conexión". */
export function resumenConexion(dispositivos: DispositivoCasa[]): { texto: string; ok: boolean } {
  const caidos = dispositivos.filter((d) => !d.online).length;
  if (caidos === 0) return { texto: dispositivos.length > 1 ? `${dispositivos.length} conectados` : "Conectado", ok: true };
  return { texto: dispositivos.length > 1 ? `${caidos} sin conexión` : "Sin conexión", ok: false };
}
