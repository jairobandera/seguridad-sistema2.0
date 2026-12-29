import { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Appbar, Button, Card, Icon, IconButton, Portal, SegmentedButtons, Snackbar, Text, TouchableRipple, useTheme } from "react-native-paper";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { camaras } from "@/api/endpoints";
import type { Camara, OrigenGrabacion } from "@/api/tipos";
import { useSesion } from "@/store/sesion";
import { Cargando, ErrorReintentar, Vacio } from "@/components/Estados";
import { Selector, type OpcionSelector } from "@/components/Selector";
import { SelectorFecha } from "@/components/SelectorFecha";
import { DescargarVideo } from "@/components/camaras/DescargarVideo";
import { LineaTiempo } from "@/components/camaras/LineaTiempo";
import { tieneGrabaciones } from "@/components/camaras/ListaCamaras";
import { VisorGrabacion, type ControlGrabacion } from "@/components/camaras/VisorGrabacion";
import { aMs, aTexto, fechaBreve, fechaLarga, horaDe, hoyTexto, proximoVideo, sumarDias } from "@/utils/grabaciones";

const origenes = (tieneExterna: boolean): OpcionSelector<OrigenGrabacion>[] => [
  { valor: "INTERNA", texto: "Memoria interna" },
  { valor: "EXTERNA", texto: "Memoria externa", ...(tieneExterna ? {} : { deshabilitada: true, nota: "No incluida en tu plan" }) },
];

const VELOCIDADES = [0.5, 1, 1.5, 2];

const horas = (desde: number, hasta: number): OpcionSelector<number>[] =>
  Array.from({ length: hasta - desde + 1 }, (_, i) => ({ valor: desde + i, texto: `${String(desde + i).padStart(2, "0")}:00` }));

interface Filtro {
  origen: OrigenGrabacion;
  camaraId: number;
  fecha: string;
  desde: number;
  hasta: number;
}

/** Grabaciones de las cámaras de una casa: tarjeta SD de cada cámara o memoria externa (nube). */
export default function Grabaciones() {
  const { casaId, camaraId } = useLocalSearchParams<{ casaId: string; camaraId?: string }>();
  const usuario = useSesion((s) => s.usuario);
  const q = useQuery({ queryKey: ["camaras", "casa", Number(casaId)], queryFn: () => camaras.deCasa(Number(casaId)), enabled: !!usuario });
  if (!usuario) return <Redirect href="/" />;

  const lista = (q.data ?? []).filter(tieneGrabaciones);
  if (lista.length) return <Visor lista={lista} inicial={lista.find((c) => c.id === Number(camaraId)) ?? lista[0]} />;
  return (
    <>
      <Appbar.Header>
        <Appbar.BackAction onPress={() => router.back()} />
        <Appbar.Content title="Grabaciones" />
      </Appbar.Header>
      {q.isLoading ? (
        <Cargando />
      ) : q.error ? (
        <ErrorReintentar error={q.error} alReintentar={() => void q.refetch()} />
      ) : (
        <Vacio icono="cctv-off" titulo="No hay cámaras con grabaciones" detalle="Ninguna cámara de esta casa permite ver su tarjeta desde la app." />
      )}
    </>
  );
}

