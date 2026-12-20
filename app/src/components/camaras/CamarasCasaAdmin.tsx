import { useState } from "react";
import { View } from "react-native";
import { Button, Card, HelperText, IconButton, List, Switch, Text } from "react-native-paper";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminCamaras } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";
import { Campo } from "@/components/Campo";
import { abrirCamara } from "./ListaCamaras";

/** Tarjeta "Cámaras" dentro de una casa en el panel admin: lista, agregar, permiso de la guardia y dirección. */
export function CamarasCasaAdmin({ casaId, tieneGuardia }: { casaId: number; tieneGuardia: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin", "camaras", casaId], queryFn: () => adminCamaras.deCasa(casaId) });
  const [direccion, setDireccion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const ajustar = async (d: { direccionPublica?: string | null; guardiaVeCamaras?: boolean }) => {
    setGuardando(true);
    setError(null);
    try {
      await adminCamaras.ajustes(casaId, d);
      await qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
      setDireccion(null);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setGuardando(false);
    }
  };

  const datos = q.data;
  const dirActual = direccion ?? datos?.ajustes.direccionPublica ?? "";

  return (
    <Card>
      <Card.Title title="Cámaras" subtitle={datos ? `${datos.camaras.length} cargadas` : undefined} />
      {q.error ? (
        <Card.Content>
          <HelperText type="error">{mensajeDeError(q.error)}</HelperText>
        </Card.Content>
      ) : null}
      {datos && !datos.videoDisponible ? (
        <Card.Content>
          <HelperText type="error" style={{ paddingHorizontal: 0 }}>
            El servidor todavía no tiene go2rtc configurado: el video no va a andar (el giro sí). Ver docs/GUIA_CAMARAS.md.
          </HelperText>
        </Card.Content>
      ) : null}
      {datos?.camaras.map((c) => (
        <List.Item
          key={c.id}
          title={c.nombre}
          description={`${c.ipLocal} · ${c.puertoRtspExterno ?? c.puertoRtsp}/${c.puertoOnvifExterno ?? c.puertoOnvif ?? "—"}${c.tienePtz ? " · gira" : ""}${c.activa ? "" : " · oculta"}`}
          left={(p) => <List.Icon {...p} icon={c.tienePtz ? "cctv" : "camera-outline"} />}
          right={() => (
            <View style={{ flexDirection: "row" }}>
              <IconButton icon="play-circle-outline" accessibilityLabel="Ver en vivo" onPress={() => abrirCamara(c)} />
              <IconButton
                icon="pencil"
                accessibilityLabel="Editar"
                onPress={() => router.push({ pathname: "/admin/camara/[id]", params: { id: String(c.id), casaId: String(casaId) } })}
              />
            </View>
          )}
        />
      ))}
      {datos ? (
        <Card.Content style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}>
              <Text variant="bodyLarge">La guardia puede ver las cámaras</Text>
              <Text variant="bodySmall">{tieneGuardia ? "Apagado: solo las ve la familia" : "Esta casa no tiene guardia"}</Text>
            </View>
            <Switch
              value={datos.ajustes.guardiaVeCamaras}
              disabled={guardando || !tieneGuardia}
              onValueChange={(v) => void ajustar({ guardiaVeCamaras: v })}
            />
          </View>
          <Campo
            label="Dirección pública (opcional: DDNS o IP fija)"
            mode="outlined"
            dense
            value={dirActual}
            onChangeText={setDireccion}
            autoCapitalize="none"
            placeholder={datos.ajustes.ipPublicaPlaca ?? "micasa.ddns.net"}
          />
          <HelperText type="info" style={{ paddingHorizontal: 0 }}>
            {datos.ajustes.ipPublicaPlaca
              ? `Vacío = la IP de la casa que ve la placa (ahora ${datos.ajustes.ipPublicaPlaca}).`
              : "La placa todavía no informó la IP de la casa: sin dirección, el servidor usa la IP local (solo sirve en la misma red)."}
          </HelperText>
          {direccion !== null && direccion !== (datos.ajustes.direccionPublica ?? "") ? (
            <Button mode="contained-tonal" compact loading={guardando} onPress={() => void ajustar({ direccionPublica: direccion.trim() || null })}>
              Guardar dirección
            </Button>
          ) : null}
          <HelperText type="error" visible={!!error} style={{ paddingHorizontal: 0 }}>
            {error}
          </HelperText>
        </Card.Content>
      ) : null}
      <Card.Actions>
        <Button
          icon="cctv"
          onPress={() => router.push({ pathname: "/admin/camara/[id]", params: { id: "nueva", casaId: String(casaId) } })}
        >
          Agregar cámara
        </Button>
      </Card.Actions>
    </Card>
  );
}
