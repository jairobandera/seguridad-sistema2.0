import { Alert, View } from "react-native";
import { ActivityIndicator, Button, Divider, SegmentedButtons, Switch, Text, useTheme } from "react-native-paper";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { camaras } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";
import type { AjustesCamara as Ajustes, LuzCamara } from "@/api/tipos";

const LUCES: Record<LuzCamara, { nombre: string; detalle: string; aviso: string }> = {
  APAGADA: { nombre: "Apagada", detalle: "No se prende nunca, aunque detecte a alguien.", aviso: "Luz apagada" },
  AUTOMATICA: { nombre: "Al detectar", detalle: "De noche se prende sola cuando detecta a alguien.", aviso: "La luz se va a prender al detectar a alguien" },
  PRENDIDA: { nombre: "Prendida", detalle: "Queda prendida hasta que la apagues.", aviso: "Luz prendida" },
};

/** Detección de movimiento y luz de la cámara. Lo que la cámara no permite, no aparece. */
export function AjustesCamara({ camaraId, alAvisar }: { camaraId: number; alAvisar: (mensaje: string, ok: boolean) => void }) {
  const tema = useTheme();
  const qc = useQueryClient();
  const clave = ["camaras", "ajustes", camaraId];
  const ajustes = useQuery({ queryKey: clave, queryFn: () => camaras.ajustes(camaraId), retry: 1 });
  const cambiar = useMutation({
    mutationFn: (c: { movimiento?: boolean; luz?: LuzCamara }) => camaras.cambiarAjustes(camaraId, c),
    onSuccess: (quedo: Ajustes, c) => {
      qc.setQueryData(clave, quedo);
      alAvisar(c.luz ? LUCES[c.luz].aviso : c.movimiento ? "Detección de movimiento activada" : "Detección de movimiento desactivada", true);
    },
    onError: (e) => {
      alAvisar(`No se pudo cambiar. ${mensajeDeError(e)}`, false);
      void qc.invalidateQueries({ queryKey: clave });
    },
  });

  const gris = { color: tema.colors.onSurfaceVariant };
  if (ajustes.isPending) return <ActivityIndicator style={{ marginTop: 24 }} />;
  if (!ajustes.data) {
    return (
      <View style={{ alignItems: "center", marginTop: 24 }}>
        <Text variant="bodySmall" style={gris}>
          No se pudieron leer los ajustes de la cámara.
        </Text>
        <Button onPress={() => void ajustes.refetch()} loading={ajustes.isFetching}>
          Reintentar
        </Button>
      </View>
    );
  }

  // Mientras se guarda se muestra lo elegido
  const elegido = cambiar.isPending ? cambiar.variables : undefined;
  const movimiento = elegido?.movimiento ?? ajustes.data.movimiento;
  const luz = elegido?.luz ?? ajustes.data.luz;
  if (movimiento === null && luz === null) return null;

  const cambiarMovimiento = (activar: boolean) => {
    if (activar) return cambiar.mutate({ movimiento: true });
    Alert.alert("¿Desactivar la detección?", "La cámara graba cuando detecta movimiento: mientras esté desactivada no va a grabar nada. El video en vivo sigue andando.", [
      { text: "Cancelar", style: "cancel" },
      { text: "Desactivar", style: "destructive", onPress: () => cambiar.mutate({ movimiento: false }) },
    ]);
  };

  return (
    <View style={{ marginTop: 24, gap: 16 }}>
      <Divider />
      {movimiento !== null ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <View style={{ flex: 1 }}>
            <Text variant="titleSmall">Detección de movimiento</Text>
            <Text variant="bodySmall" style={movimiento ? gris : { color: tema.colors.error }}>
              {movimiento ? "Graba cuando algo se mueve." : "Desactivada: la cámara no está grabando."}
            </Text>
          </View>
          <Switch
            accessibilityLabel="Detección de movimiento"
            value={movimiento}
            onValueChange={cambiarMovimiento}
            disabled={cambiar.isPending}
          />
        </View>
      ) : null}
      {luz !== null ? (
        <View style={{ gap: 8 }}>
          <Text variant="titleSmall">Luz de la cámara</Text>
          <SegmentedButtons
            value={luz}
            onValueChange={(v) => {
              if (v !== luz) cambiar.mutate({ luz: v as LuzCamara });
            }}
            buttons={(Object.keys(LUCES) as LuzCamara[]).map((l) => ({
              value: l,
              label: LUCES[l].nombre,
              disabled: cambiar.isPending,
              labelStyle: { fontSize: 13, marginHorizontal: 4 },
            }))}
          />
          <Text variant="bodySmall" style={gris}>
            {luz === "OTRO" ? "Está en un modo elegido en ICSee." : LUCES[luz].detalle}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
