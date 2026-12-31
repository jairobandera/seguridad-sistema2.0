import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import { useIsFocused } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { camaras } from "@/api/endpoints";
import type { SenalCamara } from "@/api/tipos";

// En el visor se actualiza rápido: sirve para mover la cámara o el router y ver si mejora
const CADA_VISOR_MS = 10_000;
const CADA_LISTA_MS = 30_000;

type Color = "verde" | "amarillo" | "rojo" | "gris";
// Sobre fondo claro van más oscuros para que se distingan
const EN_CLARO: Record<Color, string> = { verde: "#2E7D32", amarillo: "#B28704", rojo: "#D32F2F", gris: "#78909C" };
const EN_OSCURO: Record<Color, string> = { verde: "#3DDC84", amarillo: "#FFD54F", rojo: "#FF8A80", gris: "#B0BEC5" };

/** Qué mostrar. null = nada: va por cable o la cámara no informa la señal. */
export function describirSenal({ conexion, senal }: SenalCamara): { icono: string; color: Color; titulo: string; detalle: string } | null {
  if (conexion === "SIN_CONEXION") {
    return { icono: "wifi-strength-off-outline", color: "gris", titulo: "Sin conexión", detalle: "La cámara no responde. Fijate que esté enchufada y que la casa tenga internet." };
  }
  if (conexion !== "WIFI" || senal === null) return null;
  if (senal >= 75) return { icono: "wifi-strength-4", color: "verde", titulo: "Muy buena", detalle: "La cámara recibe bien el WiFi." };
  if (senal >= 50) return { icono: "wifi-strength-3", color: "verde", titulo: "Buena", detalle: "La cámara recibe bien el WiFi." };
  if (senal >= 30) return { icono: "wifi-strength-2", color: "amarillo", titulo: "Regular", detalle: "El video se puede trancar por momentos." };
  return { icono: "wifi-strength-1", color: "rojo", titulo: "Mala", detalle: "Conviene acercar el router a la cámara o poner un repetidor." };
}

/** Señal WiFi que mide la cámara, con el porcentaje. Al tocarla explica qué significa. Solo pregunta con la pantalla a la vista. */
export function SenalWifi({ camaraId, nombre, sobreVideo = false }: { camaraId: number; nombre: string; sobreVideo?: boolean }) {
  const tema = useTheme();
  const aLaVista = useIsFocused();
  const cada = sobreVideo ? CADA_VISOR_MS : CADA_LISTA_MS;
  const q = useQuery({
    queryKey: ["camaras", "senal", camaraId],
    queryFn: () => camaras.senal(camaraId),
    enabled: aLaVista,
    staleTime: cada / 2,
    retry: false,
    // Si la cámara no lo informa, no se le vuelve a preguntar
    refetchInterval: (x) => (x.state.data?.conexion === null ? false : cada),
  });
  // Si falla la consulta (el celular sin internet) no se deja un dato viejo a la vista
  const d = q.data && !q.isError ? describirSenal(q.data) : null;
  if (!d) return null;

  const porcentaje = q.data?.senal ? `${q.data.senal} %` : null;
  const color = (tema.dark || sobreVideo ? EN_OSCURO : EN_CLARO)[d.color];
  const titulo = porcentaje ? `Señal WiFi: ${d.titulo} (${porcentaje})` : d.titulo;
  return (
    <Pressable
      onPress={() => Alert.alert(titulo, `${nombre}: ${d.detalle}${porcentaje ? "\n\nMide la señal entre la cámara y el router, no la velocidad de internet." : ""}`)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={titulo}
      style={{ alignSelf: "flex-start" }}
    >
      <View style={[estilos.fila, sobreVideo && estilos.sobreVideo]}>
        <Icon source={d.icono} size={sobreVideo ? 18 : 16} color={color} />
        {porcentaje ? (
          <Text variant="labelSmall" style={{ color: sobreVideo ? "#FFFFFF" : tema.colors.onSurfaceVariant }}>
            {porcentaje}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const estilos = StyleSheet.create({
  fila: { flexDirection: "row", alignItems: "center", gap: 4 },
  sobreVideo: { backgroundColor: "rgba(0,0,0,0.55)", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4 },
});
