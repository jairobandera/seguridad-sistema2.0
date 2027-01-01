import { useState } from "react";
import { Button, Checkbox, Dialog, Divider, Portal, Text } from "react-native-paper";
import type { CamaraVigia, DispositivoCasa } from "@/api/tipos";
import { almacen } from "@/store/sesion";
import { nombreDispositivo } from "@/components/DispositivoFila";

// La última selección se recuerda por casa (en este celular)
type Lista = "armado_parcial" | "armado_camaras";
const clave = (lista: Lista, casaId: number) => `${lista}_${casaId}`;

async function ultimaSeleccion(lista: Lista, casaId: number): Promise<number[]> {
  try {
    const v = await almacen.getItemAsync(clave(lista, casaId));
    return v ? (JSON.parse(v) as number[]) : [];
  } catch {
    return [];
  }
}

const recordar = (lista: Lista, casaId: number, ids: number[]) => almacen.setItemAsync(clave(lista, casaId), JSON.stringify(ids)).catch(() => undefined);

type Ventana =
  | { tipo: "parcial"; excluir: number[] }
  | { tipo: "abiertos"; abiertos: DispositivoCasa[] }
  | { tipo: "camaras"; excluir: number[]; elegidas: number[] }
  | null;

/**
 * Armar dejando dispositivos afuera (ej. una ventana abierta):
 * - `pedirParcial()` abre la lista con un tilde por dispositivo (con la última selección).
 * - `armarTodo()` arma todo, pero si hay algo abierto pregunta si dejarlo afuera.
 *
 * En las casas con cámaras, antes de empezar a armar se eligen las que vigilan (ninguna también vale).
 */
