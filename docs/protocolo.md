# Protocolo v2 — contrato entre placa, backend y app

Este documento es la **única fuente de verdad** para firmware (`firmware/`), backend (`backend/`) y app (`app/`).
Si cambiás algo acá, cambialo en los tres lados.

- `deviceId`: MAC WiFi de la placa en 12 caracteres hexadecimales en mayúscula, sin separadores (ej. `A1B2C3D4E5F6`).
- Fechas: en MQTT/BLE, segundos Unix (`ts`). En la API REST, ISO 8601.
- Todo JSON va en UTF-8.

---

## 1. Bluetooth (BLE) — configuración de la placa

La placa **solo anuncia BLE en modo configuración**:
- placa sin WiFi configurado (primer uso o luego de un reset),
- botón BOOT apretado 5 s (abre la ventana 10 min),
- comando MQTT `open_ble` (lo manda el backend cuando el dueño toca "Cambiar WiFi"),
- WiFi caído más de 20 min seguidos (cambio de router).

Nombre anunciado: `HUB-XXXX` (últimos 4 caracteres del `deviceId`).

| Característica | UUID | Propiedades |
|---|---|---|
| Servicio | `6E400001-B5A3-F393-E0A9-E50E24DCCA9E` | — |
| RX (app → placa) | `6E400002-B5A3-F393-E0A9-E50E24DCCA9E` | WRITE, WRITE_NR |
| TX (placa → app) | `6E400003-B5A3-F393-E0A9-E50E24DCCA9E` | NOTIFY |
| INFO | `6E400004-B5A3-F393-E0A9-E50E24DCCA9E` | READ → `{"id":"…","fw":"2.0.0","vinculada":true}` |

**Trama**: cada mensaje es un JSON terminado en `\n`, en ambos sentidos. Se puede partir en varios
fragmentos; el receptor acumula hasta el `\n`. La app pide MTU 185 (Android); la placa fragmenta las
notificaciones según el MTU negociado.

### Comandos app → placa
| Comando | Respuesta |
|---|---|
| `{"cmd":"info"}` | `{"r":"info","id":"…","fw":"2.0.0","vinculada":bool,"wifi":{"ok":bool,"ssid":"…","rssi":-60}}` |
| `{"cmd":"scan"}` | `{"r":"redes","lista":[{"ssid":"Casa","rssi":-52,"seguro":true}]}` (solo 2.4 GHz, sin duplicados, ordenadas por señal) |
| `{"cmd":"setup","ssid":"…","pass":"…","codigo":"…"}` | Placa **sin vincular**: conecta WiFi y se vincula con el código. |
| `{"cmd":"setup","ssid":"…","pass":"…","token":"…"}` | Placa **vinculada**: solo cambia el WiFi. Requiere `token` de configuración. |
| `{"cmd":"factory_reset","token":"…"}` | `{"r":"ok"}` y reinicia sin datos. Requiere `token` si está vinculada. |

`setup` acepta además `"api":"https://…"` opcional para cambiar la URL del backend (solo desarrollo).

### Progreso placa → app (durante `setup`)
```
{"r":"progreso","fase":"wifi_conectando"}
{"r":"progreso","fase":"wifi_ok"}
{"r":"progreso","fase":"vinculando"}        (solo si se mandó codigo)
{"r":"progreso","fase":"vinculada"}
{"r":"progreso","fase":"mqtt_ok"}
{"r":"progreso","fase":"listo"}             (fin exitoso)
```
Error (fin con falla):
```
{"r":"error","fase":"wifi","motivo":"clave_incorrecta"|"red_no_encontrada"|"timeout"}
{"r":"error","fase":"vinculacion","motivo":"codigo_invalido"|"ya_vinculada"|"sin_internet"|"servidor"}
{"r":"error","fase":"mqtt","motivo":"timeout"}
{"r":"error","fase":"comando","motivo":"token_invalido"|"json_invalido"|"ocupado"|"desconocido"}
```
Si el WiFi nuevo falla y la placa tenía uno anterior, vuelve al anterior.

