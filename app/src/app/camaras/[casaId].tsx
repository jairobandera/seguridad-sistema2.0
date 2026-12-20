import { Redirect, router, useLocalSearchParams } from "expo-router";
import { Appbar } from "react-native-paper";
import { useSesion } from "@/store/sesion";
import { ListaCamaras } from "@/components/camaras/ListaCamaras";

/** Cámaras de una casa para la guardia (si el admin lo habilitó) y el admin. */
export default function CamarasDeCasa() {
  const { casaId, titulo } = useLocalSearchParams<{ casaId: string; titulo?: string }>();
  const usuario = useSesion((s) => s.usuario);
  if (!usuario) return <Redirect href="/" />;
  return (
    <>
      <Appbar.Header>
        <Appbar.BackAction onPress={() => router.back()} />
        <Appbar.Content title="Cámaras" subtitle={titulo} />
      </Appbar.Header>
      <ListaCamaras casaId={Number(casaId)} vacioDetalle={usuario.rol === "ADMIN" ? "Cargalas desde la casa en el panel." : undefined} />
    </>
  );
}
