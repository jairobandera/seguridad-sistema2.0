import { useEffect, useState } from "react";
import { Text } from "react-native-paper";
import type { CamaraVigia } from "@/api/tipos";
import { colores } from "@/tema";

/** Debajo del botón, con la alarma armada: qué cámaras vigilan y cuánto falta para que empiecen. */
export function CamarasVigilando({ camaras, desde }: { camaras: CamaraVigia[]; desde?: string | null }) {
  const inicio = desde ? Date.parse(desde) : 0;
  const [ahora, setAhora] = useState(() => Date.now());
  const falta = Math.ceil((inicio - ahora) / 1000);
  useEffect(() => {
    if (falta <= 0) return;
    const t = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [falta]);

  const nombres = (l: CamaraVigia[]) => l.map((c) => c.nombre).join(", ");
  const vigilan = camaras.filter((c) => c.vigila && c.estado === "LISTO");
  const caidas = camaras.filter((c) => c.vigila && c.estado === "CAIDA");
  return (
    <>
      {vigilan.length ? (
        <Text variant="bodyMedium" style={{ marginTop: 8, textAlign: "center" }}>
          {/* Más de 3 minutos sería el reloj del celular mal puesto */}
          {falta > 0 && falta < 180 ? `${nombres(vigilan)}: ${vigilan.length > 1 ? "empiezan" : "empieza"} a vigilar en ${falta} s, para que tengas tiempo de salir.` : `Vigilando: ${nombres(vigilan)}`}
        </Text>
      ) : null}
      {caidas.length ? (
        <Text variant="bodyMedium" style={{ marginTop: 4, color: colores.peligro, textAlign: "center" }}>
          Sin imagen: {nombres(caidas)}
        </Text>
      ) : null}
    </>
  );
}