### Token de configuración (placa ya vinculada)
Lo genera el backend (`POST /api/dispositivos/:id/token-config`) solo para el DUEÑO o un ADMIN:
```
token = "<exp>.<firma>"
exp   = segundos Unix de vencimiento (ahora + 600)
firma = hex( HMAC-SHA256( clave = secret (32 bytes), mensaje = "<deviceId>|<exp>" ) )
```
`secret` son 32 bytes aleatorios que la placa genera la primera vez y comparte con el backend al
vincularse. La placa verifica la firma sin internet. Si tiene hora NTP, rechaza tokens vencidos; si no
tiene hora, acepta el token solo dentro de los 10 min de la ventana BLE.

---

## 2. Vinculación por HTTPS (placa → backend, una sola vez)

`POST {api}/api/dispositivos/provision` (sin JWT, con límite de intentos)
```json
{ "deviceId": "A1B2C3D4E5F6", "codigo": "<código de vinculación>", "secret": "<64 hex>", "fw": "2.0.0" }
```
Respuestas:
| HTTP | Cuerpo | Motivo BLE |
|---|---|---|
| 200 | `{"mqtt":{"url":"wss://api…/mqtt","user":"A1B2C3D4E5F6","pass":"…"},"casaId":1}` | — |
| 400 | `{"error":"codigo_invalido"}` (no existe, vencido o usado) | `codigo_invalido` |
| 409 | `{"error":"ya_vinculada"}` (vinculada a **otra** casa) | `ya_vinculada` |

Si la placa ya estaba vinculada a la **misma** casa, se re-vincula: se rotan secreto y credenciales MQTT.

**Respuesta perdida**: si la placa no recibe la respuesta (`HTTP -1`), repite el canje hasta 3 veces (cada 2 s).
Dentro de los 2 minutos del canje, el backend reconoce el reintento (mismo `deviceId` y mismo `secret`) y
devuelve credenciales MQTT nuevas en vez de `codigo_invalido`. Esta ruta responde sin cabeceras de seguridad web
(`helmet`) ni de límite de intentos, para no llenar el búfer HTTP del ESP32.
Al vincular, el backend reinicia `ultimoSeq` a 0.

---

## 3. MQTT

El broker MQTT está **incluido en el backend** (aedes): en producción las placas se conectan por
`wss://<api>/mqtt` (TLS del proxy del VPS); en la red local también por TCP (`mqtt://<ip-pc>:1884`).
Sin acceso anónimo: usuario = `deviceId` = clientId, clave entregada al vincularse (el backend guarda
solo su hash). ACL: la placa publica solo en `dev/{deviceId}/state|event|telemetry|ack|log` y se suscribe
solo a `dev/{deviceId}/cmd`.

| Topic | Sentido | QoS | Retain | Payload |
|---|---|---|---|---|
| `dev/{id}/state` | placa → | 1 | sí | `{"online":true,"puerta":"abierta"\|"cerrada","fw":"2.0.0","ssid":"…","rssi":-60,"ip":"…","bat":85,"mv":4010,"carga":false,"diag":{…}}` |
| `dev/{id}/state` (LWT) | broker → | 1 | sí | `{"online":false}` |
| `dev/{id}/event` | placa → | 1 | no | `{"seq":12,"tipo":"PUERTA_ABIERTA"\|"PUERTA_CERRADA","ts":1730000000,"hace":2}` |
| `dev/{id}/telemetry` | placa → | 0 | no | `{"rssi":-61,"uptime":3600,"heap":120000,"bat":85,"mv":4010,"carga":false}` cada 60 s. `carga`: el cargador de la pila está enchufado (mientras tanto `bat` sube de a poco, como en un celular) |
| `dev/{id}/log` | placa → | 0 | no | Texto plano (no JSON): lo que imprime la placa, solo con el monitor activo. Trozos de hasta 900 bytes cada ~500 ms |
| `dev/{id}/cmd` | backend → | 1 | no | `{"id":"<uuid>","cmd":"factory_reset"\|"open_ble"\|"reboot"\|"ping"}` · `{"id","cmd":"ahorro","activo":bool,"dormir":60}` |
| `dev/{id}/ack` | placa → | 1 | no | `{"id":"<uuid>","ok":true,"error":null}` |

- `seq` empieza en 1 luego de cada vinculación y sube de a 1. La placa lo guarda en flash y guarda en
  cola (hasta 32) los eventos que no pudo enviar. El backend descarta `seq <= ultimoSeq` (duplicados).
