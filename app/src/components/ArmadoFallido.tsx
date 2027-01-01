import { useState } from "react";
import { Button, Card, Dialog, Icon, Portal, Text } from "react-native-paper";
import { View } from "react-native";
import type { CamaraVigia, DispositivoCasa } from "@/api/tipos";
import { nombreDispositivo } from "@/components/DispositivoFila";
import { colores } from "@/tema";

interface Props {
  dispositivos: DispositivoCasa[];
  camaras: CamaraVigia[];
  armada: boolean;
  /** Vuelve a intentar solo con los que fallaron */
  alReintentar: () => void;
  /** Sigue armada sin los que fallaron: dispositivos que quedan afuera y cámaras que siguen vigilando */
  alDejarAfuera: (excluir: number[], camaras: number[]) => void;
  /** No se armó ninguno y no quiere seguir intentando */
  alCancelar: () => void;
}

const juntar = (n: string[]) => (n.length > 1 ? `${n.slice(0, -1).join(", ")} y ${n[n.length - 1]}` : (n[0] ?? ""));

/**
 * Cuando un dispositivo no contestó al armar: un cartel que dice cuál fue y deja intentarlo de nuevo solo con ese
 * (los que ya se armaron siguen protegiendo). Si se cierra, queda el aviso fijo en la pantalla hasta resolverlo.
 */
export function ArmadoFallido({ armando, ...resto }: Props & { armando: boolean }) {
  // Se desmonta mientras se arma: si el intento nuevo también falla, el cartel vuelve a salir
  if (armando || !(resto.dispositivos.some((d) => d.armado === "FALLO") || resto.camaras.some((c) => c.estado === "FALLO"))) return null;
  return <Cartel {...resto} />;
}

function Cartel({ dispositivos, camaras, armada, alReintentar, alDejarAfuera, alCancelar }: Props) {
  const [cerrado, setCerrado] = useState(false);
  const fallaron = dispositivos.filter((d) => d.armado === "FALLO");
  const camarasFallaron = camaras.filter((c) => c.estado === "FALLO");
  const camarasListas = camaras.filter((c) => c.vigila && c.estado !== "FALLO");
  const todosFallaron = [...fallaron.map(nombreDispositivo), ...camarasFallaron.map((c) => c.nombre)];
  const nombres = juntar(todosFallaron);
  const listos = juntar([...dispositivos.filter((d) => d.armado === "LISTO").map(nombreDispositivo), ...camarasListas.map((c) => c.nombre)]);
  const titulo = armada ? `No se armó: ${nombres}` : "La alarma no se armó";

  return (
    <>
      <Card style={{ marginBottom: 16, borderLeftWidth: 6, borderLeftColor: colores.peligro }}>
        <Card.Content style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
          <Icon source="shield-alert" size={32} color={colores.peligro} />
          <View style={{ flex: 1 }}>
            <Text variant="titleMedium">{titulo}</Text>
            <Text variant="bodyMedium">{armada ? "El resto ya está armado." : `No respondió ${nombres}.`}</Text>
          </View>
        </Card.Content>
        <Card.Actions>
          <Button mode="contained" icon="refresh" onPress={alReintentar}>
            Intentar de nuevo
          </Button>
        </Card.Actions>
      </Card>

      <Portal>
        <Dialog visible={!cerrado} onDismiss={() => setCerrado(true)}>
          <Dialog.Icon icon="shield-alert" color={colores.peligro} />
          <Dialog.Title style={{ textAlign: "center" }}>{titulo}</Dialog.Title>
          <Dialog.Content style={{ gap: 8 }}>
            <Text variant="bodyLarge">{`${nombres} no ${todosFallaron.length > 1 ? "respondieron" : "respondió"}.`}</Text>
            <Text variant="bodyMedium">
              {armada ? `${listos || "El resto"} ya ${listos.includes(" y ") ? "quedaron armadas" : "quedó armada"}. ` : "La casa está SIN alarma. "}
              {fallaron.length ? "Fijate que tenga batería y que haya WiFi." : "Fijate que la cámara esté enchufada y que haya internet."}
            </Text>
          </Dialog.Content>
          <Dialog.Actions style={{ flexWrap: "wrap" }}>
            {armada ? (
              <Button 
                onPress={() =>
                  alDejarAfuera(
                    [...fallaron, ...dispositivos.filter((d) => d.excluido)].map((d) => d.id),
                    camarasListas.map((c) => c.id),
                  )
                }
              >Dejar afuera</Button>
            ) : (
              <Button onPress={alCancelar}>Cancelar</Button>
            )}
            <Button mode="contained" icon="refresh" onPress={alReintentar}>
              Intentar de nuevo
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </>
  );
}
