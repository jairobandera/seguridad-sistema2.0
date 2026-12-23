import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Icon, Text, useTheme } from "react-native-paper";
import * as Haptics from "expo-haptics";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { camaras, type AccionPtz } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";

const VELOCIDAD = 0.5;
// Mientras se mantiene apretado se repite la orden: si deja de llegar (sin internet), el servidor frena la cámara
const REPETIR_MS = 900;
const POSICIONES = [1, 2, 3, 4];

type Movimiento = { x?: number; y?: number; zoom?: number };

/**
 * Control de giro: flechas (mantener apretado = gira, soltar = frena), zoom y posiciones guardadas
 * (tocar = ir, mantener apretado = guardar la posición actual).
 */
export function ControlPtz({
  camaraId,
  puedeGuardar,
  compacto = false,
  conZoom = true,
  alError,
}: {
  camaraId: number;
  puedeGuardar: boolean;
  compacto?: boolean;
  /** false = la cámara no tiene zoom óptico (Testigo): sin lupas, se hace zoom con los dedos sobre la imagen */
  conZoom?: boolean;
  alError: (mensaje: string) => void;
}) {
  const tema = useTheme();
  const qc = useQueryClient();
  const repetidor = useRef<ReturnType<typeof setInterval> | null>(null);
  const [activo, setActivo] = useState<string | null>(null);
  const posiciones = useQuery({
    queryKey: ["camaras", "posiciones", camaraId],
    queryFn: () => camaras.posiciones(camaraId),
    enabled: !compacto,
    retry: false,
  });

  const enviar = (a: AccionPtz) => camaras.ptz(camaraId, a).catch((e) => alError(mensajeDeError(e)));

  const soltar = () => {
    if (repetidor.current) clearInterval(repetidor.current);
    repetidor.current = null;
    setActivo(null);
    void enviar({ accion: "detener" });
  };

  // Si se sale de la pantalla con el dedo apretado, se frena
  useEffect(
    () => () => {
      if (repetidor.current) {
        clearInterval(repetidor.current);
        void camaras.ptz(camaraId, { accion: "detener" }).catch(() => {});
      }
    },
    [camaraId],
  );

  const apretar = (clave: string, m: Movimiento) => {
    void Haptics.selectionAsync();
    setActivo(clave);
    const mover = () => enviar({ accion: "mover", ...m });
    void mover();
    if (repetidor.current) clearInterval(repetidor.current);
    repetidor.current = setInterval(() => void mover(), REPETIR_MS);
  };

  const tam = compacto ? 44 : 64;
  const colorIcono = compacto ? "#FFFFFF" : tema.colors.onSecondaryContainer;
  const fondo = compacto ? "rgba(0,0,0,0.45)" : tema.colors.secondaryContainer;
  const fondoActivo = compacto ? "rgba(255,255,255,0.35)" : tema.colors.primaryContainer;

  // Función (no componente): así el botón no se vuelve a crear al re-renderizar y no pierde el "apretado"
  const boton = (clave: string, icono: string, m: Movimiento) => (
    <Pressable
      accessibilityLabel={clave}
      onPressIn={() => apretar(clave, m)}
      onPressOut={soltar}
      style={[estilos.boton, { width: tam, height: tam, borderRadius: tam / 2, backgroundColor: activo === clave ? fondoActivo : fondo }]}
    >
      <Icon source={icono} size={compacto ? 26 : 34} color={colorIcono} />
    </Pressable>
  );

  const irA = (n: number) => {
    void Haptics.selectionAsync();
    void enviar({ accion: "ir", posicion: n });
  };

  const guardar = (n: number) => {
    if (!puedeGuardar) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert(`Guardar posición ${n}`, "La cámara va a recordar hacia dónde está mirando ahora.", [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Guardar",
        onPress: async () => {
          await enviar({ accion: "guardar", posicion: n });
          qc.invalidateQueries({ queryKey: ["camaras", "posiciones", camaraId] });
        },
      },
    ]);
  };

  const cruz = (
    <View style={{ alignItems: "center", gap: compacto ? 4 : 8 }}>
      {boton("Arriba", "chevron-up", { y: VELOCIDAD })}
      <View style={{ flexDirection: "row", gap: compacto ? 4 : 8 }}>
        {boton("Izquierda", "chevron-left", { x: -VELOCIDAD })}
        <View style={{ width: tam, height: tam }} />
        {boton("Derecha", "chevron-right", { x: VELOCIDAD })}
      </View>
      {boton("Abajo", "chevron-down", { y: -VELOCIDAD })}
    </View>
  );

  const zoom = !conZoom ? null : (
    <View style={{ gap: compacto ? 4 : 12, justifyContent: "center" }}>
      {boton("Acercar", "magnify-plus-outline", { zoom: VELOCIDAD })}
      {boton("Alejar", "magnify-minus-outline", { zoom: -VELOCIDAD })}
    </View>
  );

  if (compacto) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        {zoom}
        {cruz}
      </View>
    );
  }

  const guardadas = new Set(posiciones.data?.posiciones ?? []);
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 32 }}>
        {cruz}
        {zoom}
      </View>
      <View>
        <Text variant="labelLarge" style={{ textAlign: "center", marginBottom: 8 }}>
          Posiciones guardadas
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "center", gap: 12 }}>
          {POSICIONES.map((n) => (
            <Pressable
              key={n}
              onPress={() => irA(n)}
              onLongPress={() => guardar(n)}
              delayLongPress={600}
              style={[
                estilos.posicion,
                { borderColor: tema.colors.outline, backgroundColor: guardadas.has(n) ? tema.colors.primaryContainer : "transparent" },
              ]}
            >
              <Text variant="titleMedium">{n}</Text>
            </Pressable>
          ))}
        </View>
        <Text variant="bodySmall" style={{ textAlign: "center", marginTop: 8, color: tema.colors.onSurfaceVariant }}>
          {puedeGuardar ? "Tocá para ir · Mantené apretado para guardar dónde mira ahora" : "Tocá un número para ir a esa posición"}
        </Text>
      </View>
    </View>
  );
}

const estilos = StyleSheet.create({
  boton: { alignItems: "center", justifyContent: "center" },
  posicion: { width: 52, height: 44, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
});
