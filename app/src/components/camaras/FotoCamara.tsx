import { useEffect, useState } from "react";
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { ActivityIndicator, Icon, Text } from "react-native-paper";
import { API_URL } from "@/config";
import { camaras } from "@/api/endpoints";
import { renovarSesion } from "@/api/cliente";
import { useSesion } from "@/store/sesion";

const CADA_MS = 15_000;

/** Foto de la cámara que se actualiza sola cada 15 s (para la lista). */
export function FotoCamara({ camaraId, style }: { camaraId: number; style?: StyleProp<ViewStyle> }) {
  const token = useSesion((s) => s.accessToken);
  const [vuelta, setVuelta] = useState(0);
  const [estado, setEstado] = useState<"cargando" | "ok" | "error">("cargando");
  const [renovada, setRenovada] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setVuelta((n) => n + 1), CADA_MS);
    return () => clearInterval(t);
  }, []);

  const alFallar = async () => {
    // Puede ser el token vencido (dura 15 min): se renueva una vez y se reintenta
    if (!renovada && (await renovarSesion())) {
      setRenovada(true);
      setVuelta((n) => n + 1);
      return;
    }
    setEstado("error");
  };

  return (
    <View style={[estilos.caja, style]}>
      <Image
        source={{ uri: `${API_URL}${camaras.rutaFoto(camaraId)}?v=${vuelta}`, headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
        style={StyleSheet.absoluteFill}
        resizeMode="cover"
        onLoad={() => {
          setEstado("ok");
          setRenovada(false);
        }}
        onError={() => void alFallar()}
        // Mantiene la foto anterior mientras llega la nueva
        fadeDuration={0}
      />
      {estado === "cargando" ? <ActivityIndicator color="#FFFFFF" /> : null}
      {estado === "error" ? (
        <View style={{ alignItems: "center" }}>
          <Icon source="image-off-outline" size={28} color="#FFFFFF" />
          <Text style={{ color: "#FFFFFF", marginTop: 4 }} variant="labelSmall">
            Sin imagen
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const estilos = StyleSheet.create({
  caja: { backgroundColor: "#1B1F24", alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
