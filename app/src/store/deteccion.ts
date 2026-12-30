import { create } from "zustand";
import { almacen } from "./sesion";

const CLAVE = "deteccionPersonas";

interface EstadoDeteccion {
  activa: boolean;
  /** Ya se descargó alguna vez en este celular: no hace falta volver a avisar */
  descargada: boolean;
  activar: (si: boolean) => void;
  marcarDescargada: () => void;
}

/** Recuadro de personas en el video en vivo. Se elige en cada celular; de entrada está apagado. */
export const useDeteccion = create<EstadoDeteccion>((set, get) => {
  const guardar = () => almacen.setItemAsync(CLAVE, get().activa ? "si" : "no").catch(() => {});
  return {
    activa: false,
    descargada: false,
    activar: (activa) => {
      set({ activa });
      // Hasta que no funcione una vez no se guarda: si falla, la próxima vuelve a estar apagada
      if (get().descargada) void guardar();
    },
    marcarDescargada: () => {
      if (get().descargada) return;
      set({ descargada: true });
      void guardar();
    },
  };
});

almacen
  .getItemAsync(CLAVE)
  .then((v) => {
    if (v) useDeteccion.setState({ activa: v === "si", descargada: true });
  })
  .catch(() => {});
