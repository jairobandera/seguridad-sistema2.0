import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from "react";
import { AppState, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { ActivityIndicator, Button, Icon, Text } from "react-native-paper";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { API_URL } from "@/config";
import { camaras } from "@/api/endpoints";
import type { OrigenGrabacion } from "@/api/tipos";
import { mensajeDeError } from "@/api/cliente";
import { aMs, aTexto } from "@/utils/grabaciones";
import { htmlGrabacion } from "./reproductorGrabacion";

const WS_BASE = API_URL.replace(/^http/i, "ws");
const MAX_REINTENTOS = 3;

export interface ControlGrabacion {
  /** Segundos hacia adelante (+) o atrás (-) */
  saltar: (segundos: number) => void;
}

interface Props {
  camaraId: number;
  origen: OrigenGrabacion;
  /** Desde y hasta dónde reproducir. Para saltar a otra hora se monta de nuevo con otra `key`. */
  desde: string;
  hasta: string;
  pausado: boolean;
  /** 1 = normal */
  velocidad: number;
  /** Hora de la cámara que se está viendo (en ms) */
  alAvanzar: (ms: number) => void;
  /** El salto pedido queda fuera de lo que ya se descargó */
  alSaltarFuera: (ms: number) => void;
  alTerminar: () => void;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<ControlGrabacion>;
}

/** Reproduce una grabación. Si se corta la conexión, sigue solo desde donde quedó (hasta 3 veces seguidas). */
export function VisorGrabacion({ camaraId, origen, desde, hasta, pausado, velocidad, alAvanzar, alSaltarFuera, alTerminar, style, ref }: Props) {
  const web = useRef<ComponentRef<typeof WebView>>(null);
  const [pedido, setPedido] = useState({ desde, intento: 0 });
  const [fuente, setFuente] = useState<{ intento: number; html: string } | null>(null);
  const [estado, setEstado] = useState<"cargando" | "listo" | "error">("cargando");
  const [mensaje, setMensaje] = useState("");
  const reintentos = useRef(0);
  const ultimaHora = useRef<number | null>(null);
  const pausadoRef = useRef(pausado);
  const velocidadRef = useRef(velocidad);

  useImperativeHandle(ref, () => ({
    saltar: (s) => web.current?.injectJavaScript(`window.guardiel && window.guardiel.saltar(${Number(s)}); true;`),
  }));

  useEffect(() => {
    pausadoRef.current = pausado;
    web.current?.injectJavaScript(`window.guardiel && window.guardiel.pausar(${pausado}); true;`);
  }, [pausado]);

  useEffect(() => {
    velocidadRef.current = velocidad;
    web.current?.injectJavaScript(`window.guardiel && window.guardiel.velocidad(${velocidad}); true;`);
  }, [velocidad]);

  // En segundo plano se frena para no gastar datos; al volver sigue como estaba
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      web.current?.injectJavaScript(`window.guardiel && window.guardiel.pausar(${s !== "active" || pausadoRef.current}); true;`);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    let cancelado = false;
    camaras
      .sesionGrabacion(camaraId, { desde: pedido.desde, hasta, origen })
      .then((s) => {
        if (!cancelado) setFuente({ intento: pedido.intento, html: htmlGrabacion(`${WS_BASE}${s.url}`, pausadoRef.current, velocidadRef.current) });
      })
      .catch((e) => {
        if (cancelado) return;
        setMensaje(mensajeDeError(e));
        setEstado("error");
      });
    return () => {
      cancelado = true;
    };
  }, [camaraId, origen, hasta, pedido]);

  const seguirDesde = (ms: number | null) => {
    const texto = ms === null ? pedido.desde : aTexto(ms);
    if (texto >= hasta) return alTerminar();
    setFuente(null);
    setEstado("cargando");
    setPedido((p) => ({ desde: texto, intento: p.intento + 1 }));
  };

  const fallar = (texto: string) => {
    setMensaje(texto);
    setEstado("error");
    setFuente(null);
  };

  const alMensaje = (ev: WebViewMessageEvent) => {
    let m: { tipo?: string; r?: number | null; mensaje?: string } = {};
    try {
      m = JSON.parse(ev.nativeEvent.data);
    } catch {
      return;
    }
    if (m.tipo === "reproduciendo") setEstado("listo");
    else if (m.tipo === "tiempo" && typeof m.r === "number") {
      // Recién se da por recuperada la conexión cuando el video avanzó de verdad
      if (m.r > aMs(pedido.desde) + 5000) reintentos.current = 0;
      ultimaHora.current = m.r;
      alAvanzar(m.r);
    } else if (m.tipo === "fuera" && typeof m.r === "number") alSaltarFuera(m.r);
    else if (m.tipo === "fin") alTerminar();
    else if (m.tipo === "formato") fallar("Este celular no puede reproducir el formato de video de la cámara.");
    else if (m.tipo === "error") fallar(m.mensaje ?? "No se pudo reproducir la grabación.");
    else if (m.tipo === "corte") {
      if (reintentos.current >= MAX_REINTENTOS) return fallar(origen === "EXTERNA" ? "Se cortó la conexión." : "Se cortó la conexión con la cámara.");
      reintentos.current += 1;
      seguirDesde(m.r ?? ultimaHora.current);
    }
  };

  const html = fuente?.intento === pedido.intento ? fuente.html : null;
  return (
    <View style={[estilos.caja, style]}>
      {html ? (
        <WebView
          key={pedido.intento}
          ref={web}
          source={{ html, baseUrl: API_URL }}
          originWhitelist={["*"]}
          onMessage={alMensaje}
          javaScriptEnabled
          mediaPlaybackRequiresUserAction={false}
          allowsInlineMediaPlayback
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          androidLayerType="hardware"
          setSupportMultipleWindows={false}
          style={estilos.webview}
          containerStyle={estilos.webview}
          onError={() => fallar("Error del reproductor.")}
        />
      ) : null}
      {estado !== "listo" ? (
        <View style={estilos.capa} pointerEvents={estado === "error" ? "auto" : "none"}>
          {estado === "error" ? (
            <>
              <Icon source="video-off-outline" size={40} color="#FFFFFF" />
              <Text style={estilos.texto}>{mensaje}</Text>
              <Button
                mode="contained-tonal"
                compact
                style={{ marginTop: 8 }}
                onPress={() => {
                  reintentos.current = 0;
                  seguirDesde(ultimaHora.current);
                }}
              >
                Reintentar
              </Button>
            </>
          ) : (
            <>
              <ActivityIndicator color="#FFFFFF" />
              <Text style={estilos.texto}>{origen === "EXTERNA" ? "Buscando la grabación…" : "Buscando la grabación en la cámara…"}</Text>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const estilos = StyleSheet.create({
  caja: { backgroundColor: "#000000", overflow: "hidden" },
  webview: { flex: 1, backgroundColor: "#000000" },
  capa: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center", padding: 16 },
  texto: { color: "#FFFFFF", textAlign: "center", marginTop: 8 },
});
