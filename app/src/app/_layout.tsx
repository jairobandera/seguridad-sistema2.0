import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { Stack, ThemeProvider, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { PaperProvider } from "react-native-paper";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import { ApiError, renovarSesion } from "@/api/cliente";
import { marcarCargado, useSesion } from "@/store/sesion";
import { useOscuro } from "@/store/apariencia";
import { conectarTiempoReal } from "@/realtime/socket";
import { registrarPush } from "@/push/notificaciones";
import { AlarmaOverlay } from "@/components/AlarmaOverlay";
import { AvisoActualizacion } from "@/components/AvisoActualizacion";
import { ErrorReintentar } from "@/components/Estados";
import { Bienvenida } from "@/components/Bienvenida";
import { irACamara } from "@/components/camaras/irACamara";
import { rutaInicio } from "@/sesion/acciones";
import { temaClaro, temaNavegacion, temaOscuro } from "@/tema";

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

// Refresca los datos al volver a la app
AppState.addEventListener("change", (s) => focusManager.setFocused(s === "active"));

function Sesion() {
  const cargando = useSesion((s) => s.cargando);
  const usuario = useSesion((s) => s.usuario);
  const refreshToken = useSesion((s) => s.refreshToken);
  const pushRegistrado = useRef(false);
  const [intento, setIntento] = useState(0);
  // La bienvenida se ve al menos un momento, aunque la sesión cargue al instante
  const [bienvenidaVista, setBienvenidaVista] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setBienvenidaVista(true), 900);
    return () => clearTimeout(t);
  }, []);

  // Al abrir la app: si hay sesión guardada, se renueva (trae el usuario actualizado)
  useEffect(() => {
    (async () => {
      useSesion.setState({ cargando: true });
      await useSesion.getState().cargar();
      if (useSesion.getState().refreshToken) await renovarSesion();
      marcarCargado();
    })();
  }, [intento]);

  useEffect(() => {
    if (!usuario) {
      pushRegistrado.current = false;
      return;
    }
    conectarTiempoReal(qc);
    if (!pushRegistrado.current) {
      pushRegistrado.current = true;
      registrarPush();
    }
  }, [usuario]);

  // Tocar una notificación lleva a la pantalla correspondiente
  // (también si la app estaba cerrada: se espera a que cargue la sesión)
  const [tocada, setTocada] = useState<Notifications.NotificationResponse | null>(() =>
    Platform.OS === "web" ? null : Notifications.getLastNotificationResponse(),
  );
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(setTocada);
    return () => sub.remove();
  }, []);
  const rol = usuario?.rol;
  const lista = !cargando && bienvenidaVista;
  useEffect(() => {
    if (!tocada || !rol || !lista) return;
    const { tipo, casaId, camaraId } = (tocada.notification.request.content.data ?? {}) as { tipo?: string; casaId?: number; camaraId?: number };
    const t = setTimeout(() => {
      setTocada(null);
      // Para que no vuelva a abrirse sola la próxima vez
      if (Platform.OS !== "web") Notifications.clearLastNotificationResponse();
      if (rol === "GUARDIA" && (tipo === "ALARMA" || tipo === "OFFLINE")) router.navigate("/guardia/alertas");
      // La disparó una cámara: se abre esa cámara
      else if (rol === "CLIENTE" && tipo === "ALARMA" && casaId && camaraId) void irACamara(casaId, camaraId);
      else if (rol === "CLIENTE") {
        router.navigate(tipo === "ALARMA" || tipo === "OFFLINE" ? "/cliente/actividad" : tipo === "BATERIA" ? "/cliente/dispositivos" : "/cliente");
      }
      else router.navigate(rutaInicio(rol));
    }, 300);
    return () => clearTimeout(t);
  }, [tocada, rol, lista]);

  if (cargando || !bienvenidaVista) return <Bienvenida />;
  // Hay sesión guardada pero no se pudo renovar (sin internet o servidor caído)
  if (!usuario && refreshToken) {
    return (
      <ErrorReintentar
        error={new Error("No se pudo conectar con el servidor. Revisá tu internet.")}
        alReintentar={() => setIntento((n) => n + 1)}
      />
    );
  }

  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <AlarmaOverlay />
      <AvisoActualizacion />
    </>
  );
}

export default function RootLayout() {
  const oscuro = useOscuro();
  const tema = oscuro ? temaOscuro : temaClaro;
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={qc}>
        <PaperProvider theme={tema}>
          <ThemeProvider value={temaNavegacion(tema, oscuro)}>
            <StatusBar style={oscuro ? "light" : "dark"} />
            <Sesion />
          </ThemeProvider>
        </PaperProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
