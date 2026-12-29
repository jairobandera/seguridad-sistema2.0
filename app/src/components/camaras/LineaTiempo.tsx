import { useMemo, useRef, useState } from "react";
import { StyleSheet, View, type GestureResponderEvent } from "react-native";
import { IconButton, Text, useTheme } from "react-native-paper";
import { horaDe, type TramoMs } from "@/utils/grabaciones";

const ALTO = 56;
/** Lo más cerca que se puede ver: 2 minutos en todo el ancho */
const MINIMO_MS = 2 * 60_000;
const PASO_LUPA = 3;
// Cada cuánto se escribe la hora, en segundos: se usa el primero que deje lugar para leerla
const PASOS_SEG = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600];
const ANCHO_ETIQUETA = 52;
/** Hasta acá es un toque; más lejos, un arrastre */
const TOQUE_PX = 8;

interface Props {
  tramos: TramoMs[];
  inicio: number;
  fin: number;
  posicion: number | null;
  alElegir: (ms: number) => void;
}

/** Desde qué hora y cuánto tiempo se ve en la barra */
interface Ventana {
  ini: number;
  largo: number;
}

interface Gesto {
  /** Borde izquierdo de la barra en la pantalla */
  borde: number;
  dedos: number;
  /** Dónde estaba el dedo (o el medio de los dos) y qué hora había ahí al empezar */
  x: number;
  hora: number;
  distancia: number;
  largo: number;
  fueToque: boolean;
}

/**
 * Barra de tiempo: en color, los momentos con video. Tocar salta a esa hora. Con dos dedos (o las lupas) se acerca
 * hasta ver los segundos, y con un dedo se corre.
 */
