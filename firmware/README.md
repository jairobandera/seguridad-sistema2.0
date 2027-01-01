# Firmware ESP32 — Seguridad Residencial v2

## Placas compatibles (un solo firmware)
El mismo firmware sirve para las dos placas: al compilar toma los pines y ajustes según la placa elegida en
**Herramientas → Placa** (ver `config.h`).

| | ESP32 (DevKit) | ESP32-C3 SuperMini |
|---|---|---|
| Placa en Arduino IDE | ESP32 Dev Module | ESP32C3 Dev Module + **USB CDC On Boot: Enabled** |
| Partition Scheme | Minimal SPIFFS | Minimal SPIFFS |
| Sensor de la puerta (reed a GND) | GPIO14 | GPIO10 |
| Batería (divisor 100k/100k) | GPIO34 | GPIO3 |
| Botón BOOT | GPIO0 | GPIO9 |
| LED | GPIO2 | GPIO8 (se prende con LOW) |
| 0 % de batería (pila directo al pin 5V) | 3800 mV | 3300 mV (con 3500 marcaba 0 % y seguía andando ~2 h) |

En la C3 el WiFi va a 8,5 dBm: muchas SuperMini no conectan a potencia máxima por la antena. Si la placa no
aparece para subir el programa: mantené apretado **BOOT**, enchufala y soltalo.

### Pilas: una 18650 o dos en **paralelo**, nunca en serie
- **Dos en paralelo** (+ con +, − con −): misma tensión (4,2 V), el doble de duración. Sirve para las dos placas
  (poné `BATERIA_PILAS 2` en `config.h`). Ponelas con la misma carga.
- **Dos en serie** (8,4 V): **no**. En la C3 quema el regulador (aguanta ~6 V) y en las dos placas el divisor
  llevaría 4,2 V al pin de la batería (el máximo es ~3,3 V).

## Conexiones (las mismas de siempre)
| Elemento | Pin |
|---|---|
| Sensor magnético (reed switch) | **GPIO14** y **GND** (usa la resistencia interna pull-up) |
| Botón de configuración | botón **BOOT** de la placa (GPIO0), no hay que soldar nada |
| LED de estado | LED azul de la placa (GPIO2) |

Imán cerca = puerta **cerrada**. Si se corta el cable del sensor, la placa lo toma como **abierta** (falla segura).

## Batería 18650 (opcional)
El firmware ya mide la batería y la app muestra el **%** apenas está conectada. Sin batería no se muestra nada.

### ⚠️ Pila soldada directo a la placa (sin TP4056 ni MT3608)
Funciona, pero:
- **Se apaga con media pila.** El regulador de la placa (AMS1117) necesita ~1 V de más: con la 18650 en ~3,8 V el
  ESP32 se queda sin tensión. Por eso `BATERIA_MV_VACIA` en `config.h` está en **3800**: el % llega a 0 justo ahí y
  los avisos de 20 % y 10 % llegan antes de que se apague.
- **Peligro: nunca enchufes el USB con la pila puesta.** El USB le mete ~4,7 V a la pila sin control de carga y se
  puede inflar o prender fuego. Sacala (o apagá la cajita) antes de enchufar, y cargala en un cargador aparte.

Con la conexión de abajo (TP4056 + MT3608) se aprovecha toda la pila (casi el doble de duración), se carga
enchufando el USB del TP4056 sin riesgo, y hay que cambiar a `#define BATERIA_MV_VACIA 3300`.

### Qué comprar
| Componente | Para qué |
|---|---|
| Celda **18650** (3.7 V) + portapila | La batería |
| Módulo **TP4056** (el que tiene protección: 6 pines, con chip DW01) | Cargarla por USB y protegerla |
| Elevador **MT3608** (o similar) regulado a **5 V** | La 18650 sola (3.0–4.2 V) **no** alcanza para el pin VIN de la placa |
| 2 resistencias de **100 kΩ** | Divisor para medir la tensión |
| 1 capacitor de **100 nF** (opcional) | Estabiliza la medición |

### Cómo se conecta
```
18650 (+) ──► TP4056 B+          18650 (–) ──► TP4056 B–

TP4056 OUT+ ──► MT3608 IN+ ──(regular a 5,0 V con el tornillito ANTES de conectar)──► MT3608 OUT+ ──► ESP32 VIN
TP4056 OUT– ──► MT3608 IN– ─────────────────────────────────────────────────────► MT3608 OUT– ──► ESP32 GND

Medición (divisor):
TP4056 OUT+ ──[100 kΩ]──┬──► ESP32 GPIO34
                        ├──[100 kΩ]──► GND
                        └──[100 nF]──► GND   (opcional)
```
- El divisor reduce la tensión a la mitad: 4,2 V de la batería llegan como 2,1 V al pin, que es seguro para el ESP32.
- **GPIO34** porque funciona con el WiFi prendido (es del ADC1). No uses pines del ADC2 (GPIO 0, 2, 4, 12–15, 25–27).
- Con el multímetro, ajustá el MT3608 a **5,0 V** antes de conectarlo a la placa.
- La batería se carga enchufando USB al **TP4056** (luz roja = cargando, azul/verde = cargada).

