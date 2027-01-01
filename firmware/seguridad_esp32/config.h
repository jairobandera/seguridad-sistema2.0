#pragma once
// =====================================================================
// Configuración del firmware — Seguridad Residencial v2
// Protocolo: docs/protocolo.md
// =====================================================================

#define FW_VERSION "2.3.0"

// ---------------------------------------------------------------------
// Pines y ajustes de cada placa. Un solo firmware para las dos: se elige solo según la placa
// seleccionada en Arduino IDE (Herramientas > Placa). Ver firmware/README.md.
// ---------------------------------------------------------------------
#if CONFIG_IDF_TARGET_ESP32C3
// ESP32-C3 SuperMini ("ESP32C3 Dev Module", con "USB CDC On Boot: Enabled")
#define PLACA_NOMBRE "ESP32-C3 SuperMini"
#define SENSOR_PIN 10        // Reed switch a GND, con INPUT_PULLUP: imán cerca = LOW = puerta cerrada
#define BOTON_PIN 9          // Botón BOOT de la placa (LOW = apretado)
#define LED_PIN 8            // LED azul de la placa
#define LED_ENCENDIDO LOW    // en la SuperMini el LED se prende con LOW
// Batería: B+ -> 100k -> GPIO3 -> 100k -> GND. GPIO3 es ADC1 (funciona con el WiFi prendido)
#define BATERIA_PIN 3
#define CPU_MHZ_NORMAL 160   // el máximo del C3
// Muchas SuperMini tienen la antena mal diseñada y no conectan al WiFi a potencia máxima
#define WIFI_POTENCIA WIFI_POWER_8_5dBm
// Pila directo al pin 5V: su regulador necesita poco margen y el C3 anda hasta ~3,0 V. Con 3500 marcaba 0 %
// y seguía andando 2 h (nov 2026): 3300 se acerca al apagado real. Ajuste fino con el historial de batería.
#define BATERIA_MV_VACIA 3300
#else
// ESP32 clásico (DevKit de 30/38 pines, "ESP32 Dev Module")
#define PLACA_NOMBRE "ESP32"
#define SENSOR_PIN 14        // Reed switch a GND, con INPUT_PULLUP: imán cerca = LOW = puerta cerrada
#define BOTON_PIN 0          // Botón BOOT de la placa (LOW = apretado)
#define LED_PIN 2            // LED azul de la placa
#define LED_ENCENDIDO HIGH   // Si tu placa enciende el LED con LOW, cambiá esto
// Batería: B+ -> 100k -> GPIO34 -> 100k -> GND. GPIO34 es ADC1 (funciona con el WiFi prendido) y solo entrada
#define BATERIA_PIN 34
#define CPU_MHZ_NORMAL 240
// Tensión a la que la placa se apaga = 0 %. Depende de cómo llega la pila a la placa:
//   3800: pila soldada directo al pin V5 (el regulador AMS1117 necesita ~1 V de más: se apaga con media pila)
//   3300: pila -> TP4056 -> elevador MT3608 a 5 V -> pin V5 (aprovecha toda la pila)
#define BATERIA_MV_VACIA 3800
#endif