- `ts = 0` significa "la placa todavía no tiene hora": el backend usa la hora de recepción.
- `hace` (firmware 2.3+): segundos desde que pasó, con el reloj de la placa. Si fue antes de armar, no dispara la alarma.
- `state` se publica al conectar, cuando cambia la puerta y cuando cambia el WiFi.
- El backend toma el `deviceId` **solo del topic**, nunca del payload.
- Offline: por LWT o desconexión, con 30 s de gracia (evita falsas alarmas por cortes breves);
  respaldo: 150 s sin `state` ni `telemetry`. El evento `DISPOSITIVO_OFFLINE` guarda en `valor` lo que vio el
  servidor: `sin_respuesta` (dejó de mandar el ping de 30 s), `conexion_perdida` (error de red) o `conexion_cerrada`.
- Avisos de "sin conexión": con la alarma armada al instante (familia, guardia y SMS); desarmada, recién si
  sigue desconectada 5 min (solo la familia). Mientras siga así se recuerda cada 6 h (cada 24 h pasados 2 días)
  y al volver se avisa "conectado de nuevo" (push `tipo: "ONLINE"`) solo si se había avisado la desconexión.
- `diag` (firmware 2.2+, opcional, en el `state` al conectar): qué pasó desde el último reporte.
  `{"wifi":200,"cw":2,"cm":3,"rr":"watchdog","up":600,"ps":"min","wr":1,"ant":"A1B2C3/6"}` = motivo del último corte de WiFi
  (código del ESP32), cortes de WiFi, cortes de la conexión con el servidor, motivo del último reinicio (solo
  recién prendida), segundos prendida y ahorro del WiFi aplicado (`max`/`min`), veces
  que reinició el WiFi por no llegar al servidor y antena a la que se conectó (2.3+). Se guarda en el `valor` del
  evento `DISPOSITIVO_ONLINE`.
- La telemetría (cada 60 s) se escribe en la base solo si cambió el %, el cargador o la señal (±10 dBm), o cada
  10 min. Cada 10 min (y al enchufar/desenchufar el cargador) se guarda una lectura en `LecturaBateria` (30 días).
- Si el broker rechaza las credenciales (CONNACK 4 o 5) 20 veces seguidas (~2 min), la placa se considera
  desvinculada: borra sus credenciales MQTT y abre el Bluetooth. Si el backend no puede verificarlas por un
  error propio (ej. la base caída) responde CONNACK 3 (servidor no disponible), que la placa no cuenta.
- `bat` (0–100) y `mv` (milivoltios) solo vienen si la placa tiene batería conectada al divisor (GPIO34).
- Batería baja: el backend avisa por push a la familia una vez al 20 % (`BATERIA_BAJA`, INFO) y otra al 10 %
  (ALERTA). Vuelve a avisar recién después de superar el 30 % (la cargaron).
- `factory_reset`: la placa manda el `ack`, borra todo y reinicia en modo configuración.
- `monitor` (`{"activo":bool}`): monitor serial por internet. Con `true` la placa manda por `log` lo último que
  imprimió (buffer de 3 KB, incluye el arranque) y todo lo nuevo, más un resumen (versión, tiempo prendido, motivo
  del último reinicio, WiFi, memoria, puerta, batería) y la batería cada 10 s. Se apaga sola a los 6 min: el
  backend lo renueva cada 2 minutos mientras algún admin mira, y manda `false` cuando se va el último.
  Socket.IO (solo ADMIN): `monitor:abrir {deviceId}` → ack `{ok, online}`; `monitor:cerrar {deviceId}`;
  el servidor emite `monitor:linea {deviceId, texto}` y `monitor:estado {deviceId, online}`.
- `ahorro` (hibernación): el backend lo manda al armar/desarmar y cada vez que la placa se conecta.
  `activo: true` con la alarma desarmada o si el dispositivo quedó afuera del armado parcial → CPU a 80 MHz, WiFi en
  ahorro máximo y LED de "OK" apagado; `false` → modo normal. El sensor, el MQTT y la batería siguen funcionando igual.
  Con el Bluetooth abierto (configuración) la placa queda en modo normal.