### Cómo comprobarlo
En el Monitor Serie (115200) aparece cada 60 s:
```
[bateria] 3912 mV (72 %)
```
Compará los mV con el multímetro en la batería: tienen que dar parecido (±100 mV).
Si no aparece la línea, la placa no detecta batería: revisá el divisor (con la batería conectada, GPIO34 tiene que medir la mitad de la batería).
Si tu divisor usa otras resistencias, cambiá `BATERIA_DIVISOR` en `config.h` por `(R1 + R2) / R2`.

**Lo que importa es que las dos resistencias sean iguales**, no su valor exacto: con dos de 82 kΩ (o dos de 68 kΩ,
47 kΩ…) el divisor sigue siendo `2.0` y no hay que tocar nada. Si son distintas (ej. arriba 82 kΩ y abajo 85 kΩ):
`(82 + 85) / 85 = 1.96` → poné `#define BATERIA_DIVISOR 1.96f`. Con valores entre 47 kΩ y 220 kΩ el consumo del divisor
es despreciable (unos 25 µA con 82 kΩ).

### Sin cable: monitor desde la app (admin)
En la app, como **admin**: **Dispositivos** → el ícono de consola de cada dispositivo. Muestra lo mismo que el
Monitor Serie del Arduino IDE, en vivo y por internet (incluido lo último antes de abrirlo), con la batería cada
10 s. Sirve para seguir la pila sin enchufar el USB. Sin pila aparece `[bateria] sin pila: enchufado por USB`.

### Por qué el % puede variar y cómo se calibra
Una 18650 baja de tensión por un instante cada vez que el WiFi transmite, y entre 80 % y 60 % hay apenas 0,15 V:
una caída de 0,1 V se veía como 10–15 % menos. Por eso la placa mide en una **ventana de 10 s** (una muestra cada
250 ms), usa la franja alta de las muestras (sin las caídas del WiFi) y suaviza entre reportes.

Recién cargada, la pila baja sola de 4,20 V a ~4,10 V en unos minutos (es normal). Por eso desde **4,10 V** muestra
**100 %** (`BATERIA_MV_LLENA` en `config.h`), como los celulares.

### Cargando (como un celular)
Con el cargador del TP4056 enchufado la tensión **sube de golpe** aunque la pila esté casi vacía (por eso antes saltaba
de 9 % a 88 %). Ahora la placa:
- detecta ese salto y pasa a **"Cargando"** (la app muestra el rayito);
- **sube el % de a poco** desde el que tenía (≈0,55 % por minuto: unas 3 h de 0 a 100 con un TP4056 de 1 A y una
  18650 de ~2500 mAh; se ajusta con `BATERIA_CARGA_PCT_MIN`);
- no pasa de **85 %** hasta que empieza la fase final de la carga (≥ 4,17 V): ahí la pila tiene ~75-85 %, no está llena;
- en la fase final sube parejo hasta 99 % y marca **100 % · Cargada** recién a la **1 h 30** de empezada (antes eran
  20 min: se desenchufaba con la pila al ~80 %, al desenchufar "bajaba" a 82 % y duraba la mitad que cargada afuera);
- al desenchufar, a los 5 min toma el % real de la tensión, y **sin cargador el % solo baja, de a 1 punto** (nunca
  salta para abajo).

**Una o dos pilas:** en `config.h`, `BATERIA_PILAS` es `1` (de entrada) o `2` (en paralelo). Se cambia antes de subir el programa
a cada placa. Solo cambia el tiempo de carga calculado (con dos, el doble); el % sin cargador es igual.

**Pila cambiada por una cargada (2.2.2):** si la anterior había quedado gastada, al prender la placa supone que está cargando
y arranca desde el último %. Si a los 15 min la tensión no subió y está por debajo de 4,10 V, se da cuenta y muestra el % real.
Recién sacada del cargador (más de 4,10 V) puede tardar más: hasta que la pila se asiente.

**Cargador enchufado para siempre:** es seguro (el TP4056 corta a 4,2 V y el DW01 protege la pila) y para una alarma
es lo ideal: si se corta la luz, la pila arranca llena. Al llenarse, el TP4056 descansa (la placa consume de la pila)
y vuelve a cargar solo cuando baja a ~4,05 V. La placa lo sabe y muestra **100 % · Cargada fijo**; recién si la pila
baja de 4,02 V (`BATERIA_MV_RECARGA`) entiende que lo desenchufaron.

