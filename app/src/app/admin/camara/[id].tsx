import { useState } from "react";
import { ScrollView, View } from "react-native";
import { Appbar, Button, Card, Chip, Dialog, HelperText, Icon, Portal, SegmentedButtons, Switch, Text, useTheme } from "react-native-paper";
import { router, useLocalSearchParams } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { adminCamaras, type DatosCamara } from "@/api/endpoints";
import { mensajeDeError } from "@/api/cliente";
import type { CalidadCamara, CamaraAdmin, CodigoMarca, ResultadoPruebaCamara } from "@/api/tipos";
import { Campo } from "@/components/Campo";
import { Cargando } from "@/components/Estados";
import { colores } from "@/tema";

/** Lo que se conoce de cada marca (igual que backend/src/modules/camaras/marcas.ts). */
const MARCAS: { codigo: CodigoMarca; nombre: string; rtsp: number; onvif: number | null; usuario: string }[] = [
  // ICSee nuevas (Testigo T889): solo puerto 34567, video y giro por ahí
  { codigo: "ICSEE_DVRIP", nombre: "Testigo / ICSee", rtsp: 34567, onvif: null, usuario: "" },
  { codigo: "ICSEE", nombre: "ICSee con RTSP/ONVIF", rtsp: 554, onvif: 8899, usuario: "admin" },
  { codigo: "HIKVISION", nombre: "Hikvision / Ezviz", rtsp: 554, onvif: 80, usuario: "admin" },
  { codigo: "DAHUA", nombre: "Dahua / Imou", rtsp: 554, onvif: 80, usuario: "admin" },
  { codigo: "TAPO", nombre: "TP-Link Tapo", rtsp: 554, onvif: 2020, usuario: "" },
  { codigo: "ONVIF", nombre: "Otra (ONVIF)", rtsp: 554, onvif: 80, usuario: "admin" },
  { codigo: "RTSP", nombre: "Solo video (RTSP)", rtsp: 554, onvif: null, usuario: "admin" },
];

export default function PantallaCamara() {
  const { id, casaId } = useLocalSearchParams<{ id: string; casaId: string }>();
  const nueva = id === "nueva";
  const q = useQuery({ queryKey: ["admin", "camaras", Number(casaId)], queryFn: () => adminCamaras.deCasa(Number(casaId)) });
  if (q.isLoading) return <Cargando />;
  const camara = nueva ? null : (q.data?.camaras.find((c) => c.id === Number(id)) ?? null);
  return <FormCamara key={camara?.id ?? "nueva"} casaId={Number(casaId)} camara={camara} />;
}

const numeroONull = (t: string): number | null => (t.trim() ? Number(t.trim()) : null);
const texto = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

