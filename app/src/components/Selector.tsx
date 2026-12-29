import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Dialog, Icon, Portal, Text, TouchableRipple, useTheme } from "react-native-paper";

export interface OpcionSelector<T extends string | number> {
  valor: T;
  texto: string;
  /** Se ve en gris y no se puede elegir. `nota` explica por qué (ej. "Próximamente") */
  deshabilitada?: boolean;
  nota?: string;
}

/** Caja con forma de campo que abre algo al tocarla (una lista, un calendario...). */
export function CajaSelector({
  etiqueta,
  texto,
  icono = "menu-down",
  onPress,
  style,
}: {
  etiqueta: string;
  texto: string;
  icono?: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const tema = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${etiqueta}: ${texto}`}
      style={[estilos.caja, { borderColor: tema.colors.outline, backgroundColor: tema.colors.surface, borderRadius: tema.roundness * 2 }, style]}
    >
      <View style={{ flex: 1 }}>
        <Text variant="labelSmall" style={{ color: tema.colors.onSurfaceVariant }}>
          {etiqueta}
        </Text>
        <Text variant="bodyLarge" numberOfLines={1}>
          {texto}
        </Text>
      </View>
      <Icon source={icono} size={22} color={tema.colors.onSurfaceVariant} />
    </Pressable>
  );
}

/** Lista desplegable para elegir una opción. */
export function Selector<T extends string | number>({
  etiqueta,
  valor,
  opciones,
  alCambiar,
  style,
}: {
  etiqueta: string;
  valor: T;
  opciones: OpcionSelector<T>[];
  alCambiar: (v: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const tema = useTheme();
  const [abierto, setAbierto] = useState(false);
  return (
    <>
      <CajaSelector etiqueta={etiqueta} texto={opciones.find((o) => o.valor === valor)?.texto ?? "Elegir"} onPress={() => setAbierto(true)} style={style} />
      <Portal>
        <Dialog visible={abierto} onDismiss={() => setAbierto(false)} style={{ maxHeight: "75%" }}>
          <Dialog.Title>{etiqueta}</Dialog.Title>
          <Dialog.ScrollArea style={{ paddingHorizontal: 0 }}>
            <ScrollView>
              {opciones.map((o) => (
                <TouchableRipple
                  key={o.valor}
                  disabled={o.deshabilitada}
                  accessibilityState={{ selected: o.valor === valor, disabled: o.deshabilitada }}
                  onPress={() => {
                    alCambiar(o.valor);
                    setAbierto(false);
                  }}
                >
                  <View style={[estilos.opcion, o.deshabilitada ? { opacity: 0.5 } : null]}>
                    <Icon
                      source={o.valor === valor ? "radiobox-marked" : "radiobox-blank"}
                      size={22}
                      color={o.valor === valor ? tema.colors.primary : tema.colors.onSurfaceVariant}
                    />
                    <Text variant="bodyLarge" style={{ flex: 1 }}>
                      {o.texto}
                    </Text>
                    {o.nota ? <Text variant="labelMedium">{o.nota}</Text> : null}
                  </View>
                </TouchableRipple>
              ))}
            </ScrollView>
          </Dialog.ScrollArea>
        </Dialog>
      </Portal>
    </>
  );
}

const estilos = StyleSheet.create({
  caja: { flexDirection: "row", alignItems: "center", borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, minHeight: 56 },
  opcion: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 24, paddingVertical: 14 },
});