Sin cables extra, la carga se detecta por la tensión: si la placa se reinicia con el cargador ya enchufado, ese rato
el % sale de la tensión, y si desenchufás la pila llena tarda en darse cuenta (sigue diciendo "Cargada" hasta que
baja de 4,02 V). Para que sea **exacto**, soldá con un cable cada una dos patas del chip TP4056 a pines libres y
activalas en `config.h`:
- **CHRG** (la de la luz roja: LOW = cargando) → `#define BATERIA_PIN_CARGA` con ese pin;
- **STDBY** (la de la luz azul: LOW = llena con el cargador enchufado) → `#define BATERIA_PIN_LLENA` con ese pin.

**Calibrar con el multímetro** (opcional): con la placa funcionando, medí la batería (B+ y B−) y compará con la línea
`[bateria] XXXX mV` del Monitor Serie. En `config.h`:
```
#define BATERIA_CALIBRACION 1.02f   // = multímetro / lo que dice la placa (ej. 4080 / 4000)
```

## Hibernación (ahorro de energía con la alarma desarmada)
Con la alarma **desarmada**, el servidor le manda a la placa el comando `ahorro` y la placa:
- baja el procesador de 240 MHz a **80 MHz** (el mínimo con el que funciona el WiFi);
- pone el WiFi en **ahorro máximo** (la radio duerme entre las señales del router). Con algunos routers eso corta la
  conexión: si se corta **2 veces en 1 hora**, la placa pasa sola al ahorro normal del WiFi hasta que se reinicie
  (en el monitor: `[energia] 2 cortes en ahorro maximo: paso al ahorro normal del WiFi`);
- apaga el destello de "todo OK" del LED.

Esto vale cuando la placa **no puede dormir** (cargando, con el monitor abierto o con `DORMIR_DESARMADA 0`).
Sigue igual: el WiFi conectado, el sensor de la puerta (se ve abierta/cerrada en vivo), el MQTT y la batería.
Al **armar**, vuelve a modo normal. Con el Bluetooth abierto (configurar/cambiar WiFi) no hiberna.
En el Monitor Serie se ve `[energia] ahorro activado (CPU 80 MHz)` / `[energia] modo normal (CPU 240 MHz)`.

El "sueño liviano" automático (que el procesador duerma entre vueltas del programa) no se puede activar: el core
ESP32 de Arduino viene compilado sin `CONFIG_PM_ENABLE`. Lo que más gasta es el WiFi; para durar mucho más hace
falta la conexión con TP4056 + MT3608 (abajo) o una pila más grande.

## Dormir con la alarma desarmada (v2.3)
Con la alarma **desarmada** la placa apaga el WiFi y el procesador, y se despierta:
- **al instante si se abre o se cierra la puerta** (se conecta y avisa en unos segundos);
- **sola cada 60 s**, unos 2 o 3 segundos, para preguntarle al servidor si la armaron;
- si apretás **BOOT** (queda despierta 5 min).

Con la alarma **armada no duerme nunca**: todo anda como antes. Solo duerme si el servidor se lo permite en esa conexión;
si no le contesta, se queda despierta. Tampoco duerme recién prendida (2 min), cargando, sin pila, con el monitor
abierto, con el Bluetooth abierto ni enchufada al USB de la computadora.

**Al armar**, la app dice "Armando…" hasta que cada placa se despierta y confirma (hasta ~1 minuto).

**Para subirle un programa a una placa dormida**: tocá BOOT (se despierta) y enchufala, o mantené BOOT apretado al enchufarla.

Sin WiFi: prueba 20 s y vuelve a dormir; después de 10 intentos prueba cada 3 min. A los 20 min sin WiFi abre el
Bluetooth 10 min (y después cada 6 h). Las aperturas quedan guardadas y se mandan al volver.

Para apagarlo en una placa: `#define DORMIR_DESARMADA 0` en `config.h`.

La luz roja de encendido de la placa queda siempre prendida (no la maneja el programa). Dormida gasta más que el
chip: desoldarla suma algo de duración.

## WiFi conectado pero sin datos (v2.3)
A veces el WiFi figura conectado y no pasan datos (repetidor sin router, router que "se olvidó" de la placa). Antes
quedaba así hasta 9 minutos. Ahora, a los **60 s sin llegar al servidor** reinicia el WiFi (y si sigue, a los 2, 4 y
cada 5 min). Además se conecta siempre a la **antena más fuerte**, no a la primera que encuentra.