// ---------------------------------------------------------------------
// Batería 18650 (ver firmware/README.md)
// ---------------------------------------------------------------------
// Cuántas pilas tiene ESTA placa: 1, o 2 en paralelo (+ con + y - con -). Cambiarlo antes de subir el programa.
// Solo cambia cuánto se calcula que tarda en cargar; el % sin cargador sale de la tensión y es igual con 1 o 2.
#define BATERIA_PILAS 1
#if BATERIA_PILAS != 1 && BATERIA_PILAS != 2
#error "BATERIA_PILAS tiene que ser 1 o 2"
#endif
#define BATERIA_DIVISOR 2.0f       // (R1 + R2) / R2: con dos resistencias iguales es 2.0
// Ajuste fino con el multímetro: (lo que mide el multímetro) / (lo que dice "[bateria] ... mV"), ej. 1.03f
#define BATERIA_CALIBRACION 1.0f
#define BATERIA_LECTURAS 8         // lecturas por muestra
#define BATERIA_INTERVALO_MS 250UL // una muestra cada 250 ms...
#define BATERIA_VENTANA 40         // ...en una ventana de 10 s (descarta las caídas cuando transmite el WiFi)
// Desde acá cuenta como 100 %: recién cargada, la pila baja sola de 4,20 V a ~4,10 V en reposo
#define BATERIA_MV_LLENA 4100
// Como un celular: con el cargador del TP4056 enchufado la tensión sube de golpe aunque la pila esté vacía,
// así que mientras carga el % se estima por tiempo (sube de a poco desde el valor real que tenía) y sin
// cargador el % solo baja (nunca "sube solo").
#define BATERIA_SALTO_CARGA_MV 100       // subida de tensión que indica que enchufaron el cargador
#define BATERIA_CAIDA_DESENCHUFE_MV 80   // caída desde el máximo de la carga que indica que lo desenchufaron
#define BATERIA_CARGA_PCT_MIN (0.55f / BATERIA_PILAS)  // % por minuto cargando (TP4056 a 1 A: ~3 h cada 18650 de ~2500 mAh)
// En carga, a esta tensión empieza la fase final (el TP4056 mantiene 4,2 V y la corriente va bajando).
// OJO: al llegar acá la pila tiene ~75-85 %, no está llena: antes se marcaba "Cargada" a los 20 min y al
// desenchufar bajaba a ~82 % y duraba la mitad. La fase final de un TP4056 a 1 A dura ~1 h - 1 h 30.
#define BATERIA_MV_CARGA_COMPLETA 4170
#define BATERIA_LLENA_TRAS_MS (90UL * 60UL * 1000UL * BATERIA_PILAS)  // tanto tiempo en la fase final = 100 % (cargada de verdad)
#define BATERIA_PCT_FASE_FINAL 85        // al entrar a la fase final el % no pasa de acá hasta que termine
// Arranque con el cargador ya enchufado (se quedó sin pila y la enchufaron, o al subirle el programa):
// el último % se guarda en la memoria; si al arrancar la tensión da este % más que lo guardado, la están
// cargando y sigue desde lo guardado (si no, marcaría ~99 % por la tensión del cargador)
#define BATERIA_SALTO_ARRANQUE_PCT 15
#define BATERIA_GUARDAR_CADA_MS (10UL * 60UL * 1000UL)  // el % se guarda en la memoria como mucho cada 10 min
// En esa carga "supuesta", los primeros 30 min alcanza con que caiga esto para darse cuenta de que no
// estaba enchufada (ej. una pila cargada afuera: baja sola unos mV en los primeros minutos)
#define BATERIA_CARGA_SUPUESTA_MS (30UL * 60UL * 1000UL)
#define BATERIA_CAIDA_SUPUESTA_MV 40
// Y si pasado este tiempo la tensión no subió y sigue por debajo de lo que alcanza cualquier carga, no hay
// cargador: cambiaron la pila por una cargada (medido: enchufada pasa los 4100 mV en ~10 min y no vuelve a bajar)
#define BATERIA_CAMBIADA_TRAS_MS (15UL * 60UL * 1000UL)
#define BATERIA_CAMBIADA_SUBE_MV 10
#define BATERIA_CAMBIADA_TOPE_MV 4100
#define BATERIA_REAJUSTE_MS (5UL * 60UL * 1000UL)     // tras desenchufar, se espera esto y se toma el % real
// Cargador enchufado para siempre: al llenarse el TP4056 descansa (la placa consume de la pila) y vuelve a
// cargar cuando baja a ~4,05 V. Mientras siga por encima de esto se sigue mostrando "100 % Cargada"; si baja
// de acá es que lo desenchufaron (si estuviera enchufado, el TP4056 ya la habría vuelto a cargar).
#define BATERIA_MV_RECARGA 4020
// Opcional (exacto): patas del chip TP4056 a pines libres de la placa, con un cable cada una.
//   CHRG (luz roja):  LOW = cargando
//   STDBY (luz azul): LOW = llena con el cargador enchufado (sin ninguna de las dos: sin cargador)
// #define BATERIA_PIN_CARGA 4
// #define BATERIA_PIN_LLENA 5
#define BATERIA_MIN_MV 2800        // por debajo: no hay batería (con 3000 dejaba de informar antes de apagarse)
#define BATERIA_MAX_MV 4400        // por encima: no es una 18650 (pin al aire o mal conectado)
#define BATERIA_RUIDO_MAX_MV 300   // dispersión máxima de las muestras para considerarla una batería real

// ---------------------------------------------------------------------
// Backend por defecto. Normalmente la app manda su URL al configurar la placa,
// así que esto solo se usa si la app no la envía.
// ---------------------------------------------------------------------
#define API_URL_DEFECTO "http://192.168.1.75:3000"

// ---------------------------------------------------------------------
// Tiempos (ms)
// ---------------------------------------------------------------------
// La puerta tiene que quedar quieta este tiempo para contar: con 50 ms, una puerta que se mueve despacio
// cerca del imán generaba 6 eventos en un segundo. 250 ms sigue detectando una apertura rápida.
#define ANTIRREBOTE_MS 250UL
#define TELEMETRIA_MS 60000UL

