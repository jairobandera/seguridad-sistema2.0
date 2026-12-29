import { PrismaClient } from "@prisma/client";

/**
 * Conexión a PostgreSQL. Cada entorno usa su propio esquema con `?schema=`:
 * guardiel (producción, en la VPS), desarrollo (tu PC) y pruebas (los tests, se borra en cada corrida).
 */
export const prisma = new PrismaClient({ log: ["error", "warn"] });