## Diagnóstico de desconexiones (v2.2)
La placa cuenta los cortes del WiFi (y el motivo que da el ESP32: 200 = no ve al router, 8 = se desconectó, 15 =
clave/handshake, etc.) y los cortes con el servidor. Al reconectarse se los manda al servidor, que los guarda en el
evento "Dispositivo conectado" junto con el motivo del último reinicio (`tension_baja` = pila agotada). En el
monitor se ve `[diag] cortes WiFi 1 (motivo 200), cortes servidor 1, ahorro WiFi max`.

Con el WiFi caído la placa abre el Bluetooth recién a los **20 min** (antes 5): en cortes comunes del router el
Bluetooth le sacaba radio al WiFi justo cuando intentaba reconectar.

La puerta tiene que quedar quieta **250 ms** para contar como abierta/cerrada (antes 50 ms: una puerta que se
mueve despacio cerca del imán mandaba 6 eventos en un segundo).

> Ahorro esperado: entre un 20 y un 35 % menos de consumo con la alarma desarmada (depende del router).
> Medilo con un multímetro en serie con la batería para tener el número real de tu placa.

## Cómo subirlo con Arduino IDE
1. Abrí `firmware/seguridad_esp32/seguridad_esp32.ino` (se abren todas las pestañas solas).
2. **Herramientas → Placa → esp32 → ESP32 Dev Module** (core "esp32 by Espressif" 3.x).
3. **Herramientas → Partition Scheme → "Minimal SPIFFS (1.9MB APP with OTA)"**.
   ⚠️ Con la partición por defecto **no entra** y la compilación falla por tamaño.
4. Librerías (Programa → Incluir librería → Gestionar librerías):
   - **NimBLE-Arduino** (h2zero) 2.x
   - **ArduinoJson** (Benoit Blanchon) 7.x
5. **Herramientas → Puerto** → el COM de la placa (en tu PC hoy es **COM3**).
6. Subir (→). Abrí el **Monitor Serie a 115200** para ver lo que hace.

Si la subida no arranca, mantené apretado **BOOT** cuando aparece `Connecting....` y soltalo.

## Qué significa el LED
| LED | Estado |
|---|---|
| Parpadeo rápido continuo | Bluetooth abierto: esperando que la app la configure |
| 2 destellos cada 2 s | Sin WiFi |
| 3 destellos cada 2 s | Hay WiFi pero no llega al servidor |
| 1 destello corto cada 5 s | Todo funcionando |
| Fijo encendido (con BOOT apretado) | Soltá ahora para restablecer de fábrica |

## Botón BOOT
- **5 segundos** → abre el Bluetooth 10 minutos (para cambiar el WiFi desde la app).
- **15 segundos** → restablece de fábrica (borra WiFi y vinculación).

## Cómo funciona
1. Recién flasheada (o reseteada) la placa abre el Bluetooth como `HUB-XXXX`.
2. Desde la app (Placa → Agregar), elegís la red WiFi y la clave. La app le pasa un
   **código de un solo uso** y la URL del servidor.
3. La placa se conecta al WiFi, canjea el código en `/api/dispositivos/provision` y recibe
   su usuario y clave MQTT propios. Queda vinculada a tu casa y cierra el Bluetooth.
4. Cada apertura o cierre se guarda en flash con un número de secuencia y se envía por MQTT.
   Si no hay conexión, se guardan (hasta 32) y se mandan apenas vuelve. El servidor descarta duplicados.
5. Si se desenchufa o se corta el WiFi, el servidor se entera solo (MQTT "última voluntad").

Cambios de WiFi en una placa ya vinculada: solo el dueño desde la app (el servidor firma un
token que la placa verifica). Nadie que pase cerca puede cambiarle la red.

## Pruebas manuales recomendadas
- [ ] Abrir y cerrar la puerta 20 veces rápido: los eventos llegan en orden y sin rebotes.
- [ ] Apagar el router, abrir/cerrar la puerta, prenderlo: los eventos llegan con su hora real.
- [ ] Clave WiFi incorrecta en la app: muestra "contraseña incorrecta".
- [ ] Red inexistente: muestra "no encuentra la red".
- [ ] Apagar el backend: la placa sigue leyendo la puerta y reenvía todo cuando vuelve.
- [ ] Desenchufar la placa: la app la muestra "sin conexión" en menos de un minuto.
- [ ] BOOT 5 s → la app puede cambiar el WiFi. BOOT 15 s → queda de fábrica.
- [ ] "Restablecer" desde la app: la placa se reinicia sin datos y queda desvinculada.

## Producción
Para producción no hay que cambiar nada del firmware: la app le manda la URL del servidor
(`https://seguridad.pckairos.cloud`) y el servidor le entrega `wss://seguridad.pckairos.cloud/mqtt`. Los certificados
HTTPS se validan con el paquete de certificados raíz que trae el ESP32.
