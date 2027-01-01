import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Icon, IconButton, Text, useTheme } from "react-native-paper";
import { DialogoDeteccion } from "@/components/camaras/FotoDeteccion";
import { useSesion } from "@/store/sesion";
import type { Evento } from "@/api/tipos";
import { colorSeveridad, direccion, fechaCorta, textoEstadoAtencion, textoEvento } from "@/utils/formato";

interface Props {
  evento: Evento;
  mostrarCasa?: boolean;
}

function EventoItemBase({ evento, mostrarCasa }: Props) {
  const tema = useTheme();
  const [verFoto, setVerFoto] = useState(false);
  // La guardia ve las cámaras desde la ficha de la casa, si el admin lo habilitó
  const esCliente = useSesion((s) => s.usuario?.rol === "CLIENTE");
  const { titulo, icono } = textoEvento(evento);
  // Colores en hex: se les agrega transparencia para el fondo del ícono
  const color = colorSeveridad[evento.severidad];
  return (
    <View style={estilos.fila}>
      <View style={[estilos.icono, { backgroundColor: color + "22" }]}>
        <Icon source={icono} size={22} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="bodyLarge" style={{ color: evento.severidad === "CRITICA" ? color : tema.colors.onSurface, fontWeight: evento.severidad === "INFO" ? "400" : "600" }}>
          {titulo}
        </Text>
        <Text variant="bodySmall" style={{ color: tema.colors.onSurfaceVariant }}>
          {fechaCorta(evento.fechaHora)}
          {mostrarCasa && evento.casa ? ` · ${direccion(evento.casa)}` : ""}
          {evento.estado ? ` · ${textoEstadoAtencion[evento.estado.estado]}${evento.estado.guardia ? ` (${evento.estado.guardia.nombre})` : ""}` : ""}
        </Text>
      </View>
      {evento.tieneFoto && esCliente ? (
        <>
          <IconButton icon="image" accessibilityLabel="Ver la foto" onPress={() => setVerFoto(true)} style={{ margin: 0 }} />
          <DialogoDeteccion evento={verFoto ? evento : null} alCerrar={() => setVerFoto(false)} />
        </>
      ) : null}
    </View>
  );
}

export const EventoItem = memo(EventoItemBase);

const estilos = StyleSheet.create({
  fila: { flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 16, gap: 12 },
  icono: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
});