- **Dormir** (firmware 2.3+): con `activo: true` viene `dormir: 60`, el permiso para dormir esos segundos con el WiFi
  apagado. Vale solo para esa conexión: en cada una, tras el primer `state`, el backend vuelve a mandar `ahorro`. Antes de
  dormir la placa publica `state {"online":true,"duerme":60}` (QoS 0) y se desconecta; el backend la deja `online` con
  `durmiendo: true` y la da por desconectada si falta 210 s. Si no recibió el modo, lo pide con `"pide":true` en la telemetría.
  Los comandos para una placa dormida (`open_ble`, `reboot`, `factory_reset`) se guardan y se mandan al despertarse.
- **Armar**: `PUT /api/casas/:id/alarma` deja la casa `armando` y a cada dispositivo `armado: "PENDIENTE"` hasta que contesta
  `ahorro activo:false` (`"LISTO"`). Con todos listos pasa a `alarmaArmada: true`; antes no suena nada. Al que no contesta en
  130 s le queda `"FALLO"` y se avisa (push `tipo: "ARMADO"`): la casa se arma con los demás, o no se arma si no contestó
  ninguno. `POST /api/casas/:id/alarma/reintentar` prueba solo con los que fallaron. Si uno aparece después, se arma solo.
- **Cámaras que vigilan**: el mismo `PUT` acepta `camaras: [ids]` (sin mandarlo: ninguna, o las que ya estaban si está
  armada). El servidor mira el video de esas cámaras (no usa ni cambia la detección de movimiento de la cámara) y, si ve a
  una persona moviéndose, crea `PERSONA_DETECTADA` y dispara la alarma igual que una puerta (push con `camaraId`, SMS,
  retardo de entrada). Entran en el armado como un dispositivo más: `estado` `PENDIENTE`, `LISTO`, `FALLO`, o `CAIDA` si
  se corta 90 s mientras vigila (se avisa). Recién avisan desde `camarasDesde` (60 s después de tocar "armar", para
  salir). Una misma cámara no repite el aviso antes de 2 minutos. La foto: `GET /api/camaras/detecciones/:eventoId`
  (quien puede ver las cámaras de la casa; se borra a los 30 días).

---

## 4. Socket.IO (backend → app)

Conexión: `io(API_URL, { auth: { token: <accessToken> }, transports: ['websocket'] })`.
El servidor une al socket a sus rooms según el usuario (`user:{id}`, `casa:{id}` por cada casa,
`barrio:{id}` para los guardias —solo barrios activos con guardia que cubren— y `admins`). La app no necesita emitir nada.

**Paquetes y guardia**: una casa es `BARRIO` (pertenece a un barrio) o `INDIVIDUAL`. Tiene guardia solo si es `BARRIO`
y su barrio está activo con `tieneGuardia`. Sin guardia, la alarma avisa al dueño y la familia (push) y por SMS, no crea
`EventoEstado` y los guardias no la ven. "Guardias" en las tablas = los guardias que cubren el barrio de la casa.

| Evento | Payload | Quién lo recibe |
|---|---|---|
| `casa:estado` | `EstadoCasa` (ver abajo) | miembros de la casa, guardias, admins |
| `evento:nuevo` | `EventoDTO` (ver abajo) | miembros de la casa, guardias, admins |
| `evento:estado` | `{eventoId, casaId, estado, guardia:{id,nombre}\|null, nota}` | guardias, admins, miembros |
| `dispositivo:config` | `{deviceId, casaId, fase:"vinculada"\|"desvinculada"\|"reset"}` | miembros de la casa, admins |