function Visor({ lista, inicial }: { lista: Camara[]; inicial: Camara }) {
  const tema = useTheme();
  const insets = useSafeAreaInsets();
  const { width: W, height: H } = useWindowDimensions();
  const [form, setForm] = useState<Filtro>({ origen: "INTERNA", camaraId: inicial.id, fecha: hoyTexto(), desde: 0, hasta: 24 });
  const [filtro, setFiltro] = useState<Filtro>(form);
  // Primero se elige qué ver; al aplicar, los filtros quedan resumidos en un renglón
  const [eligiendo, setEligiendo] = useState(true);
  // Lo que se está viendo. `n` cambia en cada salto para abrir el video de nuevo desde ahí
  const [video, setVideo] = useState<{ n: number; desde: string } | null>(null);
  const [posicion, setPosicion] = useState<number | null>(null);
  const [pausado, setPausado] = useState(false);
  const [velocidad, setVelocidad] = useState(1);
  const [mesVisto, setMesVisto] = useState<string | null>(null);
  const [completa, setCompleta] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [descargando, setDescargando] = useState(false);
  // La guardia puede mirar (si el cliente lo permite), pero no llevarse videos
  const puedeDescargar = useSesion((s) => s.usuario?.rol !== "GUARDIA");
  const control = useRef<ControlGrabacion>(null);

  const q = useQuery({
    queryKey: ["grabaciones", filtro.origen, filtro.camaraId, filtro.fecha],
    queryFn: () => camaras.grabaciones(filtro.camaraId, filtro.fecha, filtro.origen),
    enabled: !eligiendo,
    staleTime: 60_000,
    // Volver a la app no tiene que cortar lo que se está viendo ni molestar a la cámara
    refetchOnWindowFocus: false,
    retry: false,
  });

  // Días con grabaciones del mes que se está mirando en el calendario
  const qDias = useQuery({
    queryKey: ["grabaciones", "dias", form.origen, form.camaraId, mesVisto],
    queryFn: () => camaras.diasConGrabaciones(form.camaraId, mesVisto!, form.origen),
    enabled: eligiendo && !!mesVisto,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const leyendaDias = qDias.isFetching
    ? { texto: "Buscando qué días tienen grabaciones…" }
    : qDias.error
      ? { texto: "No se pudo consultar qué días tienen grabaciones" }
      : qDias.data?.dias.length
        ? { texto: "Días con grabaciones", punto: true }
        : { texto: "No hay grabaciones en este mes" };

  const dia = aMs(`${filtro.fecha} 00:00:00`);
  const inicio = dia + filtro.desde * 3_600_000;
  // 24:00 = el último segundo del día
  const fin = Math.min(dia + filtro.hasta * 3_600_000, dia + 86_399_000);
  const tramos = useMemo(
    () => (q.data?.tramos ?? []).map((t) => ({ desde: aMs(t.desde), hasta: aMs(t.hasta) })).filter((t) => t.hasta > inicio && t.desde < fin),
    [q.data, inicio, fin],
  );

  useEffect(() => {
    if (!completa) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setCompleta(false);
      return true;
    });
    return () => sub.remove();
  }, [completa]);

  const cambiar = (d: Partial<Filtro>) => setForm((f) => ({ ...f, ...d }));

  const aplicar = () => {
    setVideo(null);
    setPosicion(null);
    setPausado(false);
    setFiltro(form);
    setEligiendo(false);
  };

  const irA = (ms: number) => {
    const destino = proximoVideo(tramos, Math.max(inicio, ms));
    if (destino === null) return setAviso("No hay más grabaciones después de esa hora");
    if (destino - ms > 60_000) setAviso(`Ahí no hay grabación: sigue a las ${horaDe(destino)}`);
    setPosicion(destino);
    setPausado(false);
    setVideo((v) => ({ n: (v?.n ?? 0) + 1, desde: aTexto(destino) }));
  };

  /** Salto de ±10 s que cae en algo todavía no descargado. Hacia atrás, si no hay video, va al final del anterior. */
  const saltarFuera = (ms: number) => {
    if (posicion !== null && ms < posicion && !tramos.some((t) => t.desde <= ms && t.hasta > ms)) {
      const anterior = tramos.filter((t) => t.hasta <= ms).at(-1);
      if (anterior) return irA(Math.max(anterior.desde, anterior.hasta - 10_000));
    }
    irA(ms);
  };

  const terminar = () => {
    setVideo(null);
    setCompleta(false);
    setAviso("Terminaron las grabaciones de este horario");
  };

  const cambiarFiltros = () => {
    setVideo(null);
    setForm(filtro);
    setEligiendo(true);
  };

  const horario = `${horaDe(inicio, false)} a ${filtro.hasta === 24 ? "24:00" : horaDe(fin, false)}`;
  const nombre = lista.find((c) => c.id === filtro.camaraId)?.nombre ?? "Cámara";
  const memoria = q.data?.memoria;
  const nube = q.data?.nube;
  const externa = filtro.origen === "EXTERNA";
  const opcionesOrigen = origenes(lista.some((c) => c.memoriaExterna));
  const hoy = hoyTexto();
  const estiloVideo = completa
    ? { position: "absolute" as const, width: H, height: W, top: (H - W) / 2, left: (W - H) / 2, transform: [{ rotate: "90deg" }], zIndex: 10 }
    : { width: W, height: (W * 9) / 16 };

  const botones = (color?: string) => (
    <View style={estilos.botones}>
      <IconButton icon="rewind-10" size={30} iconColor={color} disabled={!video} onPress={() => control.current?.saltar(-10)} accessibilityLabel="Atrás 10 segundos" />
      <IconButton
        icon={video && !pausado ? "pause" : "play"}
        size={36}
        mode="contained"
        disabled={!tramos.length}
        onPress={() => (video ? setPausado((p) => !p) : irA(posicion ?? inicio))}
        accessibilityLabel={video && !pausado ? "Pausar" : "Reproducir"}
      />
      <IconButton icon="fast-forward-10" size={30} iconColor={color} disabled={!video} onPress={() => control.current?.saltar(10)} accessibilityLabel="Adelante 10 segundos" />
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: completa ? "#000000" : tema.colors.background }}>
      <StatusBar hidden={completa} style={completa ? "light" : "auto"} />
      {!completa ? (
        <Appbar.Header>
          <Appbar.BackAction onPress={() => router.back()} />
          <Appbar.Content title="Grabaciones" />
          <Appbar.Action icon="fullscreen" disabled={!video} accessibilityLabel="Pantalla completa" onPress={() => setCompleta(true)} />
        </Appbar.Header>
      ) : null}

      {eligiendo ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 16 + insets.bottom }}>
          <Card mode="outlined">
            <Card.Content style={{ gap: 12 }}>
              <Selector etiqueta="Guardado en" valor={form.origen} opciones={opcionesOrigen} alCambiar={(origen) => cambiar({ origen })} />
              <Selector
                etiqueta="Cámara"
                valor={form.camaraId}
                opciones={lista.map((c) => ({ valor: c.id, texto: c.nombre }))}
                alCambiar={(id) => cambiar({ camaraId: id })}
              />
              <SelectorFecha
                etiqueta="Fecha"
                valor={form.fecha}
                minima={sumarDias(hoy, -90)}
                maxima={hoy}
                alCambiar={(fecha) => cambiar({ fecha })}
                alVerMes={setMesVisto}
                marcados={qDias.data?.dias}
                leyenda={leyendaDias}
              />
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Selector
                  etiqueta="Desde"
                  valor={form.desde}
                  opciones={horas(0, 23)}
                  alCambiar={(desde) => cambiar({ desde, hasta: Math.max(form.hasta, desde + 1) })}
                  style={{ flex: 1 }}
                />
                <Selector etiqueta="Hasta" valor={form.hasta} opciones={horas(form.desde + 1, 24)} alCambiar={(hasta) => cambiar({ hasta })} style={{ flex: 1 }} />
              </View>
              <Button mode="contained" icon="check" onPress={aplicar}>
                Aplicar
              </Button>
            </Card.Content>
          </Card>
        </ScrollView>
      ) : null}

      {!eligiendo && !completa ? (
        <TouchableRipple onPress={cambiarFiltros} accessibilityLabel="Cambiar cámara, fecha u horario">
          <View style={estilos.resumen}>
            <Icon source="tune-variant" size={20} color={tema.colors.primary} />
            <Text variant="bodyMedium" style={{ flex: 1 }} numberOfLines={2}>
              {[opcionesOrigen.find((o) => o.valor === filtro.origen)?.texto, nombre, fechaLarga(filtro.fecha), horario].join(" · ")}
            </Text>
            <Text variant="labelLarge" style={{ color: tema.colors.primary }}>
              Cambiar
            </Text>
          </View>
        </TouchableRipple>
      ) : null}

      {!eligiendo ? (
        <View style={[estiloVideo, { backgroundColor: "#000000" }]}>
          {video ? (
            <VisorGrabacion
              key={video.n}
              ref={control}
              camaraId={filtro.camaraId}
              origen={filtro.origen}
              desde={video.desde}
              hasta={aTexto(fin)}
              pausado={pausado}
              velocidad={velocidad}
              alAvanzar={setPosicion}
              alSaltarFuera={saltarFuera}
              alTerminar={terminar}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <Pressable
              style={[StyleSheet.absoluteFill, estilos.centro]}
              disabled={!tramos.length}
              onPress={() => irA(posicion ?? inicio)}
              accessibilityLabel="Reproducir"
            >
              <Icon source={tramos.length ? "play-circle-outline" : "filmstrip-off"} size={56} color="#FFFFFF" />
              {!q.isFetching && !q.error && !tramos.length ? <Text style={{ color: "#FFFFFF", marginTop: 8 }}>Sin grabaciones para mostrar</Text> : null}
            </Pressable>
          )}
          {video && posicion !== null ? (
            <View style={estilos.reloj} pointerEvents="none">
              <Text style={estilos.textoReloj}>
                {fechaBreve(filtro.fecha)} {horaDe(posicion)}
              </Text>
            </View>
          ) : null}
          {completa ? (
            <>
              <IconButton
                icon="fullscreen-exit"
                iconColor="#FFFFFF"
                containerColor="rgba(0,0,0,0.45)"
                style={{ position: "absolute", top: 8, right: 8 }}
                onPress={() => setCompleta(false)}
                accessibilityLabel="Salir de pantalla completa"
              />
              <View style={estilos.botonesCompleta}>{botones("#FFFFFF")}</View>
              <Button
                mode="contained-tonal"
                compact
                style={estilos.velocidadCompleta}
                onPress={() => setVelocidad(VELOCIDADES[(VELOCIDADES.indexOf(velocidad) + 1) % VELOCIDADES.length])}
                accessibilityLabel={`Velocidad ${velocidad}x. Tocar para cambiar`}
              >
                {velocidad}x
              </Button>
            </>
          ) : null}
        </View>
      ) : null}

      {!eligiendo && !completa ? (
        <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 16 + insets.bottom }}>
          {q.isFetching && !q.data ? (
            <Text style={estilos.mensaje}>{externa ? "Buscando grabaciones…" : "Buscando grabaciones en la cámara…"}</Text>
          ) : q.error ? (
            <View style={{ height: 180 }}>
              <ErrorReintentar error={q.error} alReintentar={() => void q.refetch()} />
            </View>
          ) : memoria === null && !externa ? (
            <Text style={estilos.mensaje}>Esta cámara no tiene tarjeta de memoria o no la reconoce. Revisá que esté bien puesta.</Text>
          ) : tramos.length ? (
            <>
              {botones()}
              <SegmentedButtons
                density="small"
                value={String(velocidad)}
                onValueChange={(x) => setVelocidad(Number(x))}
                buttons={VELOCIDADES.map((x) => ({ value: String(x), label: x === 1 ? "Normal" : `${x}x`, accessibilityLabel: `Velocidad ${x}x` }))}
              />
              <LineaTiempo key={`${inicio}-${fin}`} tramos={tramos} inicio={inicio} fin={fin} posicion={posicion} alElegir={irA} />
              {puedeDescargar ? (
                <Button
                  mode="contained-tonal"
                  icon="download"
                  onPress={() => {
                    setPausado(true);
                    setDescargando(true);
                  }}
                >
                  Descargar una parte
                </Button>
              ) : null}
            </>
          ) : (
            <Text style={estilos.mensaje}>
              {externa
                ? `No hay nada guardado de ${nombre}: ${fechaLarga(filtro.fecha).toLowerCase()}, de ${horario}.`
                : `${nombre} no grabó nada: ${fechaLarga(filtro.fecha).toLowerCase()}, de ${horario}.`}
            </Text>
          )}

          {nube ? (
            <Text variant="bodySmall" style={{ textAlign: "center", color: tema.colors.onSurfaceVariant }}>
              {nube.desde ? `Hay grabaciones desde el ${fechaBreve(nube.desde.slice(0, 10))}` : "Todavía no se copió nada"}
              {nube.copiadoHasta ? `, copiadas hasta el ${fechaBreve(nube.copiadoHasta.slice(0, 10))} a las ${nube.copiadoHasta.slice(11, 16)}` : ""}.
              Se guardan hasta {nube.dias} días{nube.soloConAlarma ? ", solo mientras la alarma está armada" : ""}.
            </Text>
          ) : null}

          {memoria ? (
            <Text variant="bodySmall" style={{ textAlign: "center", color: tema.colors.onSurfaceVariant }}>
              {memoria.desde ? `Hay grabaciones desde el ${fechaBreve(memoria.desde.slice(0, 10))}. ` : ""}
              Tarjeta de {Math.round(memoria.totalMb / 1024)} GB: cuando se llena, la cámara borra lo más viejo.
            </Text>
          ) : null}
        </ScrollView>
      ) : null}

      {descargando ? (
        <Portal>
          <DescargarVideo
            camaraId={filtro.camaraId}
            origen={filtro.origen}
            sugerido={Math.round((posicion ?? tramos[0]?.desde ?? inicio) / 1000) * 1000}
            minimo={dia}
            maximo={dia + 86_399_000}
            alCerrar={() => setDescargando(false)}
          />
        </Portal>
      ) : null}

      <Snackbar visible={!!aviso} onDismiss={() => setAviso(null)} duration={3500} style={{ zIndex: 20 }}>
        {aviso}
      </Snackbar>
    </View>
  );
}

const estilos = StyleSheet.create({
  centro: { alignItems: "center", justifyContent: "center" },
  botones: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  botonesCompleta: { position: "absolute", bottom: 8, left: 0, right: 0 },
  velocidadCompleta: { position: "absolute", bottom: 20, right: 16 },
  reloj: { position: "absolute", top: 8, left: 8, backgroundColor: "rgba(0,0,0,0.55)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4 },
  textoReloj: { color: "#FFFFFF", fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  resumen: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 12 },
  mensaje: { textAlign: "center", paddingVertical: 16 },
});
