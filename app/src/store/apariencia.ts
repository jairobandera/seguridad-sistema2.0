import { useEffect } from "react";
import { Appearance, Platform, useColorScheme } from "react-native";
import { create } from "zustand";
import { almacen } from "./sesion";

/** AUTO = como esté el celular */
export type Modo = "AUTO" | "CLARO" | "OSCURO";

const CLAVE = "apariencia";

interface EstadoApariencia {
  modo: Modo;
  elegir: (m: Modo) => void;
}

/** Modo claro u oscuro elegido en este celular (no depende de la cuenta). */
export const useApariencia = create<EstadoApariencia>((set) => ({
  modo: "AUTO",
  elegir: (modo) => {
    set({ modo });
    almacen.setItemAsync(CLAVE, modo).catch(() => {});
  },
}));

almacen
  .getItemAsync(CLAVE)
  .then((m) => {
    if (m === "CLARO" || m === "OSCURO") useApariencia.setState({ modo: m });
  })
  .catch(() => {});

/** ¿Se ve en oscuro? Además se lo avisa al sistema, para que sus carteles y el teclado salgan igual que la app. */
export function useOscuro(): boolean {
  const modo = useApariencia((s) => s.modo);
  const sistema = useColorScheme();
  useEffect(() => {
    if (Platform.OS === "web") return;
    Appearance.setColorScheme(modo === "AUTO" ? "unspecified" : modo === "OSCURO" ? "dark" : "light");
  }, [modo]);
  return modo === "AUTO" ? sistema === "dark" : modo === "OSCURO";
}
