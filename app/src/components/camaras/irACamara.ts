import { router } from "expo-router";
import { camaras } from "@/api/endpoints";
import { abrirCamara } from "@/components/camaras/ListaCamaras";

/** Abre el visor de una cámara sabiendo solo su número (desde una alarma o una notificación). */
export async function irACamara(casaId: number, camaraId: number) {
  try {
    const camara = (await camaras.deCasa(casaId)).find((c) => c.id === camaraId);
    if (camara) return abrirCamara(camara);
  } catch {
    // Sin internet o sin permiso: se va a la lista, que explica qué pasa
  }
  router.navigate("/cliente/camaras");
}
