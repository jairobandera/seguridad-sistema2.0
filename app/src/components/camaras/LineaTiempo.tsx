import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { IconButton, Text, useTheme } from "react-native-paper";
import { horaDe, type TramoMs } from "@/utils/grabaciones";

const ALTO = 48;
const ACERCAR = [1, 4, 16, 48];
// Cada cuánto se escribe la hora, en minutos: se usa el primero que deje lugar para leerla
const PASOS_MIN = [5, 10, 15, 30, 60, 120, 180, 240, 360];
const ANCHO_ETIQUETA = 44;

interface Props {
  tramos: TramoMs[];
  inicio: number;
  fin: number;
  posicion: number | null;
  /** Cambia cuando se salta a otra hora: la barra se corre para mostrarla */
  salto: number;
  alElegir: (ms: number) => void;
}

/** Barra de tiempo: en color, los momentos con video. Tocar salta a esa hora; con las lupas se ve con más detalle. */
export function LineaTiempo({ tramos, inicio, fin, posicion, salto, alElegir }: Props) {
  const tema = useTheme();
  const barra = useRef<ComponentRef<typeof ScrollView>>(null);
  const [ancho, setAncho] = useState(0);
  const [nivel, setNivel] = useState(0);
  const total = Math.max(1, fin - inicio);
  const largo = ancho * ACERCAR[nivel];
  const px = (ms: number) => ((ms - inicio) / total) * largo;

  // Puede haber cientos de grabaciones por día: las que caen pegadas en la pantalla se dibujan juntas
  const bloques = useMemo(() => {
    const out: { x: number; w: number }[] = [];
    if (!largo) return out;
    for (const t of tramos) {
      const x = ((Math.max(t.desde, inicio) - inicio) / total) * largo;
      const w = Math.max(2, ((Math.min(t.hasta, fin) - inicio) / total) * largo - x);
      const u = out[out.length - 1];
      if (u && x - (u.x + u.w) < 1) u.w = Math.max(u.w, x + w - u.x);
      else out.push({ x, w });
    }
    return out;
  }, [tramos, inicio, fin, total, largo]);

  const marcas = useMemo(() => {
    if (!largo) return [];
    const paso = (PASOS_MIN.find((m) => ((m * 60_000) / total) * largo >= ANCHO_ETIQUETA + 8) ?? 360) * 60_000;
    const out: number[] = [];
    for (let t = Math.ceil(inicio / paso) * paso; t < fin; t += paso) out.push(t);
    return out;
  }, [inicio, fin, total, largo]);

  // Al acercar o saltar, la posición queda a la vista en el medio
  const centro = useRef(inicio);
  useEffect(() => {
    if (posicion !== null) centro.current = posicion;
  }, [posicion]);
  useEffect(() => {
    if (!largo) return;
    const x = ((centro.current - inicio) / total) * largo - ancho / 2;
    const t = setTimeout(() => barra.current?.scrollTo({ x: Math.max(0, x), animated: false }), 50);
    return () => clearTimeout(t);
  }, [largo, ancho, inicio, total, salto]);

  return (
    <View>
      <View style={estilos.encabezado}>
        <Text variant="bodySmall" style={{ flex: 1, color: tema.colors.onSurfaceVariant }}>
          Tocá la barra para ir a esa hora
        </Text>
        <IconButton icon="magnify-minus-outline" size={20} disabled={nivel === 0} onPress={() => setNivel((n) => n - 1)} accessibilityLabel="Alejar la barra" />
        <IconButton
          icon="magnify-plus-outline"
          size={20}
          disabled={nivel === ACERCAR.length - 1}
          onPress={() => setNivel((n) => n + 1)}
          accessibilityLabel="Acercar la barra"
        />
      </View>
      <View onLayout={(e) => setAncho(e.nativeEvent.layout.width)}>
        <ScrollView ref={barra} horizontal showsHorizontalScrollIndicator={nivel > 0} bounces={false}>
          <Pressable
            style={{ width: largo }}
            onPress={(e) => alElegir(inicio + Math.min(1, Math.max(0, e.nativeEvent.locationX / largo)) * total)}
            accessibilityLabel="Barra de tiempo"
          >
            {/* Lo de adentro no recibe toques: así la posición se mide siempre contra la barra entera */}
            <View pointerEvents="none">
              <View style={[estilos.barra, { backgroundColor: tema.colors.surfaceVariant }]}>
                {bloques.map((b) => (
                  <View key={b.x} style={[estilos.bloque, { left: b.x, width: b.w, backgroundColor: tema.colors.primary }]} />
                ))}
                {posicion !== null && posicion >= inicio && posicion <= fin ? (
                  <View style={[estilos.aguja, { left: Math.min(largo - 3, px(posicion)), backgroundColor: tema.colors.error }]} />
                ) : null}
              </View>
              <View style={{ height: 20 }}>
                {marcas.map((t) => (
                  <Text
                    key={t}
                    variant="labelSmall"
                    style={[estilos.marca, { left: Math.min(px(t), largo - ANCHO_ETIQUETA), color: tema.colors.onSurfaceVariant }]}
                  >
                    {horaDe(t, false)}
                  </Text>
                ))}
              </View>
            </View>
          </Pressable>
        </ScrollView>
      </View>
      <View style={estilos.leyenda}>
        <View style={[estilos.muestra, { backgroundColor: tema.colors.primary }]} />
        <Text variant="labelSmall">Con movimiento</Text>
        <View style={[estilos.muestra, { backgroundColor: tema.colors.surfaceVariant, marginLeft: 12 }]} />
        <Text variant="labelSmall">Sin grabación</Text>
      </View>
    </View>
  );
}

const estilos = StyleSheet.create({
  encabezado: { flexDirection: "row", alignItems: "center" },
  barra: { height: ALTO, borderRadius: 6, overflow: "hidden" },
  bloque: { position: "absolute", top: 0, bottom: 0 },
  aguja: { position: "absolute", top: 0, bottom: 0, width: 3 },
  marca: { position: "absolute", top: 3, width: ANCHO_ETIQUETA },
  leyenda: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  muestra: { width: 12, height: 12, borderRadius: 3 },
});
