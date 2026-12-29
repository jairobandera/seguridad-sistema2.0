import { useState } from "react";
import { ScrollView } from "react-native";
import { Button, Checkbox, Dialog, HelperText, RadioButton, SegmentedButtons, Text } from "react-native-paper";
import { adminCamaras } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";
import type { CamaraAdmin, OrigenGrabacion } from "@/api/tipos";
import { colores } from "@/tema";

/** Panel admin: borrar todas las grabaciones de una cámara, de la tarjeta o de la nube. */
export function VaciarMemoria({ camaras, alCerrar, alVaciar }: { camaras: CamaraAdmin[]; alCerrar: () => void; alVaciar: (mensaje: string) => void }) {
  const [camaraId, setCamaraId] = useState(camaras[0]?.id);
  const [origen, setOrigen] = useState<OrigenGrabacion>("EXTERNA");
  const [seguro, setSeguro] = useState(false);
  const [vaciando, setVaciando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const camara = camaras.find((c) => c.id === camaraId);

  const elegir = (fn: () => void) => {
    fn();
    setSeguro(false);
    setError(null);
  };

  const vaciar = async () => {
    if (!camara) return;
    setVaciando(true);
    setError(null);
    try {
      await adminCamaras.vaciar(camara.id, origen);
      alVaciar(
        origen === "EXTERNA"
          ? `Se está vaciando la memoria externa de “${camara.nombre}”. Puede tardar unos minutos.`
          : `La cámara aceptó vaciar la tarjeta de “${camara.nombre}”.`,
      );
    } catch (e) {
      setError(mensajeDeError(e));
      setVaciando(false);
    }
  };

  return (
    <Dialog visible dismissable={!vaciando} onDismiss={alCerrar} style={{ maxHeight: "85%" }}>
      <Dialog.Title>Vaciar memoria</Dialog.Title>
      <Dialog.ScrollArea style={{ paddingHorizontal: 24 }}>
        <ScrollView contentContainerStyle={{ gap: 12, paddingVertical: 12 }}>
          <SegmentedButtons
            density="small"
            value={origen}
            onValueChange={(v) => elegir(() => setOrigen(v as OrigenGrabacion))}
            buttons={[
              { value: "EXTERNA", label: "Externa (nube)", disabled: vaciando },
              { value: "INTERNA", label: "Interna (tarjeta)", disabled: vaciando },
            ]}
          />
          <RadioButton.Group value={String(camaraId)} onValueChange={(v) => elegir(() => setCamaraId(Number(v)))}>
            {camaras.map((c) => (
              <RadioButton.Item
                key={c.id}
                value={String(c.id)}
                disabled={vaciando}
                label={origen === "EXTERNA" ? `${c.nombre} (${Math.round((c.nube?.bytes ?? 0) / 1e6)} MB)` : c.nombre}
                style={{ paddingHorizontal: 0 }}
              />
            ))}
          </RadioButton.Group>
          <Text>
            {origen === "EXTERNA"
              ? "Se borra todo lo guardado en la nube de esta cámara. La tarjeta no se toca."
              : "Se borra todo lo grabado en la tarjeta de la cámara, y tiene que estar conectada. Lo que ya se copió a la nube no se toca."}
          </Text>
          <Checkbox.Item
            status={seguro ? "checked" : "unchecked"}
            onPress={() => setSeguro((s) => !s)}
            disabled={vaciando}
            label="Entiendo que no se puede recuperar"
            position="leading"
            labelStyle={{ textAlign: "left" }}
            style={{ paddingHorizontal: 0 }}
          />
          {error ? (
            <HelperText type="error" style={{ paddingHorizontal: 0 }}>
              {error}
            </HelperText>
          ) : null}
        </ScrollView>
      </Dialog.ScrollArea>
      <Dialog.Actions>
        <Button onPress={alCerrar} disabled={vaciando}>
          Cancelar
        </Button>
        <Button textColor={colores.peligro} onPress={() => void vaciar()} loading={vaciando} disabled={vaciando || !seguro || !camara}>
          Vaciar
        </Button>
      </Dialog.Actions>
    </Dialog>
  );
}
