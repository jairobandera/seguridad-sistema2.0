import http from "http";
import { config } from "./core/config";
import { logger } from "./core/logger";
import { prisma } from "./core/prisma";
import { crearApp } from "./app";
import { iniciarSocket } from "./core/socket";
import { cerrarBroker, iniciarBroker } from "./core/mqtt/broker";
import { detenerManejadoresMqtt, iniciarManejadoresMqtt } from "./modules/dispositivos/dispositivo.mqtt";
import { detenerMantenimiento, iniciarMantenimiento } from "./modules/mantenimiento/mantenimiento";
import { cerrarVideoCamaras, iniciarVideoCamaras } from "./modules/camaras/video.ws";
import { cerrarVideoGrabaciones, iniciarVideoGrabaciones } from "./modules/camaras/grabaciones.ws";
import { detenerCopias, iniciarCopias } from "./modules/camaras/copia";
import { detenerDescargas, iniciarDescargas } from "./modules/camaras/descargas";
import { detenerVigilancia, iniciarVigilancia } from "./modules/camaras/vigilancia";

const server = http.createServer(crearApp());
iniciarSocket(server);
iniciarBroker(server);
iniciarVideoCamaras(server);
iniciarVideoGrabaciones(server);
iniciarManejadoresMqtt();
iniciarMantenimiento();
iniciarCopias();
iniciarDescargas();
void iniciarVigilancia().catch((err) => logger.error({ err }, "No se pudo retomar la vigilancia de las cámaras"));

server.listen(config.PORT, "0.0.0.0", () => {
  logger.info(`Servidor escuchando en http://0.0.0.0:${config.PORT}`);
});

async function apagar(senal: string) {
  logger.info(`${senal}: cerrando...`);
  server.close();
  cerrarVideoCamaras();
  cerrarVideoGrabaciones();
  detenerMantenimiento();
  detenerCopias();
  detenerDescargas();
  detenerVigilancia();
  await detenerManejadoresMqtt();
  await cerrarBroker();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void apagar("SIGTERM"));
process.on("SIGINT", () => void apagar("SIGINT"));
