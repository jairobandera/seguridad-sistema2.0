/**
 * Prueba una cámara ICSee nueva (Testigo T889) por su puerto 34567: inicio de sesión, modelo y giro.
 * Sirve para confirmar que el giro funciona antes de cargarla en el panel.
 *
 * Uso (desde la carpeta backend, con la PC en la misma red que la cámara):
 *   npx tsx scripts/probar-camara-icsee.ts IP USUARIO [PUERTO]
 *   ej.: npx tsx scripts/probar-camara-icsee.ts 192.168.1.8 mjua
 * La contraseña la pide al arrancar (no queda guardada en ningún lado).
 */
import readline from "readline";
import { ClienteDvrip } from "../src/modules/camaras/dvrip";

const [host, usuario, puertoTxt] = process.argv.slice(2);
if (!host || !usuario) {
  console.log("Uso: npx tsx scripts/probar-camara-icsee.ts IP USUARIO [PUERTO]");
  process.exit(1);
}
const puerto = Number(puertoTxt ?? 34567);
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function preguntar(texto: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((r) =>
    rl.question(texto, (v) => {
      rl.close();
      r(v);
    }),
  );
}

async function main() {
  const password = await preguntar(`Contraseña de la cámara (usuario ${usuario}): `);
  const cam = new ClienteDvrip({ host, puerto, usuario, password });
  console.log(`\n1) Conectando a ${host}:${puerto}...`);
  const info = await cam.info();
  console.log(`   OK: inició sesión. Modelo ${info.modelo ?? "?"} · software ${info.firmware ?? "?"}`);

  const pasos: [string, number, number, number][] = [
    ["IZQUIERDA", -0.5, 0, 0],
    ["DERECHA", 0.5, 0, 0],
    ["ARRIBA", 0, 0.5, 0],
    ["ABAJO", 0, -0.5, 0],
  ];
  console.log("\n2) Mirá la cámara: va a girar 2 segundos para cada lado y frenar.");
  for (const [nombre, x, y, z] of pasos) {
    console.log(`   Girando a la ${nombre}...`);
    await cam.mover(x, y, z);
    await esperar(2000);
    await cam.detener();
    console.log("   Frenó (si siguió moviéndose, avisá).");
    await esperar(1500);
  }
  cam.cerrar();
  console.log("\nListo. Contale a Claude: ¿giró para los 4 lados? ¿frenó cada vez?");
  process.exit(0);
}

main().catch((err) => {
  console.error(`\nERROR: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