export function useArmadoParcial(
  casaId: number,
  dispositivos: DispositivoCasa[],
  camaras: CamaraVigia[],
  armar: (excluir: number[], camaras: number[]) => void,
) {
  const [ventana, setVentana] = useState<Ventana>(null);
  const cerrar = () => setVentana(null);

  /** Último paso: elegir las cámaras, si la casa tiene. */
  const seguir = async (excluir: number[]) => {
    if (!camaras.length) {
      cerrar();
      return armar(excluir, []);
    }
    const guardada = await ultimaSeleccion("armado_camaras", casaId);
    setVentana({ tipo: "camaras", excluir, elegidas: guardada.filter((id) => camaras.some((c) => c.id === id)) });
  };

  const armarTodo = () => {
    const abiertos = dispositivos.filter((d) => d.puertaAbierta === true);
    if (abiertos.length) setVentana({ tipo: "abiertos", abiertos });
    else void seguir([]);
  };

  const pedirParcial = async () => {
    const guardada = await ultimaSeleccion("armado_parcial", casaId);
    // Solo los que siguen existiendo
    setVentana({ tipo: "parcial", excluir: guardada.filter((id) => dispositivos.some((d) => d.id === id)) });
  };

  const confirmar = (excluir: number[]) => {
    if (excluir.length) recordar("armado_parcial", casaId, excluir);
    void seguir(excluir);
  };

  const elegidas = ventana?.tipo === "camaras" ? ventana.elegidas : [];
  const elegir = (ids: number[]) => setVentana((v) => (v?.tipo === "camaras" ? { ...v, elegidas: ids } : v));
  const armarConCamaras = () => {
    if (ventana?.tipo !== "camaras") return;
    cerrar();
    recordar("armado_camaras", casaId, ventana.elegidas);
    armar(ventana.excluir, ventana.elegidas);
  };

  const alternar = (id: number) =>
    setVentana((v) =>
      v?.tipo === "parcial" ? { ...v, excluir: v.excluir.includes(id) ? v.excluir.filter((x) => x !== id) : [...v.excluir, id] } : v,
    );

  const todosAfuera = ventana?.tipo === "parcial" && ventana.excluir.length >= dispositivos.length;
  const nombresAbiertos = ventana?.tipo === "abiertos" ? ventana.abiertos.map(nombreDispositivo).join(", ") : "";
  const sePuedenDejarAfuera = ventana?.tipo === "abiertos" && ventana.abiertos.length < dispositivos.length;

  const dialogos = (
    <Portal>
      <Dialog visible={ventana?.tipo === "parcial"} onDismiss={cerrar}>
        <Dialog.Title>Armar la casa</Dialog.Title>
        <Dialog.Content>
          <Text style={{ marginBottom: 8 }}>Destildá lo que querés dejar afuera de la alarma esta vez.</Text>
          {dispositivos.map((d) => (
            <Checkbox.Item
              key={d.id}
              label={`${nombreDispositivo(d)}${d.puertaAbierta ? " (abierta)" : ""}`}
              status={ventana?.tipo === "parcial" && ventana.excluir.includes(d.id) ? "unchecked" : "checked"}
              onPress={() => alternar(d.id)}
              position="leading"
              labelStyle={{ textAlign: "left" }}
            />
          ))}
          {todosAfuera ? <Text style={{ marginTop: 8 }}>Dejá al menos uno en la alarma.</Text> : null}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={cerrar}>Cancelar</Button>
          <Button mode="contained" disabled={todosAfuera} onPress={() => ventana?.tipo === "parcial" && confirmar(ventana.excluir)}>
            {camaras.length ? "Seguir" : "Armar"}
          </Button>
        </Dialog.Actions>
      </Dialog>

      <Dialog visible={ventana?.tipo === "camaras"} onDismiss={cerrar}>
        <Dialog.Title>¿Qué cámaras vigilan?</Dialog.Title>
        <Dialog.Content>
          <Text style={{ marginBottom: 8 }}>Si ven a una persona, suena la alarma igual que con una puerta. No elijas una donde vaya a quedar gente.</Text>
          {camaras.length > 1 ? (
            <>
              <Checkbox.Item
                label="Todas"
                status={elegidas.length === camaras.length ? "checked" : elegidas.length ? "indeterminate" : "unchecked"}
                onPress={() => elegir(elegidas.length === camaras.length ? [] : camaras.map((c) => c.id))}
                position="leading"
                labelStyle={{ textAlign: "left", fontWeight: "600" }}
              />
              <Divider />
            </>
          ) : null}
          {camaras.map((c) => (
            <Checkbox.Item
              key={c.id}
              label={c.nombre}
              status={elegidas.includes(c.id) ? "checked" : "unchecked"}
              onPress={() => elegir(elegidas.includes(c.id) ? elegidas.filter((x) => x !== c.id) : [...elegidas, c.id])}
              position="leading"
              labelStyle={{ textAlign: "left" }}
            />
          ))}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={cerrar}>Cancelar</Button>
          <Button mode="contained" onPress={armarConCamaras}>
            {elegidas.length ? "Armar" : "Armar sin cámaras"}
          </Button>
        </Dialog.Actions>
      </Dialog>

      <Dialog visible={ventana?.tipo === "abiertos"} onDismiss={cerrar}>
        <Dialog.Title>Hay algo abierto</Dialog.Title>
        <Dialog.Content>
          <Text>
            {nombresAbiertos} {ventana?.tipo === "abiertos" && ventana.abiertos.length > 1 ? "están abiertos" : "está abierto"}.{" "}
            {sePuedenDejarAfuera ? "¿Armás dejándolo afuera de la alarma?" : "Cerralo antes de armar o armá igual."}
          </Text>
        </Dialog.Content>
        <Dialog.Actions style={{ flexWrap: "wrap" }}>
          <Button onPress={cerrar}>Cancelar</Button>
          <Button onPress={() => confirmar([])}>Armar igual</Button>
          {sePuedenDejarAfuera ? (
            <Button mode="contained" onPress={() => ventana?.tipo === "abiertos" && confirmar(ventana.abiertos.map((d) => d.id))}>
              Dejarlo afuera
            </Button>
          ) : null}
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );

  return { armarTodo, pedirParcial, dialogos };
}