```ts
type EstadoCasa = {
  casaId: number;
  alarmaArmada: boolean;
  armando: boolean;             // esperando que confirmen los dispositivos
  puertaAbierta: boolean;       // alguno abierto
  online: boolean;              // todos conectados (y al menos uno)
  dispositivosOffline: number;
  armadoParcial: boolean;       // armada con algún dispositivo afuera
  tieneGuardia: boolean;
  dispositivos: {               // por orden de vinculación
    id: number; deviceId: string; nombre: string | null;   // "Puerta principal", "Ventana cocina"
    online: boolean; puertaAbierta: boolean | null;
    rssi: number | null; ssid: string | null; bateria: number | null;  // bateria 0–100
    armado: 'PENDIENTE' | 'LISTO' | 'FALLO' | null; durmiendo: boolean;
    excluido: boolean;          // armado parcial: no dispara la alarma ni alerta si se desconecta
    firmwareVersion: string | null; ultimaConexion: string | null;
  }[];
  camaras: { id: number; nombre: string; vigila: boolean;
             estado: 'PENDIENTE' | 'LISTO' | 'FALLO' | 'CAIDA' | null }[];
  camarasDesde: string | null;  // desde cuándo pueden avisar las que vigilan
};

type EventoDTO = {
  id: number;
  tipo: 'PERSONA_DETECTADA' | 'PUERTA_ABIERTA' | 'PUERTA_CERRADA' | 'ALARMA_ARMADA' | 'ALARMA_DESARMADA'
      | 'DISPOSITIVO_OFFLINE' | 'DISPOSITIVO_ONLINE' | 'DISPOSITIVO_VINCULADO' | 'BATERIA_BAJA' | 'PRUEBA';
  severidad: 'INFO' | 'ALERTA' | 'CRITICA';
  fechaHora: string;            // ISO
  alarmaArmada: boolean;        // estado de la alarma en ese momento
  valor: string | null;         // dato extra: % de batería en BATERIA_BAJA
  casa: { id: number; nombre: string | null; calle: string | null; numero: string | null;
          manzana: string | null; barrio: string | null } | null;
  dispositivo: { deviceId: string; nombre: string | null } | null;
  camara: { id: number; nombre: string } | null; tieneFoto: boolean;   // PERSONA_DETECTADA
  usuario: { id: number; nombre: string } | null;     // quién armó/desarmó
  estado: { estado: 'PENDIENTE' | 'EN_CURSO' | 'RESUELTO' | 'FALSA_ALARMA';
            guardia: { id: number; nombre: string } | null; nota: string | null } | null;
};
```

---

## 5. API REST (resumen)

Base: `API_URL`. Autenticación: `Authorization: Bearer <accessToken>` (15 min). Errores:
`{"error":"<codigo>","mensaje":"<texto para mostrar>"}`.

### Auth
| Método | Ruta | Cuerpo / Respuesta |
|---|---|---|
| POST | `/auth/login` | `{email,password}` → `{accessToken,refreshToken,usuario}` |
| POST | `/auth/registro` | `{nombre,apellido,email,password,telefono?,codigo?,direccion?:{calle,numero,manzana?}}` → igual que login (201). Sin código: casa INDIVIDUAL propia (dueño). `B-…`: casa nueva en ese barrio (dueño). `F-…`: se suma como FAMILIAR a esa casa. Dirección obligatoria salvo con `F-`. Errores: `codigo_invalido` (400), `sin_direccion` (400), `email_en_uso` (409) |
| POST | `/auth/olvide-password` | `{email}` → 204 siempre (no revela si el email existe). Si es una cuenta activa manda por email un código de 6 dígitos (vale 15 min, uno nuevo anula el anterior, como máximo uno por minuto). `correo_no_configurado` (503) en producción sin Brevo; `correo_fallo` (503) si Brevo no lo aceptó |
| POST | `/auth/restablecer-password` | `{email,codigo,nueva}` → igual que login: cambia la contraseña sin pedir la anterior, cierra las otras sesiones y queda logueado. Errores: `codigo_invalido` (400), `demasiados_intentos` (400, tras 5 códigos mal: hay que pedir otro) |
| POST | `/auth/refresh` | `{refreshToken}` → `{accessToken,refreshToken,usuario}` (rota) |
| POST | `/auth/logout` | `{refreshToken, pushToken?}` → 204 |
| POST | `/auth/cambiar-password` | `{actual,nueva}` (JWT) → 204 |

### Usuario actual
| GET | `/api/me` | `{id,nombre,apellido,email,telefono,rol,debeCambiarPassword,casas:[{id,nombre,paquete,barrio,rolCasa}]}` |
|---|---|---|
| POST | `/api/push-tokens` | `{token,plataforma}` |
| DELETE | `/api/push-tokens` | `{token}` |
| POST | `/api/me/notificacion-prueba` | push de prueba al usuario |