function FormCamara({ casaId, camara }: { casaId: number; camara: CamaraAdmin | null }) {
  const nueva = !camara;
  const qc = useQueryClient();
  const tema = useTheme();
  const [nombre, setNombre] = useState(camara?.nombre ?? "");
  const [marca, setMarca] = useState<CodigoMarca>(camara?.marca ?? "ICSEE_DVRIP");
  const [ipLocal, setIpLocal] = useState(camara?.ipLocal ?? "192.168.1.");
  const [usuario, setUsuario] = useState(camara?.usuario ?? "");
  const [password, setPassword] = useState("");
  const [cambiarPassword, setCambiarPassword] = useState(nueva);
  const [verPassword, setVerPassword] = useState(false);
  const [puertoRtsp, setPuertoRtsp] = useState(texto(camara?.puertoRtsp ?? 34567));
  const [puertoOnvif, setPuertoOnvif] = useState(texto(camara ? camara.puertoOnvif : null));
  const [rtspExterno, setRtspExterno] = useState(texto(camara?.puertoRtspExterno));
  const [onvifExterno, setOnvifExterno] = useState(texto(camara?.puertoOnvifExterno));
  const [rutaRtsp, setRutaRtsp] = useState(camara?.rutaRtsp ?? "");
  const [calidad, setCalidad] = useState<CalidadCamara>(camara?.calidad ?? "ALTA");
  const [tienePtz, setTienePtz] = useState(camara?.tienePtz ?? true);
  const [activa, setActiva] = useState(camara?.activa ?? true);
  const [avanzado, setAvanzado] = useState(!!camara?.rutaRtsp);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);
  const [prueba, setPrueba] = useState<ResultadoPruebaCamara | null>(null);
  const [borrando, setBorrando] = useState(false);
  const [borrandoAhora, setBorrandoAhora] = useState(false);
  // Aviso de que salió bien (agregada / guardada / borrada); al cerrarlo se vuelve a la casa
  const [listo, setListo] = useState<string | null>(null);

  // ICSee por el 34567: un solo puerto para video y giro
  const dvrip = marca === "ICSEE_DVRIP";
  const puedeGirar = dvrip || !!puertoOnvif.trim();

  const elegirMarca = (m: (typeof MARCAS)[number]) => {
    setMarca(m.codigo);
    setPuertoRtsp(String(m.rtsp));
    setPuertoOnvif(texto(m.onvif));
    if (nueva) setUsuario(m.usuario);
    if (m.onvif === null && m.codigo !== "ICSEE_DVRIP") setTienePtz(false);
    if (m.codigo === "ICSEE_DVRIP") setTienePtz(true);
  };

  /** Arma los datos o devuelve un error para mostrar. */
  const datos = (): DatosCamara | string => {
    if (!nombre.trim()) return "Poné un nombre (por ejemplo: Patio)";
    if (!ipLocal.trim() || /[/\s]/.test(ipLocal)) return "Escribí la IP de la cámara, por ejemplo 192.168.1.51";
    const puertos = [puertoRtsp, dvrip ? "" : puertoOnvif, rtspExterno, dvrip ? "" : onvifExterno].map(numeroONull);
    if (puertos.some((p) => p !== null && (!Number.isInteger(p) || p < 1 || p > 65535))) return "Algún puerto no es válido (1 a 65535)";
    if (puertos[0] === null) return "Falta el puerto de video de la cámara";
    if (dvrip && !usuario.trim()) return "Falta el usuario: en ICSee → Acerca del dispositivo → “Nombre de inicio de sesión”";
    if (marca === "RTSP" && !rutaRtsp.trim()) return "Para “Solo video” escribí la ruta del video (en Opciones avanzadas)";
    return {
      nombre: nombre.trim(),
      marca,
      ipLocal: ipLocal.trim(),
      usuario: usuario.trim(),
      ...(cambiarPassword ? { password } : {}),
      puertoRtsp: puertos[0],
      puertoOnvif: puertos[1],
      puertoRtspExterno: puertos[2],
      puertoOnvifExterno: puertos[3],
      rutaRtsp: rutaRtsp.trim() || null,
      calidad,
      tienePtz: puedeGirar ? tienePtz : false,
      activa,
    };
  };

  const probar = async () => {
    const d = datos();
    if (typeof d === "string") return setError(d);
    setError(null);
    setPrueba(null);
    setProbando(true);
    try {
      const r = await adminCamaras.probar({ ...d, casaId, camaraId: camara?.id });
      setPrueba(r);
      if (r.control?.ok && typeof r.control.ptz === "boolean") setTienePtz(r.control.ptz);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setProbando(false);
    }
  };

  const guardar = async () => {
    const d = datos();
    if (typeof d === "string") return setError(d);
    setError(null);
    setGuardando(true);
    try {
      if (nueva) await adminCamaras.crear(casaId, d);
      else await adminCamaras.editar(camara.id, d);
      qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
      qc.invalidateQueries({ queryKey: ["camaras"] });
      setListo(nueva ? `La cámara “${d.nombre}” se agregó correctamente.` : `Los cambios de “${d.nombre}” se guardaron correctamente.`);
    } catch (e) {
      setError(mensajeDeError(e));
    } finally {
      setGuardando(false);
    }
  };

  const borrar = async () => {
    if (!camara) return;
    setBorrandoAhora(true);
    try {
      await adminCamaras.borrar(camara.id);
      qc.invalidateQueries({ queryKey: ["admin", "camaras", casaId] });
      qc.invalidateQueries({ queryKey: ["camaras"] });
      setBorrando(false);
      setListo(`La cámara “${camara.nombre}” se borró.`);
    } catch (e) {
      setError(mensajeDeError(e));
      setBorrando(false);
    } finally {
      setBorrandoAhora(false);
    }
  };

  const filaPrueba = (titulo: string, r: { ok: boolean; mensaje: string } | null, extra?: string) =>
    r ? (
      <View style={{ flexDirection: "row", gap: 8, paddingVertical: 4 }}>
        <Icon source={r.ok ? "check-circle" : "alert-circle"} size={22} color={r.ok ? colores.ok : colores.peligro} />
        <View style={{ flex: 1 }}>
          <Text variant="labelLarge">{titulo}</Text>
          <Text variant="bodyMedium">
            {r.mensaje}
            {extra ? ` · ${extra}` : ""}
          </Text>
        </View>
      </View>
    ) : null;

  return (
    <>
      <Appbar.Header>
        <Appbar.BackAction onPress={() => router.back()} />
        <Appbar.Content title={nueva ? "Nueva cámara" : "Editar cámara"} />
        {!nueva ? <Appbar.Action icon="delete" accessibilityLabel="Borrar cámara" onPress={() => setBorrando(true)} /> : null}
      </Appbar.Header>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        <Campo label="Nombre (ej. Patio, Frente, Garage)" mode="outlined" value={nombre} onChangeText={setNombre} maxLength={40} />

        <Text variant="titleMedium">Marca</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {MARCAS.map((m) => (
            <Chip key={m.codigo} selected={marca === m.codigo} onPress={() => elegirMarca(m)}>
              {m.nombre}
            </Chip>
          ))}
        </View>

        <Campo
          label="IP de la cámara en la casa (ej. 192.168.1.51)"
          mode="outlined"
          value={ipLocal}
          onChangeText={setIpLocal}
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
        />
        <HelperText type="info">La IP fija que le pusiste a la cámara en la app ICSee (o en el router).</HelperText>

        <View style={{ flexDirection: "row", gap: 8 }}>
          <Campo label="Usuario" mode="outlined" value={usuario} onChangeText={setUsuario} autoCapitalize="none" style={{ flex: 1 }} />
          {cambiarPassword ? (
            <Campo
              label="Contraseña"
              mode="outlined"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!verPassword}
              autoCapitalize="none"
              style={{ flex: 1 }}
              right={<Campo.Icon icon={verPassword ? "eye-off" : "eye"} onPress={() => setVerPassword((v) => !v)} />}
            />
          ) : (
            <Button mode="outlined" style={{ flex: 1, alignSelf: "center" }} onPress={() => setCambiarPassword(true)}>
              {camara?.tienePassword ? "Cambiar clave" : "Poner clave"}
            </Button>
          )}
        </View>
        {dvrip ? (
          <HelperText type="info">
            En ICSee: cámara → ⚙️ → Acerca del dispositivo. Usuario = “Nombre de inicio de sesión” (ej. mjua); contraseña = “Contraseña del dispositivo”.
          </HelperText>
        ) : marca === "ICSEE" ? (
          <HelperText type="info">ICSee con RTSP/ONVIF: el usuario suele ser “admin” y la clave es la de la cámara en ICSee.</HelperText>
        ) : null}

        {dvrip ? (
          <Card mode="outlined">
            <Card.Title title="Puerto" subtitle="El mismo de la regla del router" />
            <Card.Content style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Campo label="En la cámara" mode="outlined" keyboardType="number-pad" value={puertoRtsp} onChangeText={setPuertoRtsp} style={{ flex: 1 }} />
                <Campo
                  label="En el router (ej. 34561)"
                  mode="outlined"
                  keyboardType="number-pad"
                  value={rtspExterno}
                  onChangeText={setRtspExterno}
                  style={{ flex: 1 }}
                />
              </View>
              <HelperText type="info" style={{ paddingHorizontal: 0 }}>
                Una sola regla por cámara (video y giro van juntos): cámara 1 → 34561, cámara 2 → 34562, cámara 3 → 34563. En la cámara siempre es 34567.
              </HelperText>
            </Card.Content>
          </Card>
        ) : (
        <Card mode="outlined">
          <Card.Title title="Puertos" subtitle="Los mismos de las reglas del router" />
          <Card.Content style={{ gap: 8 }}>
            <Text variant="labelLarge">En la cámara</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Campo label="Video" mode="outlined" keyboardType="number-pad" value={puertoRtsp} onChangeText={setPuertoRtsp} style={{ flex: 1 }} />
              <Campo
                label="Giro (ONVIF)"
                mode="outlined"
                keyboardType="number-pad"
                value={puertoOnvif}
                onChangeText={setPuertoOnvif}
                style={{ flex: 1 }}
                placeholder="Sin giro"
              />
            </View>
            <Text variant="labelLarge">Abiertos en el router (desde internet)</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Campo label="Video (ej. 5541)" mode="outlined" keyboardType="number-pad" value={rtspExterno} onChangeText={setRtspExterno} style={{ flex: 1 }} />
              <Campo label="Giro (ej. 8891)" mode="outlined" keyboardType="number-pad" value={onvifExterno} onChangeText={setOnvifExterno} style={{ flex: 1 }} />
            </View>
            <HelperText type="info" style={{ paddingHorizontal: 0 }}>
              Cada cámara usa puertos distintos en el router: cámara 1 → 5541 y 8891, cámara 2 → 5542 y 8892, etc. Vacío = el mismo número que en la cámara.
            </HelperText>
          </Card.Content>
        </Card>
        )}

        <Text variant="titleMedium">Calidad del video</Text>
        <SegmentedButtons
          value={calidad}
          onValueChange={(v) => setCalidad(v as CalidadCamara)}
          buttons={[
            { value: "ALTA", label: "Alta (Full HD)" },
            { value: "BAJA", label: "Baja (menos datos)" },
          ]}
        />

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <Text variant="bodyLarge">La cámara gira</Text>
            <Text variant="bodySmall" style={{ color: tema.colors.onSurfaceVariant }}>
              “Probar conexión” lo detecta solo
            </Text>
          </View>
          <Switch value={tienePtz && puedeGirar} onValueChange={setTienePtz} disabled={!puedeGirar} />
        </View>
        {!nueva ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text variant="bodyLarge">Visible para la familia</Text>
            <Switch value={activa} onValueChange={setActiva} />
          </View>
        ) : null}

        <Button mode="text" icon={avanzado ? "chevron-up" : "chevron-down"} onPress={() => setAvanzado((v) => !v)} style={{ alignSelf: "flex-start" }}>
          Opciones avanzadas
        </Button>
        {avanzado ? (
          <>
            <Campo
              label="Ruta del video (opcional)"
              mode="outlined"
              value={rutaRtsp}
              onChangeText={setRutaRtsp}
              autoCapitalize="none"
              placeholder="/stream1  o  rtsp://192.168.1.51:554/..."
            />
            <HelperText type="info">Solo si la marca no está en la lista. Vacío = automática.</HelperText>
          </>
        ) : null}

        {prueba ? (
          <Card mode="outlined">
            <Card.Title
              title="Resultado de la prueba"
              subtitle={`Conectando a ${prueba.destino.host} (${
                prueba.destino.origen === "placa" ? "IP de la casa, vista por la placa" : prueba.destino.origen === "manual" ? "dirección cargada a mano" : "IP local: misma red"
              })`}
              subtitleNumberOfLines={2}
            />
            <Card.Content>
              {filaPrueba(`Video (puerto ${prueba.destino.puertoRtsp})`, prueba.video)}
              {filaPrueba("Imagen", prueba.imagen)}
              {filaPrueba(
                dvrip ? "Control de giro" : `Giro (puerto ${prueba.destino.puertoOnvif ?? "—"})`,
                prueba.control,
                [prueba.control?.fabricante, prueba.control?.modelo].filter(Boolean).join(" ") || undefined,
              )}
              {!prueba.imagen && prueba.video.ok && (prueba.control?.ok ?? true) ? (
                <HelperText type="info" style={{ paddingHorizontal: 0 }}>
                  El servidor todavía no tiene go2rtc: no se puede comprobar la imagen ni la clave del video.
                </HelperText>
              ) : null}
            </Card.Content>
          </Card>
        ) : null}

        <HelperText type="error" visible={!!error}>
          {error}
        </HelperText>
        <Button mode="outlined" icon="lan-connect" onPress={probar} loading={probando} disabled={probando || guardando}>
          Probar conexión
        </Button>
        <Button mode="contained" onPress={guardar} loading={guardando} disabled={guardando}>
          {nueva ? "Agregar cámara" : "Guardar cambios"}
        </Button>
        {!nueva ? (
          <Button mode="outlined" icon="delete" textColor={colores.peligro} style={{ borderColor: colores.peligro }} onPress={() => setBorrando(true)}>
            Borrar esta cámara
          </Button>
        ) : null}
      </ScrollView>

      <Portal>
        <Dialog visible={borrando} onDismiss={() => setBorrando(false)}>
          <Dialog.Title>¿Borrar la cámara?</Dialog.Title>
          <Dialog.Content>
            <Text>La familia deja de verla. La cámara no se toca: se puede volver a agregar.</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setBorrando(false)} disabled={borrandoAhora}>
              Cancelar
            </Button>
            <Button textColor={colores.peligro} onPress={borrar} loading={borrandoAhora} disabled={borrandoAhora}>
              Borrar
            </Button>
          </Dialog.Actions>
        </Dialog>
        <Dialog visible={!!listo} dismissable={false}>
          <Dialog.Icon icon="check-circle" color={colores.ok} />
          <Dialog.Title style={{ textAlign: "center" }}>Listo</Dialog.Title>
          <Dialog.Content>
            <Text style={{ textAlign: "center" }}>{listo}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button
              onPress={() => {
                setListo(null);
                router.back();
              }}
            >
              Aceptar
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </>
  );
}
