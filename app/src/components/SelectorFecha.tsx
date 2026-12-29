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
  style,
}: {
  etiqueta: string;
  valor: string;
  minima: string;
  maxima: string;
  alCambiar: (fecha: string) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const tema = useTheme();
  const [abierto, setAbierto] = useState(false);
  const [mes, setMes] = useState(valor.slice(0, 7));
  const [anio, numMes] = mes.split("-").map(Number);
  const dias = new Date(Date.UTC(anio, numMes, 0)).getUTCDate();
  // La semana empieza el lunes
  const huecos = (new Date(Date.UTC(anio, numMes - 1, 1)).getUTCDay() + 6) % 7;
  const mover = (n: number) => {
    const d = new Date(Date.UTC(anio, numMes - 1 + n, 1));
    setMes(`${d.getUTCFullYear()}-${dos(d.getUTCMonth() + 1)}`);
  };

  return (
    <>
      <CajaSelector
        etiqueta={etiqueta}
        texto={fechaLarga(valor)}
        icono="calendar"
        style={style}
        onPress={() => {
          setMes(valor.slice(0, 7));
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
                return (
                  <Pressable
                    key={fecha}
                    disabled={apagado}
                    style={estilos.celda}
                    accessibilityRole="button"
                    accessibilityLabel={fechaLarga(fecha)}
                    accessibilityState={{ selected: elegido, disabled: apagado }}
                    onPress={() => {
                      alCambiar(fecha);
                      setAbierto(false);
                    }}
                  >
                    <View style={[estilos.dia, elegido ? { backgroundColor: tema.colors.primary } : null]}>
                      <Text style={{ color: elegido ? tema.colors.onPrimary : tema.colors.onSurface, opacity: apagado ? 0.35 : 1 }}>{i + 1}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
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
  dia: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
