/**
 * Quién está usando el internet de cada casa para mirar (en vivo o la tarjeta SD). Mientras alguien mira, la copia
 * a la memoria externa de esa casa espera.
 */
const mirando = new Map<number, number>();

/** Avisa que alguien empezó a mirar una cámara. Devuelve lo que hay que llamar al terminar. */
export function empezarAMirar(camaraId: number): () => void {
  mirando.set(camaraId, (mirando.get(camaraId) ?? 0) + 1);
  let termino = false;
  return () => {
    if (termino) return;
    termino = true;
    const n = (mirando.get(camaraId) ?? 1) - 1;
    if (n > 0) mirando.set(camaraId, n);
    else mirando.delete(camaraId);
  };
}

export const hayAlguienMirando = (camaraIds: number[]) => camaraIds.some((id) => mirando.has(id));