export function LineaTiempo({ tramos, inicio, fin, posicion, alElegir }: Props) {
  const tema = useTheme();
  const total = Math.max(1, fin - inicio);
  const minimo = Math.min(MINIMO_MS, total);
  const [ancho, setAncho] = useState(0);
  const [ventana, setVentana] = useState<Ventana>({ ini: inicio, largo: total });
  const [anterior, setAnterior] = useState(posicion);
  const gesto = useRef<Gesto | null>(null);

  const ver = (ini: number, largo: number) => {
    const l = Math.min(total, Math.max(minimo, largo));
    setVentana({ ini: Math.min(fin - l, Math.max(inicio, ini)), largo: l });
  };
  const { ini, largo } = ventana;
  const seVe = (ms: number | null) => ms !== null && ms >= ini && ms <= ini + largo;

  // La barra acompaña al video, salvo que la persona la haya corrido para mirar otra parte
  if (posicion !== anterior) {
    setAnterior(posicion);
    if (posicion !== null && !seVe(posicion) && (anterior === null || seVe(anterior) || Math.abs(posicion - anterior) > 15_000)) {
      ver(posicion - largo / 4, largo);
    }
  }

  const lupa = (factor: number) => {
    const centro = posicion !== null && seVe(posicion) ? posicion : ini + largo / 2;
    ver(centro - (largo * factor) / 2, largo * factor);
  };

  const px = (ms: number) => ((ms - ini) / largo) * ancho;
  const horaEn = (x: number) => ini + (Math.min(ancho, Math.max(0, x)) / ancho) * largo;

  const medir = (e: GestureResponderEvent) => {
    const t = e.nativeEvent.touches;
    if (t.length >= 2) return { dedos: 2, x: (t[0].pageX + t[1].pageX) / 2, distancia: Math.max(20, Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY)) };
    return { dedos: 1, x: t[0]?.pageX ?? e.nativeEvent.pageX, distancia: 0 };
  };
  const alApoyar = (e: GestureResponderEvent) => {
    const m = medir(e);
    const borde = e.nativeEvent.pageX - e.nativeEvent.locationX;
    gesto.current = { ...m, borde, hora: horaEn(m.x - borde), largo, fueToque: m.dedos === 1 };
  };
  const alMover = (e: GestureResponderEvent) => {
    const g = gesto.current;
    if (!g || !ancho) return;
    const m = medir(e);
    if (m.dedos !== g.dedos) {
      // Se sumó o se levantó un dedo: se sigue desde acá, sin saltos
      gesto.current = { ...g, ...m, hora: horaEn(m.x - g.borde), largo, fueToque: false };
      return;
    }
    if (g.fueToque && Math.abs(m.x - g.x) < TOQUE_PX) return;
    g.fueToque = false;
    const nuevo = m.dedos === 2 ? Math.min(total, Math.max(minimo, (g.largo * g.distancia) / m.distancia)) : largo;
    ver(g.hora - ((m.x - g.borde) / ancho) * nuevo, nuevo);
  };
  const alSoltar = () => {
    const g = gesto.current;
    gesto.current = null;
    if (g?.fueToque && ancho) alElegir(g.hora);
  };

  // Puede haber cientos de grabaciones por día: las que caen pegadas en la pantalla se dibujan juntas
  const bloques = useMemo(() => {
    const out: { x: number; w: number }[] = [];
    if (!ancho) return out;
    for (const t of tramos) {
      if (t.hasta <= ini || t.desde >= ini + largo) continue;
      const x = ((Math.max(t.desde, ini) - ini) / largo) * ancho;
      const w = Math.max(2, ((Math.min(t.hasta, ini + largo) - ini) / largo) * ancho - x);
      const u = out[out.length - 1];
      if (u && x - (u.x + u.w) < 1) u.w = Math.max(u.w, x + w - u.x);
      else out.push({ x, w });
    }
    return out;
  }, [tramos, ini, largo, ancho]);

  const { marcas, conSegundos } = useMemo(() => {
    const out: number[] = [];
    if (!ancho) return { marcas: out, conSegundos: false };
    const paso = (PASOS_SEG.find((s) => ((s * 1000) / largo) * ancho >= ANCHO_ETIQUETA + 6) ?? 21600) * 1000;
    // La que no entra entera contra el borde derecho no se escribe
    for (let t = Math.ceil(ini / paso) * paso; ((t - ini) / largo) * ancho <= ancho - ANCHO_ETIQUETA + 8; t += paso) out.push(t);
    return { marcas: out, conSegundos: paso < 60_000 };
  }, [ini, largo, ancho]);

  return (
    <View>
      <View style={estilos.encabezado}>
        <Text variant="bodySmall" style={{ flex: 1, color: tema.colors.onSurfaceVariant }}>
          Tocá una hora · Acercá con dos dedos
        </Text>
        <IconButton icon="magnify-minus-outline" size={22} disabled={largo >= total} onPress={() => lupa(PASO_LUPA)} accessibilityLabel="Alejar la barra" />
        <IconButton icon="magnify-plus-outline" size={22} disabled={largo <= minimo} onPress={() => lupa(1 / PASO_LUPA)} accessibilityLabel="Acercar la barra" />
      </View>
      <View
        onLayout={(e) => setAncho(e.nativeEvent.layout.width)}
        accessibilityLabel="Barra de tiempo"
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={alApoyar}
        onResponderMove={alMover}
        onResponderRelease={alSoltar}
        onResponderTerminate={() => {
          gesto.current = null;
        }}
      >
        {/* Lo de adentro no recibe toques: así la posición se mide siempre contra la barra entera */}
        <View pointerEvents="none">
          <View style={[estilos.barra, { backgroundColor: tema.colors.surfaceVariant }]}>
            {bloques.map((b) => (
              <View key={b.x} style={[estilos.bloque, { left: b.x, width: b.w, backgroundColor: tema.colors.primary }]} />
            ))}
            {posicion !== null && seVe(posicion) ? (
              <View style={[estilos.aguja, { left: Math.min(ancho - 3, px(posicion)), backgroundColor: tema.colors.error }]} />
            ) : null}
          </View>
          <View style={estilos.horas}>
            {marcas.map((t) => (
              <Text
                key={t}
                variant="labelSmall"
                numberOfLines={1}
                style={[estilos.marca, { left: px(t), color: tema.colors.onSurfaceVariant }]}
              >
                {horaDe(t, conSegundos)}
              </Text>
            ))}
          </View>
        </View>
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
  horas: { height: 20, overflow: "hidden" },
  marca: { position: "absolute", top: 3, width: ANCHO_ETIQUETA },
  leyenda: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  muestra: { width: 12, height: 12, borderRadius: 3 },
});
