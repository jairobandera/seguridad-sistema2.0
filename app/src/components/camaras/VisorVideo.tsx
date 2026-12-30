import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { ActivityIndicator, Button, Icon, Text } from "react-native-paper";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { API_URL } from "@/config";
import { camaras } from "@/api/endpoints";
import { ApiError, mensajeDeError } from "@/api/cliente";
import { htmlReproductor } from "./reproductor";

type Estado = { tipo: "conectando" } | { tipo: "vivo" } | { tipo: "reconectando" } | { tipo: "error"; mensaje: string };

const MAX_REINTENTOS = 5;
const WS_BASE = API_URL.replace(/^http/i, "ws");

const MENSAJE_FORMATO =
  "Este celular no puede reproducir el formato de video de la cámara (H.265). " +
  "Hay que pasar la cámara a H.264 desde la app ICSee (lo hace el equipo de GuardiEl).";

/**
 * Video en vivo de una cámara. Pide un pase al backend y abre el reproductor en un WebView.
 * Si se corta, reconecta solo (hasta 5 veces seguidas). Con la app en segundo plano se cierra para no gastar datos.
 */
export function VisorVideo({
  camaraId,
  style,
  compacto = false,
  conSonido = false,
  alSaberSonido,
  alNoPoderSonar,
  conDeteccion = false,
  alDetectar,
}: {
  camaraId: number;
  style?: StyleProp<ViewStyle>;
  compacto?: boolean;
  /** Se escucha la cámara (se puede cambiar sin cortar el video) */
  conSonido?: boolean;
  /** Avisa si la cámara manda sonido */
  alSaberSonido?: (tiene: boolean) => void;
  alNoPoderSonar?: () => void;
  /** Recuadra a las personas (se puede cambiar sin cortar el video) */
  conDeteccion?: boolean;
  /** Cómo va la detección: 0 a 100 mientras se descarga, "lista" o "error" */
  alDetectar?: (estado: number | "lista" | "error") => void;
}) {
  const web = useRef<WebView<object>>(null);
  // Cada conexión usa un pase nuevo: se guarda con el número de intento para el que se pidió
  const [pase, setPase] = useState<{ intento: number; url: string } | null>(null);
  const [estado, setEstado] = useState<Estado>({ tipo: "conectando" });
  const [intento, setIntento] = useState(0);
  const [activa, setActiva] = useState(AppState.currentState === "active");
  const reintentos = useRef(0);
  const temporizador = useRef<ReturnType<typeof setTimeout> | null>(null);
  const url = activa && pase?.intento === intento ? pase.url : null;

  const reconectar = (mensaje: string) => {
    if (temporizador.current) clearTimeout(temporizador.current);
    if (reintentos.current >= MAX_REINTENTOS) {
      setEstado({ tipo: "error", mensaje: `No se pudo conectar con la cámara. ${mensaje}` });
      return;
    }
    reintentos.current += 1;
    setEstado({ tipo: "reconectando" });
    temporizador.current = setTimeout(() => setIntento((n) => n + 1), 1500 * reintentos.current);
  };

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      setActiva(s === "active");
      // Al volver a la app se reconecta con un pase nuevo
      if (s === "active") setIntento((n) => n + 1);
    });
    return () => {
      sub.remove();
      if (temporizador.current) clearTimeout(temporizador.current);
    };
  }, []);

  useEffect(() => {
    if (!activa) return;
    let cancelado = false;
    camaras
      .sesion(camaraId)
      .then((s) => {
        if (!cancelado) setPase({ intento, url: `${WS_BASE}${s.url}` });
      })
      .catch((e) => {
        if (cancelado) return;
        // 4xx o video sin configurar en el servidor: no tiene sentido reintentar solo
        if (e instanceof ApiError && ((e.status >= 400 && e.status < 500) || e.codigo === "video_no_configurado")) {
          setEstado({ tipo: "error", mensaje: mensajeDeError(e) });
        } else reconectar(mensajeDeError(e));
      });
    return () => {
      cancelado = true;
    };
  }, [camaraId, intento, activa]);

  const ponerSonido = (si: boolean) => web.current?.injectJavaScript(`window.ponerSonido && window.ponerSonido(${si}); true;`);
  useEffect(() => {
    ponerSonido(conSonido);
  }, [conSonido]);
  const ponerDeteccion = (si: boolean) => web.current?.injectJavaScript(`window.ponerDeteccion && window.ponerDeteccion(${si}); true;`);
  useEffect(() => {
    ponerDeteccion(conDeteccion);
  }, [conDeteccion]);

  const reintentarAMano = () => {
    reintentos.current = 0;
    setEstado({ tipo: "conectando" });
    setIntento((n) => n + 1);
  };

  const alMensaje = (ev: WebViewMessageEvent) => {
    let m: { tipo?: string; mensaje?: string | null } = {};
    try {
      m = JSON.parse(ev.nativeEvent.data);
    } catch {
      return;
    }
    if (m.tipo === "reproduciendo") {
      reintentos.current = 0;
      setEstado({ tipo: "vivo" });
      // Al reconectar el reproductor es nuevo: arranca en silencio y sin recuadros
      ponerSonido(conSonido);
      ponerDeteccion(conDeteccion);
    } else if (m.tipo === "deteccion") {
      alDetectar?.(m.mensaje === "lista" || m.mensaje === "error" ? m.mensaje : Number(m.mensaje));
    } else if (m.tipo === "sonido") {
      alSaberSonido?.(m.mensaje === "si");
    } else if (m.tipo === "sin_permiso_sonido") {
      alNoPoderSonar?.();
    } else if (m.tipo === "formato") {
      setEstado({ tipo: "error", mensaje: MENSAJE_FORMATO });
      setPase(null);
    } else if (m.tipo === "cerrado" || m.tipo === "error") {
      setPase(null);
      reconectar(m.mensaje ?? "La cámara no responde.");
    }
  };

  return (
    <View style={[estilos.caja, style]}>
      {url ? (
        <WebView
          key={url}
          ref={web}
          source={{ html: htmlReproductor(url), baseUrl: API_URL }}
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
          onError={() => reconectar("Error del reproductor.")}
        />
      ) : null}
      {estado.tipo !== "vivo" ? (
        <View style={estilos.capa} pointerEvents={estado.tipo === "error" ? "auto" : "none"}>
          {estado.tipo === "error" ? (
            <>
              <Icon source="video-off-outline" size={compacto ? 28 : 40} color="#FFFFFF" />
              {!compacto ? <Text style={estilos.texto}>{estado.mensaje}</Text> : null}
              <Button mode="contained-tonal" compact onPress={reintentarAMano} style={{ marginTop: 8 }}>
                Reintentar
              </Button>
            </>
          ) : (
            <>
              <ActivityIndicator color="#FFFFFF" />
              {!compacto ? <Text style={estilos.texto}>{estado.tipo === "reconectando" ? "Reconectando…" : "Conectando con la cámara…"}</Text> : null}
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
