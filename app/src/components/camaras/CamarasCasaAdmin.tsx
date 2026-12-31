import { useState } from "react";
import { View } from "react-native";
import { Button, Card, Dialog, HelperText, IconButton, List, Portal, SegmentedButtons, Switch, Text } from "react-native-paper";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminCamaras } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";
import { Campo } from "@/components/Campo";
import type { CamaraAdmin } from "@/api/tipos";
import { colores } from "@/tema";
import { fechaBreve } from "@/utils/grabaciones";
import { abrirCamara, tieneGrabaciones } from "./ListaCamaras";
import { SenalWifi } from "./SenalWifi";
import { VaciarMemoria } from "./VaciarMemoria";

const gigas = (bytes: number) => (bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1).replace(".", ",")} GB`);

/** Tarjeta "Cámaras" dentro de una casa en el panel admin: lista, agregar, permiso de la guardia y dirección. */
export function CamarasCasaAdmin({ casaId, tieneGuardia }: { casaId: number; tieneGuardia: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["admin", "camaras", casaId],
    queryFn: () => adminCamaras.deCasa(casaId),
    // Mientras se vacía la memoria externa, se va viendo cuánto falta
    refetchInterval: (x) => (x.state.data?.camaras.some((c) => c.nube?.vaciando) ? 3000 : false),
  });
  const [direccion, setDireccion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [aBorrar, setABorrar] = useState<CamaraAdmin | null>(null);
  const [borrando, setBorrando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const [vaciar, setVaciar] = useState(false);
  const [apagarNube, setApagarNube] = useState(false);
  const [probando, setProbando] = useState(false);
  const [prueba, setPrueba] = useState<{ ok: boolean; mensaje: string } | null>(null);

  const borrar = async () => {
    if (!aBorrar) return;
    setBorrando(true);
    setError(null);
    try {
      await adminCamaras.borrar(aBorrar.id);
      await qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
      qc.invalidateQueries({ queryKey: ["camaras"] });
      setAviso(`La cámara “${aBorrar.nombre}” se borró.`);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setBorrando(false);
      setABorrar(null);
    }
  };

  const ajustar = async (d: { direccionPublica?: string | null; guardiaVeCamaras?: boolean; memoriaExterna?: boolean; memoriaExternaSiempre?: boolean }) => {
    setGuardando(true);
    setError(null);
    try {
      await adminCamaras.ajustes(casaId, d);
      await qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
      qc.invalidateQueries({ queryKey: ["camaras"] });
      setDireccion(null);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setGuardando(false);
    }
  };

  const probarNube = async () => {
    setProbando(true);
    setPrueba(null);
    try {
      setPrueba(await adminCamaras.probarNube());
    } catch (e) {
      setPrueba({ ok: false, mensaje: mensajeDeError(e) });
    } finally {
      setProbando(false);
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
          description={({ color, fontSize }) => (
            <View style={{ gap: 2 }}>
              <Text style={{ color, fontSize }}>
                {`${c.ipLocal} · ${c.puertoRtspExterno ?? c.puertoRtsp}/${c.puertoOnvifExterno ?? c.puertoOnvif ?? "—"}${c.tienePtz ? " · gira" : ""}${c.activa ? "" : " · oculta"}`}
              </Text>
              {tieneGrabaciones(c) ? <SenalWifi camaraId={c.id} nombre={c.nombre} /> : null}
            </View>
          )}
          left={(p) => <List.Icon {...p} icon={c.tienePtz ? "cctv" : "camera-outline"} />}
          right={() => (
            <View style={{ flexDirection: "row" }}>
              <IconButton icon="play-circle-outline" accessibilityLabel="Ver en vivo" onPress={() => abrirCamara(c)} />
              <IconButton
                icon="pencil"
                accessibilityLabel="Editar"
                onPress={() => router.push({ pathname: "/admin/camara/[id]", params: { id: String(c.id), casaId: String(casaId) } })}
              />
              <IconButton icon="delete" iconColor={colores.peligro} accessibilityLabel="Borrar" onPress={() => setABorrar(c)} />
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
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <View style={{ flex: 1 }}>
              <Text variant="bodyLarge">Memoria externa (30 días en la nube)</Text>
              <Text variant="bodySmall">
                {!datos.nubeDisponible
                  ? "Faltan las variables de Backblaze en el servidor"
                  : datos.ajustes.memoriaExterna
                    ? "Prendida: se copia lo que graban las cámaras Testigo / ICSee"
                    : "Apagada: solo la tarjeta de cada cámara"}
              </Text>
            </View>
            <Switch
              value={!!datos.ajustes.memoriaExterna}
              disabled={guardando || (!datos.nubeDisponible && !datos.ajustes.memoriaExterna)}
              onValueChange={(v) => (v ? void ajustar({ memoriaExterna: true }) : setApagarNube(true))}
            />
          </View>
          {datos.ajustes.memoriaExterna && datos.ajustes.memoriaExternaSiempre !== undefined ? (
            <View style={{ gap: 4 }}>
              <SegmentedButtons
                density="small"
                value={datos.ajustes.memoriaExternaSiempre ? "siempre" : "alarma"}
                onValueChange={(v) => void ajustar({ memoriaExternaSiempre: v === "siempre" })}
                buttons={[
                  { value: "alarma", label: "Solo con alarma", disabled: guardando },
                  { value: "siempre", label: "Siempre", disabled: guardando },
                ]}
              />
              <Text variant="bodySmall">
                {datos.ajustes.memoriaExternaSiempre
                  ? "Guarda todo el movimiento, haya o no alarma."
                  : "Guarda mientras la alarma está armada, desde 1 minuto antes hasta 5 después. Si no la arman, no guarda nada."}
              </Text>
            </View>
          ) : null}
          {datos.camaras
            .filter((c) => c.nube && tieneGrabaciones(c) && (datos.ajustes.memoriaExterna || c.nube.bytes > 0))
            .map((c) => (
              <View key={c.id}>
                <Text variant="bodySmall">
                  {c.nombre}: {gigas(c.nube!.bytes)}
                  {c.nube!.vaciando ? " · vaciando…" : ""}
                  {c.nube!.copiaHasta ? ` · copiado hasta ${fechaBreve(c.nube!.copiaHasta.slice(0, 10))} ${c.nube!.copiaHasta.slice(11, 16)}` : " · todavía no se copió nada"}
                </Text>
                {datos.ajustes.memoriaExterna && c.nube!.copiaError ? (
                  <Text variant="bodySmall" style={{ color: colores.peligro }}>
                    {c.nube!.copiaError}
                  </Text>
                ) : null}
              </View>
            ))}
          {datos.camaras.some(tieneGrabaciones) ? (
            <Button mode="text" compact icon="delete-sweep-outline" textColor={colores.peligro} onPress={() => setVaciar(true)} style={{ alignSelf: "flex-start" }}>
              Vaciar memoria
            </Button>
          ) : null}
          {datos.nubeDisponible ? (
            <Button mode="text" compact icon="cloud-check-outline" loading={probando} disabled={probando} onPress={() => void probarNube()} style={{ alignSelf: "flex-start" }}>
              Probar Backblaze
            </Button>
          ) : null}
          {prueba ? (
            <HelperText type={prueba.ok ? "info" : "error"} style={{ paddingHorizontal: 0, ...(prueba.ok ? { color: colores.ok } : {}) }}>
              {prueba.mensaje}
            </HelperText>
          ) : null}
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
          {aviso ? (
            <HelperText type="info" style={{ paddingHorizontal: 0, color: colores.ok }}>
              ✓ {aviso}
            </HelperText>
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

      <Portal>
        <Dialog visible={!!aBorrar} onDismiss={() => !borrando && setABorrar(null)}>
          <Dialog.Title>¿Borrar “{aBorrar?.nombre}”?</Dialog.Title>
          <Dialog.Content>
            <Text>
              {aBorrar?.ipLocal} · puerto {aBorrar?.puertoRtspExterno ?? aBorrar?.puertoRtsp}. La familia deja de verla. La cámara no se toca: se
              puede volver a agregar.
              {aBorrar?.nube?.bytes ? ` También se borran sus grabaciones de la memoria externa (${gigas(aBorrar.nube.bytes)}): eso no se puede deshacer.` : ""}
            </Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setABorrar(null)} disabled={borrando}>
              Cancelar
            </Button>
            <Button textColor={colores.peligro} onPress={() => void borrar()} loading={borrando} disabled={borrando}>
              Borrar
            </Button>
          </Dialog.Actions>
        </Dialog>
        {vaciar && datos ? (
          <VaciarMemoria
            camaras={datos.camaras.filter(tieneGrabaciones)}
            alCerrar={() => setVaciar(false)}
            alVaciar={(mensaje) => {
              setVaciar(false);
              setAviso(mensaje);
              qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
              qc.invalidateQueries({ queryKey: ["grabaciones"] });
            }}
          />
        ) : null}
        <Dialog visible={apagarNube} onDismiss={() => setApagarNube(false)}>
          <Dialog.Title>¿Apagar la memoria externa?</Dialog.Title>
          <Dialog.Content>
            <Text>
              La casa deja de ver sus grabaciones de la nube y no se copia nada nuevo. Lo guardado se borra a los 7 días: si la volvés a prender
              antes, no se pierde.
            </Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setApagarNube(false)}>Cancelar</Button>
            <Button
              textColor={colores.peligro}
              onPress={() => {
                setApagarNube(false);
                void ajustar({ memoriaExterna: false });
              }}
            >
              Apagar
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </Card>
  );
}
