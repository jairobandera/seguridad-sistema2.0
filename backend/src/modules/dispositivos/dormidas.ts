/**
 * Placas que se despidieron para dormir (WiFi apagado): que se desconecten es lo normal y vuelven solas cada minuto.
 * Salen de acá cuando confirman que quedan despiertas (armada), mandan telemetría o dejan de aparecer.
 */
export const dormidas = new Set<string>();