// Monitor serial por internet (panel del admin): ver consola.h
#define MONITOR_BUFFER 3072           // bytes de lo último impreso que se guardan
#define MONITOR_TROZO 900             // bytes por mensaje MQTT
#define MONITOR_ENVIO_MS 500UL        // cada cuánto se manda lo acumulado
#define MONITOR_DURACION_MS 360000UL  // se apaga solo si el servidor no lo renueva (lo renueva cada 2 min)
#define MONITOR_BATERIA_MS 10000UL    // con el monitor abierto, la línea de batería sale cada 10 s
#define WIFI_TIMEOUT_SETUP_MS 20000UL
#define MQTT_TIMEOUT_SETUP_MS 15000UL
#define PROVISION_INTENTOS 3          // si no llega la respuesta del servidor, se repite el canje
#define PROVISION_ESPERA_MS 2000UL
#define MODO_CONFIG_MS (10UL * 60UL * 1000UL)      // ventana BLE al apretar BOOT o por comando
// WiFi caído este tiempo -> abre BLE (¿cambiaron el router?). Con 5 min se abría en cortes comunes del
// router y el Bluetooth le saca tiempo de radio al WiFi justo cuando intenta reconectar.
#define WIFI_CAIDO_ABRE_BLE_MS (20UL * 60UL * 1000UL)
#define BOTON_CONFIG_MS 5000UL
#define BOTON_RESET_MS 15000UL
#define WATCHDOG_MS 30000UL
#define MQTT_KEEPALIVE_SEG 30
#define MQTT_RECHAZOS_DESVINCULAR 20                // CONNACK "no autorizado" seguidos (~2 min) -> se considera desvinculada

// Hibernación con la alarma desarmada (ver energia.h)
// (CPU_MHZ_NORMAL depende de la placa: arriba)
#define CPU_MHZ_AHORRO 80
// En ahorro el WiFi duerme al máximo (gasta menos), pero con algunos routers se corta. Si se corta esta
// cantidad de veces en esta ventana, la placa pasa sola al ahorro normal del WiFi hasta que se reinicie.
#define AHORRO_CORTES_MAX 2
#define AHORRO_CORTES_VENTANA_MS (60UL * 60UL * 1000UL)

// Dormir con la alarma desarmada (ver sueno.h y README): apaga el WiFi y el procesador, y se despierta con la puerta,
// con BOOT o sola cada tanto para preguntarle al servidor si la armaron. Cada cuánto lo decide el servidor (60 s) y
// solo duerme si él se lo permite. Con 0 esta placa no duerme nunca (gasta como antes).
#define DORMIR_DESARMADA 1
#define DORMIR_TRAS_PRENDER_MS (2UL * 60UL * 1000UL)  // recién prendida se queda despierta este rato
#define DORMIR_TRAS_BOTON_MS (5UL * 60UL * 1000UL)    // y también si tocan BOOT (para subirle un programa)
#define DORMIR_DESPEDIDA_MS 300UL                     // margen para que salga el último mensaje
#define DORMIR_SIN_CONEXION_MS 20000UL    // se despertó y no logra conectarse en este tiempo: vuelve a dormir
#define DORMIR_SIN_CONEXION_PUERTA_MS 60000UL  // ...pero si tiene una apertura para avisar insiste más
#define DORMIR_FALLOS_LARGO 10            // tantas veces seguidas sin conexión: duerme más para no gastar la pila
#define DORMIR_LARGO_SEG 180
#define DORMIR_CADA_SEG 60                // sin conexión usa este (con conexión, el que manda el servidor)
#define SUENO_TRAMO_MS 10000UL            // duerme de a tramos (mide la batería entre uno y otro)
#define DORMIR_BUSCAR_ANTENA_CADA 30      // cada tantos despertares busca de nuevo cuál es la mejor antena
#define ANTENA_RAPIDA_MS 4000UL           // si la antena de siempre no contesta en este tiempo, busca todas
#define DORMIR_ABRE_BLE_CADA_MS (6UL * 60UL * 60UL * 1000UL)  // sin WiFi hace rato: el Bluetooth se abre cada 6 h

// El WiFi figura conectado pero no se llega al servidor (típico de un repetidor sin internet o un router que "se
// olvidó" de la placa): a este tiempo se reinicia el WiFi. Si no alcanza, se reintenta cada vez más espaciado.
#define SIN_SERVIDOR_REINICIA_WIFI_MS 60000UL
#define SIN_SERVIDOR_MAX_MS 300000UL

#define COLA_MAX_EVENTOS 32
#define ZONA_HORARIA "<-03>3"                       // Argentina / Uruguay (UTC-3)

// ---------------------------------------------------------------------
// BLE (Nordic UART Service)
// ---------------------------------------------------------------------
#define BLE_SERVICIO_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_RX_UUID "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_TX_UUID "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_INFO_UUID "6E400004-B5A3-F393-E0A9-E50E24DCCA9E"
#define BLE_MTU 185
#define BLE_MAX_LINEA 1024
