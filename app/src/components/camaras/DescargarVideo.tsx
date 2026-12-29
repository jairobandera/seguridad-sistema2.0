import { useEffect, useState } from "react";
import { Linking, Platform, View } from "react-native";
import { Button, Dialog, HelperText, ProgressBar, Text } from "react-native-paper";
import { API_URL } from "@/config";
import { camaras } from "@/api/endpoints";
import type { EstadoDescarga, OrigenGrabacion } from "@/api/tipos";
import { mensajeDeError } from "@/api/cliente";
import { aTexto, fechaBreve, horaDe } from "@/utils/grabaciones";

const DURACIONES = [
  { segundos: 30, texto: "30 s" },
  { segundos: 60, texto: "1 min" },
  { segundos: 120, texto: "2 min" },
  { segundos: 300, texto: "5 min" },
  { segundos: 600, texto: "10 min" },
];
const CADA_MS = 1500;

interface Props {
  camaraId: number;
  origen: OrigenGrabacion;
  /** Desde dónde se propone empezar, y los límites del día (ms, hora de la cámara) */
  sugerido: number;
  minimo: number;
  maximo: number;
  alCerrar: () => void;
}

/** Elegir una parte de la grabación, esperar a que el servidor arme el archivo y bajarlo con el navegador. */
export function DescargarVideo({ camaraId, origen, sugerido, minimo, maximo, alCerrar }: Props) {
  const [inicio, setInicio] = useState(sugerido);
  const [segundos, setSegundos] = useState(60);
  const [id, setId] = useState<string | null>(null);
  const [pidiendo, setPidiendo] = useState(false);
  const [estado, setEstado] = useState<EstadoDescarga | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fin = Math.min(maximo, inicio + segundos * 1000);
  const mover = (seg: number) => setInicio((x) => Math.min(maximo - 5000, Math.max(minimo, x + seg * 1000)));

  useEffect(() => {
    if (!id) return;
    let vivo = true;
    let espera: ReturnType<typeof setTimeout>;
    let fallos = 0;
    const mirar = async () => {
      try {
        const e = await camaras.estadoDescarga(id);
        if (!vivo) return;
        fallos = 0;
        setEstado(e);
        if (e.estado !== "preparando") return;
      } catch (e) {
        if (!vivo) return;
        // Un corte corto de internet no arruina la descarga: el servidor la sigue preparando
        if (++fallos >= 5) return setError(mensajeDeError(e));
      }
      espera = setTimeout(() => void mirar(), CADA_MS);
    };
    void mirar();
    return () => {
      vivo = false;
      clearTimeout(espera);
    };
  }, [id]);

  const preparar = async () => {
    setPidiendo(true);
    setError(null);
    setEstado(null);
    try {
      setId((await camaras.pedirDescarga(camaraId, { desde: aTexto(inicio), hasta: aTexto(fin), origen })).id);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setPidiendo(false);
    }
  };

  const cerrar = () => {
    if (id && estado?.estado !== "listo") void camaras.cancelarDescarga(id).catch(() => {});
    alCerrar();
  };

  const falla = error ?? (estado?.estado === "error" ? estado.mensaje : null);
  const listo = estado?.estado === "listo";
  const preparando = !!id && !falla && !listo;

  return (
    <Dialog visible dismissable={!preparando} onDismiss={cerrar}>
      <Dialog.Title>Descargar video</Dialog.Title>
      <Dialog.Content style={{ gap: 12 }}>
        {listo ? (
          <Text>
            Tu video está listo ({Math.max(1, Math.round(estado.bytes / 1e6))} MB).{" "}
            {Platform.OS === "web" ? "" : "Se abre el navegador y lo guarda en Descargas. "}El enlace dura 30 minutos.
          </Text>
        ) : preparando ? (
          <>
            <Text>
              Preparando el video… {Math.round((estado?.avance ?? 0) * 100)}%{"\n"}
              {origen === "INTERNA" ? "La cámara puede tardar casi lo mismo que dura el video." : "Suele tardar unos segundos."} Dejá esta ventana abierta.
            </Text>
            <ProgressBar progress={estado?.avance ?? 0} />
          </>
        ) : (
          <>
            <Text variant="labelLarge">Empieza ({fechaBreve(aTexto(inicio).slice(0, 10))})</Text>
            <Text variant="headlineSmall" style={{ textAlign: "center", fontVariant: ["tabular-nums"] }}>
              {horaDe(inicio)}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              {(
                [
                  [-60, "−1 min"],
                  [-10, "−10 s"],
                  [10, "+10 s"],
                  [60, "+1 min"],
                ] as const
              ).map(([s, texto]) => (
                <Button key={s} compact mode="outlined" onPress={() => mover(s)}>
                  {texto}
                </Button>
              ))}
            </View>
            <Text variant="labelLarge">Cuánto dura</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {DURACIONES.map((d) => (
                <Button
                  key={d.segundos}
                  compact
                  mode={d.segundos === segundos ? "contained" : "outlined"}
                  accessibilityState={{ selected: d.segundos === segundos }}
                  onPress={() => setSegundos(d.segundos)}
                >
                  {d.texto}
                </Button>
              ))}
            </View>
            <Text variant="bodySmall">Va hasta las {horaDe(fin)}. Los ratos sin grabación no salen en el video.</Text>
          </>
        )}
        {falla ? (
          <HelperText type="error" style={{ paddingHorizontal: 0 }}>
            {falla}
          </HelperText>
        ) : null}
      </Dialog.Content>
      <Dialog.Actions>
        <Button onPress={cerrar}>{listo ? "Cerrar" : "Cancelar"}</Button>
        {listo ? (
          <Button mode="contained" icon="download" onPress={() => void Linking.openURL(`${API_URL}${estado.url}`)}>
            Guardar
          </Button>
        ) : preparando ? null : (
          <Button mode="contained" loading={pidiendo} disabled={pidiendo} onPress={() => void preparar()}>
            Preparar
          </Button>
        )}
      </Dialog.Actions>
    </Dialog>
  );
}