### Cliente (miembro de la casa)
| Método | Ruta | Notas |
|---|---|---|
| GET | `/api/casas/mias` | `[Casa]` con `paquete`, `barrio` (nombre), `rolCasa` y `estado: EstadoCasa` |
| PUT | `/api/casas/:id/alarma` | `{armada, excluir?: number[]}` → `{estado, advertencia?: "puerta_abierta"}`. `excluir`: dispositivos que quedan afuera de este armado (armado parcial; al desarmar se limpia). No se puede dejar todo afuera |
| GET | `/api/casas/:id/eventos?cursor=&limit=` | `{items:EventoDTO[], siguiente:number\|null}`. Las aberturas solo se registran con la alarma armada; las conexiones y desconexiones con la alarma desarmada no se incluyen |
| GET | `/api/casas/:id/miembros` | `[{usuarioId,nombre,apellido,email,telefono,rol}]` |
| POST | `/api/casas/:id/miembros` | `{email}` (DUEÑO) agrega un FAMILIAR existente |
| DELETE | `/api/casas/:id/miembros/:usuarioId` | DUEÑO |
| POST | `/api/casas/:id/codigo-familia` | DUEÑO → `{codigoFamilia}` (genera uno nuevo; el anterior deja de servir). `GET /mias` lo devuelve solo al dueño |
| POST | `/api/casas/:id/codigo-vinculacion` | DUEÑO, `{nombre?}` (nombre del dispositivo nuevo, máx. 40) → `{codigo, expiraEn}`. Una casa puede tener varios dispositivos |
| GET/POST | `/api/contactos` | propios, máx. 2, `{nombre,telefono(E.164),relacion?}` |
| PUT/DELETE | `/api/contactos/:id` | propios |

### Dispositivos
| Método | Ruta | Notas |
|---|---|---|
| POST | `/api/dispositivos/provision` | lo llama la placa (sección 2). Nombre: el del código; si no tiene, el anterior (misma casa) o "Puerta principal" / "Dispositivo N" |
| GET | `/api/dispositivos/:id` | miembro, guardia (de su barrio) o admin |
| PUT | `/api/dispositivos/:id` | DUEÑO/ADMIN, `{nombre}` → cambia el nombre |
| POST | `/api/dispositivos/:id/token-config` | DUEÑO/ADMIN → `{token, expiraEn}` |
| POST | `/api/dispositivos/:id/modo-config` | DUEÑO/ADMIN → manda `open_ble`; `{ok:true}` o 202 si no respondió |
| POST | `/api/dispositivos/:id/reiniciar` | DUEÑO/ADMIN → manda `reboot` (no borra nada); `{ok:true}` o 202 si no está conectado |
| POST | `/api/dispositivos/:id/reset` | DUEÑO/ADMIN → `factory_reset` + desvincula |
| DELETE | `/api/dispositivos/:id/vinculo` | DUEÑO/ADMIN → desvincula sin tocar la placa |

### Guardia
Todo filtrado a las casas con guardia de los barrios que cubre el guardia (el admin ve todo; una casa ajena da 404).
`GET /api/guardia/resumen` (`dispositivosOffline` en vez de `placasOffline`),
`GET /api/guardia/casas` (`cantidadDispositivos`, `dispositivosOffline`), `GET /api/guardia/casas/:id`,
`GET /api/guardia/eventos?estado=&casaId=&cursor=`, `POST /api/guardia/eventos/:id/tomar`,
`POST /api/guardia/eventos/:id/resolver {resultado:'RESUELTO'|'FALSA_ALARMA', nota?}`,
`POST /api/guardia/casas/:id/resolver-todo`.

### Admin
`GET|POST /api/admin/usuarios`, `PUT /api/admin/usuarios/:id` (guardias: `barrioIds:number[]` = barrios que cubre),
`POST /api/admin/usuarios/:id/reset-password` → `{passwordTemporal}`,
`GET /api/admin/casas?q=&paquete=&barrioId=`, `POST /api/admin/casas`, `GET|PUT /api/admin/casas/:id`
(`paquete: BARRIO|INDIVIDUAL`, `barrioId` obligatorio con BARRIO y se ignora con INDIVIDUAL),
`GET|POST /api/admin/barrios` (con `codigoRegistro`), `POST /api/admin/barrios/:id/codigo` (genera el código para que los vecinos se registren; el anterior deja de servir), `PUT /api/admin/barrios/:id` `{nombre?, tieneGuardia?, activo?}`,
`GET /api/admin/sistemas` → `{barrios:[{...barrio, guardias, casas, casasArmadas, dispositivos, dispositivosOffline}], individuales:{...}}`,
`PUT /api/admin/casas/:id/miembros` `{miembros:[{usuarioId,rol}]}`,
`GET /api/admin/dispositivos?estado=`, `GET /api/admin/sistema`.

