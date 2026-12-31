import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Button, Icon, SegmentedButtons, Text, useTheme } from "react-native-paper";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { camaras } from "@/api/endpoints";
import type { Camara } from "@/api/tipos";
import { Cargando, ErrorReintentar, Vacio } from "@/components/Estados";
import { FotoCamara } from "./FotoCamara";
import { SenalWifi } from "./SenalWifi";
import { VisorVideo } from "./VisorVideo";

// En el mosaico en vivo, más de 4 videos juntos es demasiado para el celular y los datos
const MAX_EN_VIVO = 4;

/** Las Testigo / ICSee (puerto 34567) no tienen zoom óptico: en el visor se usa el zoom con los dedos */
export const tieneZoomOptico = (c: Pick<Camara, "marca">) => c.marca !== "ICSEE_DVRIP";

/** Solo las que se manejan por el protocolo de ICSee dejan ver su tarjeta SD */
export const tieneGrabaciones = (c: Pick<Camara, "marca">) => c.marca === "ICSEE_DVRIP";

export function abrirGrabaciones(casaId: number, camaraId?: number) {
  router.push({ pathname: "/grabaciones/[casaId]", params: { casaId: String(casaId), ...(camaraId ? { camaraId: String(camaraId) } : {}) } });
}

export function abrirCamara(c: Camara) {
  router.push({
    pathname: "/camara/[id]",
    params: { id: String(c.id), nombre: c.nombre, ptz: c.tienePtz ? "1" : "0", zoom: tieneZoomOptico(c) ? "1" : "0", casaId: tieneGrabaciones(c) ? String(c.casaId) : "" },
  });
}

/** Cámaras de una casa: fotos que se actualizan solas o mosaico en vivo. Tocar una abre el visor. */
export function ListaCamaras({ casaId, vacioDetalle }: { casaId: number; vacioDetalle?: string }) {
  const tema = useTheme();
  const { width } = useWindowDimensions();
  const [modo, setModo] = useState<"fotos" | "vivo">("fotos");
  const q = useQuery({ queryKey: ["camaras", "casa", casaId], queryFn: () => camaras.deCasa(casaId) });

  if (q.isLoading) return <Cargando />;
  if (q.error) return <ErrorReintentar error={q.error} alReintentar={() => void q.refetch()} />;
  const lista = q.data ?? [];
  if (!lista.length) {
    return (
      <Vacio
        icono="cctv-off"
        titulo="Todavía no hay cámaras"
        detalle={vacioDetalle ?? "Las instala el equipo de GuardiEl. Consultanos para sumar cámaras a tu casa."}
      />
    );
  }

  const columnas = lista.length === 1 ? 1 : 2;
  const ancho = (width - 16 * 2 - 12 * (columnas - 1)) / columnas;
  const alto = (ancho * 9) / 16;

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}
    >
      {lista.length > 1 ? (
        <SegmentedButtons
          value={modo}
          onValueChange={(v) => setModo(v as "fotos" | "vivo")}
          buttons={[
            { value: "fotos", label: "Fotos", icon: "image-multiple-outline" },
            { value: "vivo", label: "Todas en vivo", icon: "view-grid-outline" },
          ]}
        />
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {lista.map((c, i) => {
          const enVivo = lista.length === 1 || (modo === "vivo" && i < MAX_EN_VIVO);
          return (
            <Pressable key={c.id} onPress={() => abrirCamara(c)} style={{ width: ancho }}>
              <View style={[estilos.marco, { height: alto, borderRadius: tema.roundness * 2 }]}>
                {enVivo ? (
                  <View style={StyleSheet.absoluteFill} pointerEvents="none">
                    <VisorVideo camaraId={c.id} compacto style={StyleSheet.absoluteFill} />
                  </View>
                ) : (
                  <FotoCamara camaraId={c.id} style={StyleSheet.absoluteFill} />
                )}
                {enVivo ? (
                  <View style={estilos.enVivo}>
                    <View style={estilos.punto} />
                    <Text style={estilos.textoVivo}>EN VIVO</Text>
                  </View>
                ) : null}
              </View>
              <View style={estilos.pie}>
                <Text variant="titleSmall" numberOfLines={1} style={{ flex: 1 }}>
                  {c.nombre}
                </Text>
                {tieneGrabaciones(c) ? <SenalWifi camaraId={c.id} nombre={c.nombre} /> : null}
                {c.tienePtz ? <Icon source="rotate-3d-variant" size={16} color={tema.colors.onSurfaceVariant} /> : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      {lista.some(tieneGrabaciones) ? (
        <Button mode="contained-tonal" icon="history" onPress={() => abrirGrabaciones(casaId)}>
          Ver grabaciones
        </Button>
      ) : null}
      {modo === "vivo" && lista.length > MAX_EN_VIVO ? (
        <Text variant="bodySmall" style={{ textAlign: "center", color: tema.colors.onSurfaceVariant }}>
          Se ven en vivo las primeras {MAX_EN_VIVO}. Tocá cualquier cámara para verla en grande.
        </Text>
      ) : null}
    </ScrollView>
  );
}

const estilos = StyleSheet.create({
  marco: { backgroundColor: "#000000", overflow: "hidden" },
  pie: { flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 6, paddingHorizontal: 2 },
  enVivo: {
    position: "absolute",
    top: 6,
    left: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  punto: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#E53935" },
  textoVivo: { color: "#FFFFFF", fontSize: 10, fontWeight: "700" },
});
