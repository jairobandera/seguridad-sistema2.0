import { useEffect, useState } from "react";
import { Alert, BackHandler, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { ActivityIndicator, Appbar, IconButton, Snackbar, Text, useTheme } from "react-native-paper";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSesion } from "@/store/sesion";
import { VisorVideo } from "@/components/camaras/VisorVideo";
import { abrirGrabaciones } from "@/components/camaras/ListaCamaras";
import { ControlPtz } from "@/components/camaras/ControlPtz";
import { DESCARGA_DETECTOR_MB } from "@/components/camaras/detector";
import { useDeteccion } from "@/store/deteccion";
import { AjustesCamara } from "@/components/camaras/AjustesCamara";
import { SenalWifi } from "@/components/camaras/SenalWifi";

/**
 * Visor de una cámara: video en vivo grande y, si gira, las flechas, el zoom y las posiciones.
 * "Pantalla completa" gira el video 90° para verlo acostado (la app está fija en vertical).
 * El video es el mismo elemento en los dos modos: no se corta al cambiar.
 */
export default function VisorCamara() {
  const { id, nombre, ptz, zoom, casaId } = useLocalSearchParams<{ id: string; nombre?: string; ptz?: string; zoom?: string; casaId?: string }>();
  const usuario = useSesion((s) => s.usuario);
  const tema = useTheme();
  const insets = useSafeAreaInsets();
  const { width: W, height: H } = useWindowDimensions();
  const [completa, setCompleta] = useState(false);
  const [aviso, setAviso] = useState<{ mensaje: string; ok: boolean; en: number } | null>(null);
  const avisar = (mensaje: string, ok: boolean) => setAviso({ mensaje, ok, en: Date.now() });
  // Siempre se entra en silencio
  const [conSonido, setConSonido] = useState(false);
  const [tieneSonido, setTieneSonido] = useState(false);
  const { activa: detecta, descargada, activar } = useDeteccion();
  // null = lista o apagada; número = descargando o preparando
  const [avanceDetector, setAvanceDetector] = useState<number | null>(null);
  const camaraId = Number(id);
  const gira = ptz === "1";
  // Sin zoom óptico (Testigo): no hay lupas, el zoom se hace con los dedos sobre la imagen
  const zoomOptico = zoom !== "0";

  useEffect(() => {
    if (!completa) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setCompleta(false);
      return true;
    });
    return () => sub.remove();
  }, [completa]);

  if (!usuario) return <Redirect href="/" />;
  // La guardia mira y gira; no escucha ni cambia nada de la cámara
  const puedeGuardar = usuario.rol !== "GUARDIA";

  const cambiarDeteccion = () => {
    const prender = () => {
      setAvanceDetector(0);
      activar(true);
    };
    if (detecta) {
      setAvanceDetector(null);
      activar(false);
    } else if (descargada) prender();
    else {
      Alert.alert(
        "Detectar personas",
        `El celular recuadra a las personas mientras mirás la cámara. La primera vez descarga unos ${DESCARGA_DETECTOR_MB} MB y gasta un poco más de batería. Es una ayuda: a veces no reconoce a alguien tapado, lejos o a oscuras.`,
        [
          { text: "Cancelar", style: "cancel" },
          { text: "Activar", onPress: prender },
        ],
      );
    }
  };
  const alDetectar = (estado: number | "lista" | "error") => {
    if (estado === "lista") {
      setAvanceDetector(null);
      if (!descargada) avisar("Detección de personas activada", true);
      useDeteccion.getState().marcarDescargada();
    } else if (estado === "error") {
      setAvanceDetector(null);
      activar(false);
      avisar("No se pudo activar la detección de personas en este celular. Revisá tu internet y probá de nuevo.", false);
    } else setAvanceDetector(estado);
  };

  // Acostado: un rectángulo de H x W girado 90° y centrado en la pantalla
  const estiloVideo = completa
    ? { position: "absolute" as const, width: H, height: W, top: (H - W) / 2, left: (W - H) / 2, transform: [{ rotate: "90deg" }], zIndex: 10 }
    : { width: W, height: (W * 9) / 16 };

  return (
    <View style={{ flex: 1, backgroundColor: completa ? "#000000" : tema.colors.background }}>
      <StatusBar hidden={completa} style={completa ? "light" : "auto"} />
      {!completa ? (
        <Appbar.Header>
          <Appbar.BackAction onPress={() => router.back()} />
          <Appbar.Content title={nombre ?? "Cámara"} />
          {casaId ? (
            <Appbar.Action icon="history" accessibilityLabel="Ver grabaciones" onPress={() => abrirGrabaciones(Number(casaId), camaraId)} />
          ) : null}
          <Appbar.Action icon="fullscreen" accessibilityLabel="Pantalla completa" onPress={() => setCompleta(true)} />
        </Appbar.Header>
      ) : null}

      <View style={estiloVideo}>
        <VisorVideo
          camaraId={camaraId}
          style={StyleSheet.absoluteFill}
          conSonido={conSonido}
          alSaberSonido={setTieneSonido}
          alNoPoderSonar={() => {
            setConSonido(false);
            avisar("El celular no dejó habilitar el sonido. Tocá de nuevo el parlante.", false);
          }}
          conDeteccion={detecta}
          alDetectar={alDetectar}
        />
        <View style={{ position: "absolute", bottom: 2, left: 2, flexDirection: "row", alignItems: "center" }}>
          {tieneSonido && puedeGuardar ? (
            <IconButton
              icon={conSonido ? "volume-high" : "volume-off"}
              iconColor="#FFFFFF"
              containerColor="rgba(0,0,0,0.45)"
              onPress={() => setConSonido((s) => !s)}
              accessibilityLabel={conSonido ? "Silenciar" : "Escuchar"}
            />
          ) : null}
          <IconButton
            icon={detecta ? "account-search" : "account-search-outline"}
            iconColor={detecta ? "#00210E" : "#FFFFFF"}
            containerColor={detecta ? "#3DDC84" : "rgba(0,0,0,0.45)"}
            onPress={cambiarDeteccion}
            accessibilityLabel={detecta ? "Dejar de detectar personas" : "Detectar personas"}
          />
          {detecta && avanceDetector !== null ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(0,0,0,0.55)", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 4 }}>
              <ActivityIndicator size={12} color="#FFFFFF" />
              <Text variant="labelSmall" style={{ color: "#FFFFFF" }}>
                {descargada || avanceDetector >= 100 ? "Preparando…" : `Descargando ${avanceDetector} %`}
              </Text>
            </View>
          ) : null}
        </View>
        {/* En pantalla completa, al lado del botón de salir */}
        <View style={{ position: "absolute", top: completa ? 18 : 8, left: completa ? 60 : 8 }}>
          <SenalWifi camaraId={camaraId} nombre={nombre ?? "Cámara"} sobreVideo />
        </View>
        {completa ? (
          <>
            <IconButton
              icon="fullscreen-exit"
              iconColor="#FFFFFF"
              containerColor="rgba(0,0,0,0.45)"
              style={{ position: "absolute", top: 8, left: 8 }}
              onPress={() => setCompleta(false)}
              accessibilityLabel="Salir de pantalla completa"
            />
            {gira ? (
              <View style={{ position: "absolute", right: 16, bottom: 16 }}>
                <ControlPtz camaraId={camaraId} puedeGuardar={puedeGuardar} compacto conZoom={zoomOptico} alAvisar={avisar} />
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {!completa ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 16 + insets.bottom }}>
          <Text variant="bodySmall" style={{ textAlign: "center", marginBottom: 12, color: tema.colors.onSurfaceVariant }}>
            Pellizcá la imagen para hacer zoom · tocá dos veces para acercar o volver
          </Text>
          {gira ? (
            <>
              <Text variant="bodyMedium" style={{ textAlign: "center", marginBottom: 16, color: tema.colors.onSurfaceVariant }}>
                Mantené apretada una flecha para girar la cámara
              </Text>
              <ControlPtz camaraId={camaraId} puedeGuardar={puedeGuardar} conZoom={zoomOptico} alAvisar={avisar} />
            </>
          ) : (
            <Text variant="bodyMedium" style={{ textAlign: "center", color: tema.colors.onSurfaceVariant }}>
              Esta cámara es fija (no gira).
            </Text>
          )}
          {puedeGuardar ? <AjustesCamara camaraId={camaraId} alAvisar={avisar} /> : null}
        </ScrollView>
      ) : null}

      {/* La clave cambia con cada aviso: si no, el segundo aviso seguido desaparece con el tiempo del primero */}
      <Snackbar
        key={aviso?.en ?? 0}
        visible={!!aviso}
        onDismiss={() => setAviso(null)}
        duration={4000}
        icon="close"
        onIconPress={() => setAviso(null)}
        style={{ zIndex: 20, backgroundColor: aviso?.ok ? "#1B7F3B" : "#B3261E" }}
        theme={{ colors: { inverseOnSurface: "#FFFFFF" } }}
      >
        {aviso ? `${aviso.ok ? "✓" : "✕"} ${aviso.mensaje}` : ""}
      </Snackbar>
    </View>
  );
}
