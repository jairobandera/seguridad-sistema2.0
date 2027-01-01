import { useState } from "react";
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Button, Dialog, Icon, Portal, Text } from "react-native-paper";
import { API_URL } from "@/config";
import { camaras } from "@/api/endpoints";
import { renovarSesion } from "@/api/cliente";
import type { Evento } from "@/api/tipos";
import { useSesion } from "@/store/sesion";
import { irACamara } from "@/components/camaras/irACamara";
import { fechaCorta } from "@/utils/formato";

/** Foto de la persona que disparó la alarma (la guarda el servidor 30 días). */
export function FotoDeteccion({ eventoId, style }: { eventoId: number; style?: StyleProp<ViewStyle> }) {
  const token = useSesion((s) => s.accessToken);
  const [renovada, setRenovada] = useState(false);
  const [error, setError] = useState(false);
  const alFallar = async () => {
    // Puede ser el token vencido: se renueva una vez (al cambiar, se vuelve a pedir sola)
    if (!renovada) {
      setRenovada(true);
      if (await renovarSesion()) return;
    }
    setError(true);
  };
  return (
    <View style={[estilos.caja, style]}>
      {error ? (
        <View style={{ alignItems: "center" }}>
          <Icon source="image-off-outline" size={28} color="#FFFFFF" />
          <Text variant="labelSmall" style={{ color: "#FFFFFF", marginTop: 4 }}>
            La foto ya no está
          </Text>
        </View>
      ) : (
        <Image
          source={{ uri: `${API_URL}${camaras.rutaFotoDeteccion(eventoId)}`, headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
          onError={() => void alFallar()}
          accessibilityLabel="Foto de la persona detectada"
        />
      )}
    </View>
  );
}

/** La foto en grande, con el acceso a la cámara. */
export function DialogoDeteccion({ evento, alCerrar }: { evento: Evento | null; alCerrar: () => void }) {
  const camara = evento?.camara;
  const casaId = evento?.casa?.id;
  return (
    <Portal>
      <Dialog visible={!!evento} onDismiss={alCerrar}>
        <Dialog.Title>{camara ? `Persona en ${camara.nombre}` : "Persona detectada"}</Dialog.Title>
        <Dialog.Content style={{ gap: 8 }}>
          {evento ? <FotoDeteccion eventoId={evento.id} style={{ borderRadius: 8 }} /> : null}
          <Text variant="bodyMedium">{evento ? fechaCorta(evento.fechaHora) : ""}</Text>
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={alCerrar}>Cerrar</Button>
          {camara && casaId ? (
            <Button
              mode="contained"
              icon="cctv"
              onPress={() => {
                alCerrar();
                void irACamara(casaId, camara.id);
              }}
            >
              Ver cámara
            </Button>
          ) : null}
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

const estilos = StyleSheet.create({
  caja: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#1B1F24", alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
