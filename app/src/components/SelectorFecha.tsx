import { useState } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Button, Dialog, IconButton, Portal, Text, useTheme } from "react-native-paper";
import { fechaLarga, MESES } from "@/utils/grabaciones";
import { CajaSelector } from "./Selector";

const dos = (n: number) => String(n).padStart(2, "0");

/** Elegir un día en un calendario. Las fechas son texto "AAAA-MM-DD". */
export function SelectorFecha({
  etiqueta,
  valor,
  minima,
  maxima,
  alCambiar,
  alVerMes,
  marcados,
  leyenda,
  style,
}: {
  etiqueta: string;
  valor: string;
  minima: string;
  maxima: string;
  alCambiar: (fecha: string) => void;
  /** Se abrió el calendario o se cambió de mes ("AAAA-MM"): sirve para buscar qué días marcar */
  alVerMes?: (mes: string) => void;
  /** Días con un punto de color */
  marcados?: string[];
  /** Texto debajo del calendario; con `punto` se muestra al lado del punto de color */
  leyenda?: { texto: string; punto?: boolean };
  style?: StyleProp<ViewStyle>;
}) {
  const tema = useTheme();
  const [abierto, setAbierto] = useState(false);
  const [mes, setMes] = useState(valor.slice(0, 7));
  const [anio, numMes] = mes.split("-").map(Number);
  const dias = new Date(Date.UTC(anio, numMes, 0)).getUTCDate();
  // La semana empieza el lunes
  const huecos = (new Date(Date.UTC(anio, numMes - 1, 1)).getUTCDay() + 6) % 7;
  const verMes = (m: string) => {
    setMes(m);
    alVerMes?.(m);
  };
  const mover = (n: number) => {
    const d = new Date(Date.UTC(anio, numMes - 1 + n, 1));
    verMes(`${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}`);
  };

  return (
    <>
      <CajaSelector
        etiqueta={etiqueta}
        texto={fechaLarga(valor)}
        icono="calendar"
        style={style}
        onPress={() => {
          verMes(valor.slice(0, 7));
          setAbierto(true);
        }}
      />
      <Portal>
        <Dialog visible={abierto} onDismiss={() => setAbierto(false)}>
          <Dialog.Content>
            <View style={estilos.mes}>
              <IconButton icon="chevron-left" disabled={mes <= minima.slice(0, 7)} onPress={() => mover(-1)} accessibilityLabel="Mes anterior" />
              <Text variant="titleMedium" style={{ flex: 1, textAlign: "center" }}>
                {MESES[numMes - 1]} {anio}
              </Text>
              <IconButton icon="chevron-right" disabled={mes >= maxima.slice(0, 7)} onPress={() => mover(1)} accessibilityLabel="Mes siguiente" />
            </View>
            <View style={estilos.grilla}>
              {["L", "M", "M", "J", "V", "S", "D"].map((d, i) => (
                <View key={`${d}${i}`} style={estilos.celda}>
                  <Text variant="labelMedium" style={{ color: tema.colors.onSurfaceVariant }}>
                    {d}
                  </Text>
                </View>
              ))}
              {Array.from({ length: huecos }, (_, i) => (
                <View key={`h${i}`} style={estilos.celda} />
              ))}
              {Array.from({ length: dias }, (_, i) => {
                const fecha = `${mes}-${dos(i + 1)}`;
                const apagado = fecha < minima || fecha > maxima;
                const elegido = fecha === valor;
                const marcado = marcados?.includes(fecha) ?? false;
                return (
                  <Pressable
                    key={fecha}
                    disabled={apagado}
                    style={estilos.celda}
                    accessibilityRole="button"
                    accessibilityLabel={fechaLarga(fecha) + (marcado ? ", con grabaciones" : "")}
                    accessibilityState={{ selected: elegido, disabled: apagado }}
                    onPress={() => {
                      alCambiar(fecha);
                      setAbierto(false);
                    }}
                  >
                    <View style={[estilos.dia, elegido ? { backgroundColor: tema.colors.primary } : null]}>
                      <Text style={{ color: elegido ? tema.colors.onPrimary : tema.colors.onSurface, opacity: apagado ? 0.35 : 1 }}>{i + 1}</Text>
                      {marcado ? <View style={[estilos.punto, estilos.puntoDia]} /> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
            {leyenda ? (
              <View style={estilos.leyenda}>
                {leyenda.punto ? <View style={estilos.punto} /> : null}
                <Text variant="bodySmall">{leyenda.texto}</Text>
              </View>
            ) : null}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setAbierto(false)}>Cancelar</Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </>
  );
}

const estilos = StyleSheet.create({
  mes: { flexDirection: "row", alignItems: "center" },
  grilla: { flexDirection: "row", flexWrap: "wrap" },
  celda: { width: `${100 / 7}%`, height: 42, alignItems: "center", justifyContent: "center" },
  punto: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#22C55E" },
  puntoDia: { position: "absolute", bottom: 3 },
  leyenda: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 8, minHeight: 20 },
  dia: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
