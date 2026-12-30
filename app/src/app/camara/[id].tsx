import { useEffect, useState } from "react";
import { BackHandler, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Appbar, IconButton, Snackbar, Text, useTheme } from "react-native-paper";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSesion } from "@/store/sesion";
import { VisorVideo } from "@/components/camaras/VisorVideo";
import { abrirGrabaciones } from "@/components/camaras/ListaCamaras";
import { ControlPtz } from "@/components/camaras/ControlPtz";
import { AjustesCamara } from "@/components/camaras/AjustesCamara";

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
        />
        {tieneSonido && puedeGuardar ? (
          <IconButton
            icon={conSonido ? "volume-high" : "volume-off"}
            iconColor="#FFFFFF"
            containerColor="rgba(0,0,0,0.45)"
            style={{ position: "absolute", bottom: 8, left: 8 }}
            onPress={() => setConSonido((s) => !s)}
            accessibilityLabel={conSonido ? "Silenciar" : "Escuchar"}
          />
        ) : null}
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