### Cámaras IP (ver docs/GUIA_CAMARAS.md)
Ver (miembros de la casa, admin y guardia solo si `Casa.guardiaVeCamaras`):
`GET /api/camaras/casa/:casaId` → `[{id, casaId, nombre, marca, tienePtz, orden, activa}]` (sin datos de conexión),
`GET /api/camaras/:id/foto` → JPEG (se guarda 15 s),
`POST /api/camaras/:id/sesion` → `{url:"/api/camaras/video?pase=…", venceEn}` (pase de 60 s y un solo uso; 503 `video_no_configurado` sin go2rtc),
`POST /api/camaras/:id/ptz` `{accion:"mover", x?, y?, zoom?}` (−1 a 1; la app lo repite cada ~1 s mientras se aprieta y el servidor frena a los 2,5 s sin repetición) | `{accion:"detener"}` | `{accion:"ir"|"guardar", posicion:1..8}` (la guardia no puede guardar) → 204,
`GET /api/camaras/:id/posiciones` → `{posiciones:number[]|null}` (null = la cámara no lo informa). `ir` a una vacía da 404 `sin_posicion`; `guardar` pisa la que
hubiera y da 502 `posicion_no_guardada` si la cámara no la guardó,
`GET /api/camaras/:id/ajustes` → `{movimiento:boolean|null, luz:"APAGADA"|"AUTOMATICA"|"PRENDIDA"|"OTRO"|null}` (null = no lo permite; solo `ICSEE_DVRIP`) y
`PUT /api/camaras/:id/ajustes` `{movimiento?, luz?}` → cómo quedó (la guardia no puede). Sin `movimiento` la cámara no graba.
`GET /api/camaras/:id/senal` → `{conexion:"WIFI"|"CABLE"|"SIN_CONEXION"|null, senal:1..100|null}`: la señal que mide la cámara (`WifiRouteInfo`, mensaje 1020;
null = no la informa; solo `ICSEE_DVRIP`). Se le pregunta como mucho cada 5 s aunque la miren varios.

Video en vivo: WebSocket `GET /api/camaras/video?pase=…`. El backend lo empalma con go2rtc (`/api/ws?src=cam{id}`):
la app manda `{"type":"mse","value":"<códecs>"}` y recibe `{"type":"mse","value":"video/mp4; codecs=…"}` y luego pedazos fMP4 binarios.
La app confirma cada 200 ms los bytes recibidos con `{"type":"visto","value":n}` (no llega a go2rtc): si lo último confirmado salió hace más de 2 s, el backend
saltea imagen hasta la próxima completa (`atraso.ts`). A una app que no confirma se le manda todo.
La app reproduce imagen y sonido por separado: estas cámaras apagan el micrófono mientras giran y, juntos, la imagen se quedaba esperando al sonido.
El sonido viene en el mismo video (FLAC) y la app arranca en silencio. A la guardia el backend le manda solo la imagen.

Grabaciones de la tarjeta SD (mismos permisos; solo `ICSEE_DVRIP`, las otras dan 400 `sin_grabaciones`). Las horas son las del
reloj de la cámara, sin zona horaria. `origen` = `INTERNA` (por defecto) | `EXTERNA` (nube; 403 `sin_memoria_externa` si la casa no la
tiene, 503 `nube_no_configurada`). Con `EXTERNA`, `memoria` es null y viene `nube:{desde, copiadoHasta, dias, soloConAlarma}`:
`GET /api/camaras/:id/grabaciones?fecha=AAAA-MM-DD` → `{origen, fecha, memoria:{totalMb, libreMb, desde}|null, tramos:[{desde, hasta}]}`,
`GET /api/camaras/:id/grabaciones/dias?mes=AAAA-MM` → `{mes, dias:["AAAA-MM-DD"]}`,
`POST /api/camaras/:id/grabaciones/sesion` `{desde, hasta}` (`"AAAA-MM-DD HH:MM:SS"`, mismo día) → `{url:"/api/camaras/grabacion?pase=…", venceEn}`.
Por ese WebSocket el servidor manda fMP4 (binario) y `{tipo:"formato",mime}` | `{tipo:"hora",m,r}` (el segundo `m` del video es la hora `r`) |
`{tipo:"fin"}` | `{tipo:"error",mensaje}`; la app manda `{tipo:"pausa"}` | `{tipo:"seguir"}`.

