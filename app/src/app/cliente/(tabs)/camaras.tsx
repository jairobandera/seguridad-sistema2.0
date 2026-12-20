import { ScrollView } from "react-native";
import { Appbar, Chip } from "react-native-paper";
import { useCasas } from "@/hooks/useCasas";
import { direccion } from "@/utils/formato";
import { Cargando, ErrorReintentar, Vacio } from "@/components/Estados";
import { ListaCamaras } from "@/components/camaras/ListaCamaras";

/** Pestaña Cámaras del cliente: las de la casa que está mirando. */
export default function Camaras() {
  const { lista, actual, elegir, isLoading, error, refetch } = useCasas();
  return (
    <>
      <Appbar.Header>
        <Appbar.Content title="Cámaras" subtitle={lista.length > 1 && actual ? direccion(actual) : undefined} />
      </Appbar.Header>
      {lista.length > 1 && actual ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8 }}>
          {lista.map((c) => (
            <Chip key={c.id} selected={c.id === actual.id} onPress={() => elegir(c.id)} style={{ marginRight: 8 }}>
              {direccion(c)}
            </Chip>
          ))}
        </ScrollView>
      ) : null}
      {isLoading ? (
        <Cargando />
      ) : error ? (
        <ErrorReintentar error={error} alReintentar={() => void refetch()} />
      ) : !actual ? (
        <Vacio icono="home-outline" titulo="No tenés una casa asignada" />
      ) : (
        <ListaCamaras key={actual.id} casaId={actual.id} />
      )}
    </>
  );
}
