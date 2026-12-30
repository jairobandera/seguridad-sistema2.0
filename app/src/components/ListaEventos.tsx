import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, SectionList, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Divider, Icon, Text, useTheme } from "react-native-paper";
import { useFocusEffect } from "expo-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { Evento, Pagina } from "@/api/tipos";
import { EventoItem } from "./EventoItem";
import { Cargando, ErrorReintentar, Vacio } from "./Estados";
import { dia } from "@/utils/formato";

interface Props {
  queryKey: unknown[];
  cargar: (cursor?: number) => Promise<Pagina<Evento>>;
  mostrarCasa?: boolean;
  /** Cada día se muestra u oculta tocándolo. Al entrar se ve solo el de hoy */
  plegable?: boolean;
}

interface Dia {
  clave: string;
  title: string;
  eventos: Evento[];
}

// Días que se traen al entrar y cada vez que se piden más
const DIAS_POR_TANDA = 7;

const claveDia = (fecha: Date) => fecha.toDateString();

/** Lista de eventos paginada y agrupada por día. */
export function ListaEventos({ queryKey, cargar, mostrarCasa, plegable = false }: Props) {
  const tema = useTheme();
  const [elegidos, setElegidos] = useState<Record<string, boolean>>({});
  const [diasPedidos, setDiasPedidos] = useState(DIAS_POR_TANDA);
  const q = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => cargar(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (ultima) => ultima.siguiente ?? undefined,
  });
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = q;

  // Al salir de la pantalla vuelve a quedar solo hoy a la vista
  useFocusEffect(useCallback(() => () => setElegidos({}), []));

  const hoy = claveDia(new Date());
  const dias = useMemo(() => {
    const porDia = new Map<string, Dia>();
    if (plegable) porDia.set(hoy, { clave: hoy, title: "Hoy", eventos: [] });
    // Por fecha y no por orden de llegada: la placa puede mandar tarde lo que pasó sin conexión
    const eventos = (q.data?.pages.flatMap((p) => p.items) ?? []).sort((a, b) => b.fechaHora.localeCompare(a.fechaHora) || b.id - a.id);
    for (const ev of eventos) {
      const clave = claveDia(new Date(ev.fechaHora));
      const grupo = porDia.get(clave);
      if (grupo) grupo.eventos.push(ev);
      else porDia.set(clave, { clave, title: dia(ev.fechaHora), eventos: [ev] });
    }
    return [...porDia.values()];
  }, [q.data, plegable, hoy]);

  const abierto = (clave: string) => !plegable || (elegidos[clave] ?? clave === hoy);

  // Con los días ocultos no hay nada que deslizar: se traen más hasta completar los días pedidos. El último día
  // puede venir cortado, así que si está a la vista se sigue hasta que aparezca el anterior
  const ultimo = dias[dias.length - 1];
  const faltan = plegable && !!ultimo && (dias.length < diasPedidos || abierto(ultimo.clave));
  const traerMas = faltan && hasNextPage && !isFetching && !isFetchNextPageError;
  useEffect(() => {
    if (traerMas) void fetchNextPage();
  }, [traerMas, fetchNextPage]);

  if (q.isLoading) return <Cargando />;
  if (q.error && !q.data) return <ErrorReintentar error={q.error} alReintentar={q.refetch} />;
  if (!dias.some((d) => d.eventos.length)) return <Vacio icono="history" titulo="Todavía no hay movimientos" />;

  const estiloTitulo = { color: tema.colors.primary, textTransform: "capitalize" as const };
  const pedirMas = () => {
    setDiasPedidos(dias.length + DIAS_POR_TANDA);
    if (isFetchNextPageError) void fetchNextPage();
  };

  return (
    <SectionList
      sections={dias.map((d) => ({ ...d, data: abierto(d.clave) ? d.eventos : [] }))}
      keyExtractor={(e) => String(e.id)}
      renderItem={({ item }) => <EventoItem evento={item} mostrarCasa={mostrarCasa} />}
      renderSectionHeader={({ section }) =>
        plegable ? (
          <Pressable
            onPress={() => setElegidos((e) => ({ ...e, [section.clave]: !abierto(section.clave) }))}
            accessibilityRole="button"
            accessibilityState={{ expanded: abierto(section.clave) }}
            accessibilityLabel={`${abierto(section.clave) ? "Ocultar" : "Mostrar"} ${section.title}`}
            style={[estilos.dia, { backgroundColor: tema.colors.background, borderBottomColor: tema.colors.outlineVariant }]}
          >
            <Text variant="labelLarge" style={[estiloTitulo, { flex: 1 }]}>
              {section.title}
            </Text>
            {/* Abajo = a la vista, arriba = oculto */}
            <Icon source={abierto(section.clave) ? "chevron-down" : "chevron-up"} size={24} color={tema.colors.primary} />
          </Pressable>
        ) : (
          <Text variant="labelLarge" style={[estiloTitulo, { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 4, backgroundColor: tema.colors.background }]}>
            {section.title}
          </Text>
        )
      }
      renderSectionFooter={({ section }) =>
        plegable && !section.eventos.length && abierto(section.clave) ? (
          <Text variant="bodyMedium" style={{ padding: 16, color: tema.colors.onSurfaceVariant }}>
            Sin movimientos por ahora.
          </Text>
        ) : null
      }
      ItemSeparatorComponent={Divider}
      stickySectionHeadersEnabled
      onEndReached={() => !plegable && hasNextPage && !q.isFetchingNextPage && fetchNextPage()}
      onEndReachedThreshold={0.4}
      refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} />}
      ListFooterComponent={
        q.isFetchingNextPage ? (
          <ActivityIndicator style={{ margin: 16 }} />
        ) : plegable && hasNextPage ? (
          <Button onPress={pedirMas} style={{ margin: 16 }}>
            Ver días anteriores
          </Button>
        ) : (
          <View style={{ height: 24 }} />
        )
      }
    />
  );
}

const estilos = StyleSheet.create({
  dia: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
});