Descargar (hasta 10 min, la guardia no): `POST /api/camaras/:id/grabaciones/descarga` `{desde, hasta, origen?}` → 202 `{id}`;
`GET /api/camaras/descargas/:id` → `{estado:"preparando"|"listo"|"error", avance, mensaje, bytes, url}`; `DELETE` lo cancela. `url` es
`GET /api/camaras/descarga/:pase` (sin sesión, vence a los 30 min) → MP4. Vaciar (admin): `POST /api/camaras/admin/:id/vaciar`
`{origen:"INTERNA"|"EXTERNA"}`.

Memoria externa: `Casa.memoriaExterna` la prende el admin (`PUT casa/:casaId/ajustes` `{memoriaExterna?, memoriaExternaSiempre?}`;
con `memoriaExternaSiempre: false`, que es lo inicial, guarda solo lo grabado con la alarma armada, de 1 min antes a 5 después). El servidor copia lo que graba la
tarjeta (backend/src/modules/camaras/copia.ts) a Backblaze B2 y guarda 30 días; `POST /api/camaras/admin/nube/probar` → `{ok, mensaje}`.
`GET /api/camaras/casa/:casaId` suma `memoriaExterna` a cada cámara, y el del admin `nubeDisponible` y, por cámara, `nube:{bytes, copiaHasta, copiaEn, copiaError}`.

Admin (`/api/camaras/admin/…`): `GET casa/:casaId` → `{ajustes:{direccionPublica, guardiaVeCamaras, ipPublicaPlaca}, videoDisponible, camaras:[…con ipLocal, puertos, usuario, tienePassword, rutaRtsp, calidad]}`,
`PUT casa/:casaId/ajustes` `{direccionPublica?, guardiaVeCamaras?}`, `POST casa/:casaId` (máx. 16 por casa), `PUT :id`, `DELETE :id`
(`password`: sin mandar = no cambia, `""` = sin clave; se guarda cifrada y nunca se devuelve),
`POST probar` `{...datos, casaId, camaraId?}` → `{destino, video, imagen, control}`.

Marca `ICSEE_DVRIP` (Testigo T889 y otras ICSee nuevas, sin RTSP ni ONVIF): video y giro por el protocolo propio de
Xiongmai en un solo puerto (34567, guardado en `puertoRtsp`; `puertoOnvif` = null). El video lo trae go2rtc con
`dvrip://usuario:clave@host:puerto?channel=0&subtype=0|1` y el giro va por `OPPTZControl` (backend/src/modules/camaras/dvrip.ts).
Las posiciones guardadas se leen de `Uart.PTZPreset`, la detección de movimiento es `Detect.MotionDetect` (`Enable`) y la luz
`Camera.WhiteLight` (`WorkMode`: `Close` | `Intelligent` | `KeepOpen`); se leen con el mensaje 1042 y se escriben enteras con el 1040.

Dirección de la casa para llegar a las cámaras: `Casa.direccionPublica` (a mano) o, si no hay, `Dispositivo.ipPublica`
(IPv4 pública desde la que se conectó la placa por MQTT; las privadas no se guardan). Con dirección pública se usan los
puertos externos (abiertos en el router); sin ella, la IP local y los puertos de la cámara (servidor en la misma red).

`GET /health` y `GET /api/health` (públicos) → `{ok, db, mqtt, hora}` (solo `SELECT 1`).
`GET /api/salud` (pública, para el cron-job) → escribe y lee en la base: `{ok, db:{escritura, lectura, ms, llamadas}, conteos, mqtt, hora}`.
