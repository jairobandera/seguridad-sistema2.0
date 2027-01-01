# Guía: cámaras IP

Con esta guía se suman cámaras IP a una casa. La familia las ve en vivo y las gira desde la pestaña **Cámaras** de la
app. Están pensadas para las **Testigo T889** (app ICSee), pero sirve cualquier cámara con **RTSP** (video) y, para
girar, **ONVIF**.

> **Testigo T889 (y otras ICSee nuevas):** traen cerrados RTSP y ONVIF y solo abren el puerto **34567** (el protocolo
> propio de ICSee). El sistema habla ese protocolo: el video y el giro van por ese único puerto. En el panel se elige
> la marca **"Testigo / ICSee"**.

```
App del cliente ──► Backend (VPS) ──► go2rtc (VPS, interno) ──► Router de la casa (puerto abierto) ──► Cámaras
                     │
                     └── giro y zoom ─────────────────────────► Router de la casa ────────────────────► Cámaras
```

- **go2rtc** (gratis, https://github.com/AlexxIT/go2rtc) toma el video de la cámara y lo entrega en un formato que el
  celular reproduce. Solo el backend le habla: no queda expuesto a internet.
- La app **nunca** recibe la IP ni la contraseña de la cámara. Pide al backend un pase que dura 60 segundos y sirve
  una sola vez.
- **No hace falta DDNS**: el servidor toma la IP pública de la casa de la conexión de la placa ESP32. Si la casa no
  tiene placa, en el panel se puede escribir una dirección a mano (DDNS o IP fija).
- Solo el **admin** carga las cámaras. La **guardia** las ve únicamente si el admin lo habilita en esa casa.

> **Atajo:** la herramienta `herramientas/instalar-camaras.cmd` hace sola los pasos 3 a 6 (encuentra las cámaras,
> elige IP fijas y puertos, te da lo que va en el router y opcionalmente las carga en el panel). Ver
> `herramientas/LEEME.md`.

## Índice
1. [Servidor: go2rtc (se hace una sola vez)](#1-servidor-go2rtc-se-hace-una-sola-vez)
2. [En tu PC (desarrollo)](#2-en-tu-pc-desarrollo)
3. [En cada casa: comprobar la IP pública](#3-en-cada-casa-comprobar-la-ip-pública)
4. [En cada casa: configurar las cámaras en ICSee](#4-en-cada-casa-configurar-las-cámaras-en-icsee)
5. [En cada casa: abrir los puertos del router](#5-en-cada-casa-abrir-los-puertos-del-router)
6. [Cargar las cámaras en el panel admin](#6-cargar-las-cámaras-en-el-panel-admin)
7. [Problemas comunes](#7-problemas-comunes)

---

## 1. Servidor: go2rtc (se hace una sola vez)

> Esto **no se hace desde el chat del código**: se pasa al chat donde está la configuración de la VPS (Hostinger).
> El texto de abajo se puede pegar tal cual.

**Para pegar en el chat de la VPS:**

> Hay que agregar video de cámaras IP al backend de GuardiEl. Necesito:
>
> 1. **Correr go2rtc al lado del backend**, en la misma VPS y en la misma red interna (si el backend está en Docker,
>    como un contenedor más):
>    - Imagen oficial: `alexxit/go2rtc` (última versión 1.9.x; trae ffmpeg, que se usa para las fotos).
>    - **Sin publicar puertos ni dominio**: solo lo usa el backend por adentro. No tiene que quedar abierto a internet.
>    - Su archivo de configuración `go2rtc.yaml` (en una carpeta o volumen persistente, `/config` en Docker):
>      ```yaml
>      api:
>        listen: ":1984"
>      rtsp:
>        listen: ""
>      webrtc:
>        listen: ""
>      log:
>        level: warn
>      ```
> 2. **Una variable nueva en el backend**: `GO2RTC_URL` = la dirección interna de go2rtc con el puerto 1984
>    (por ejemplo `http://go2rtc:1984` si el contenedor se llama go2rtc, o `http://127.0.0.1:1984` si corre en la
>    misma máquina sin Docker).
> 3. **Desplegar el backend nuevo** (lo último de GitHub, rama `main`). Al arrancar aplica solo la migración de la base
>    `20261219120000_camaras` (tabla Camara rehecha, columnas nuevas en Casa y Dispositivo).
> 4. Que el proxy que tenga delante el backend deje pasar **WebSockets** en la ruta `/api/camaras/video` (igual que
>    ya pasan `/mqtt` y `/socket.io`).
> 5. Que la VPS pueda **salir** por TCP a los puertos que se abren en los routers de las casas (34561–34569 para las
>    ICSee; 5541–5549 y 8891–8899 para otras marcas). Normalmente ya puede: el firewall solo frena lo que entra.
> 6. Decirme la **IP pública de la VPS** (va en el router de cada casa, para que solo el servidor entre a las cámaras).

**Cómo saber que quedó bien:** en el panel admin, dentro de una casa, la tarjeta **Cámaras** ya **no** muestra el
aviso rojo "El servidor todavía no tiene go2rtc configurado".

---

## 2. En tu PC (desarrollo)

1. Bajá go2rtc para Windows desde https://github.com/AlexxIT/go2rtc/releases (archivo `go2rtc_win64.zip`) y
   descomprimilo en una carpeta, por ejemplo `C:\go2rtc`.
2. Para las fotos de la lista hace falta **ffmpeg**. Bajalo de https://www.gyan.dev/ffmpeg/builds/ (la versión
   "essentials") y copiá `ffmpeg.exe` a la misma carpeta de go2rtc.
3. En esa carpeta creá `go2rtc.yaml` con el mismo contenido del punto 1.1, pero con esta línea en `api`:
   ```yaml
   api:
     listen: "127.0.0.1:1984"   # solo tu PC
   ```
4. Abrí `go2rtc.exe` (doble clic). Queda una ventana negra abierta: dejala así.
5. En `backend/.env` agregá:
   ```
   GO2RTC_URL=http://127.0.0.1:1984
   ```
6. Reiniciá el backend (`npx pnpm@10 dev`). Si nunca corriste la migración nueva en tu base de desarrollo:
   ```powershell
   npx prisma migrate deploy
   ```
   (desde la carpeta `backend`).

Con la PC en la misma red que las cámaras **no hace falta abrir puertos**: si la placa se conecta desde tu misma red,
el servidor usa directamente la IP local de cada cámara.

---

## 3. En cada casa: comprobar la IP pública

Abrir puertos solo funciona si la casa tiene **IP pública** (sin CGNAT).
1. Con un celular o PC conectado al WiFi de la casa abrí https://api.ipify.org: muestra la IPv4 pública.
2. En el router entrá a **Estatus** y buscá la conexión de **internet** (la que tiene la NAT encendida). En los
   routers de Antel hay varias: la `omci_ipv4_dhcp_...` con IP `10.x` es la interna de Antel y **no** es esa.
3. Si las dos IP coinciden, perfecto. Si la del router empieza con `10.` o con `100.` y no coincide, hay CGNAT:
   en esa casa no se pueden abrir puertos (hay que pedirle a Antel una IP pública o usar otra solución).

---

## 4. En cada casa: preparar las cámaras

### 4.1 Usuario y contraseña de cada cámara
En **ICSee**: entrá a la cámara → ⚙️ → **Acerca del dispositivo**:
- **Nombre de inicio de sesión del dispositivo** = el **usuario** (cada cámara tiene el suyo, por ejemplo `mjua`;
  tocá el ojito para verlo).
- **Contraseña del dispositivo** = la **contraseña**.

Anotalos para cada cámara: se cargan en el panel (paso 6). No los mandes por chat.

### 4.2 IP fija (que no cambie)
ICSee no muestra la IP. Para encontrarla, en una PC conectada al mismo WiFi buscá los equipos de la red: las cámaras
ICSee son las que tienen el **puerto 34567** abierto (o mirá la lista de equipos conectados del router: la cámara es
la que desaparece si la desenchufás). Anotá su **IP** y su **MAC**.

Después, en el router de Antel, **reservá esa IP** para la MAC de la cámara (sección **LAN / DHCP** → reserva o IP
estática → MAC + IP). Por ejemplo:
- Cámara 1: `192.168.1.51`
- Cámara 2: `192.168.1.52`
- Cámara 3: `192.168.1.53`

Reiniciá la cámara para que tome la IP nueva.

### 4.3 Formato de video
Si ICSee tiene la opción (⚙️ → Configuración de video / Codificación), elegí **H.264**: algunos celulares no
reproducen H.265 en vivo. Si no aparece la opción, se deja como está.

### 4.4 Grabaciones en la tarjeta SD (Testigo / ICSee)

1. Poné la tarjeta con la cámara apagada (hasta 128 GB) y prendela.
2. No hay que abrir otro puerto: usa el mismo **34567** del video.
3. En la app: **Cámaras** → **Ver grabaciones** → elegí cámara, fecha y horario → **Aplicar**. Tocá la barra para ir a
   una hora.
4. La cámara graba **cuando hay movimiento** y, al llenarse la tarjeta, borra lo más viejo. Cuántos días entran depende
   del movimiento: un mes son unas 5 horas de movimiento por día con 64 GB, o unas 10 horas con 128 GB (estimado).

### 4.5 Memoria externa (nube, extra del plan)

El servidor copia a Backblaze lo que la cámara graba en su tarjeta y lo guarda **hasta 30 días** (con un tope de 160 GB por
cámara). Si roban o rompen la cámara, lo ya copiado no se pierde.

**Una sola vez, en el servidor:** cargar `B2_ENDPOINT`, `B2_BUCKET`, `B2_KEY_ID` y `B2_APP_KEY` (ver `backend/.env.example`).
El bucket tiene que ser **Private** y la clave, solo de ese bucket con **Read and Write**.

**En cada casa que la contrate:** panel admin → la casa → tarjeta **Cámaras** → prendé **Memoria externa**. Ahí mismo se ve
cuánto ocupa cada cámara, hasta qué hora se copió y si hubo algún error. **Probar Backblaze** revisa la clave y el bucket.

- Al prenderla se elige qué guardar: **Solo con alarma** (viene así: desde 1 minuto antes de armar hasta 5 después de
  desarmar) o **Siempre**. Con "Solo con alarma", si la familia no la arma, en la nube no queda nada: avisarle al cliente.
- Copia de a una cámara por casa y **espera si alguien está mirando**, porque usa el internet de subida de la casa.
- Lo último grabado puede tardar unos minutos en aparecer.
- Al apagarla, lo guardado se borra a los **7 días**.
- Mirar o descargar desde la memoria externa gasta **descarga** de Backblaze (unos 10 MB por minuto). Con los límites en US$ 0
  se corta al llegar a 10 GB guardados o 1 GB bajado en un día: subirlos en **Caps & Alerts** antes de venderla.

### 4.6 Descargar y vaciar

- **Descargar:** en **Ver grabaciones**, botón **Descargar una parte** (hasta 10 minutos). La familia y el admin pueden; la guardia no.
- **Vaciar:** solo el admin, en la tarjeta **Cámaras** de la casa → **Vaciar memoria**. Borra todo lo de una cámara, de la tarjeta
  o de la nube, y no se puede recuperar.

---

## 5. En cada casa: abrir los puertos del router

### Testigo / ICSee (puerto 34567): **una regla por cámara**
En el router de Antel: **Reenvío de puertos** → **Crear nuevo**:

| Nombre | Protocolo | Dirección IP WAN Host | LAN Host | Puerto WAN | Puerto de LAN Host |
|---|---|---|---|---|---|
| cam1 | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.51 | 34561 ~ 34561 | 34567 ~ 34567 |
| cam2 | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.52 | 34562 ~ 34562 | 34567 ~ 34567 |
| cam3 | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.53 | 34563 ~ 34563 | 34567 ~ 34567 |

Para la cámara 4 en adelante: 34564, 34565, etc.

### Otras marcas (RTSP + ONVIF): dos reglas por cámara
| Nombre | Protocolo | Dirección IP WAN Host | LAN Host | Puerto WAN | Puerto de LAN Host |
|---|---|---|---|---|---|
| cam1-video | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.51 | 5541 ~ 5541 | 554 ~ 554 |
| cam1-giro | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.51 | 8891 ~ 8891 | 8899 ~ 8899 |

(cámara 2 → 5542 / 8892, etc.; el puerto de giro de adentro depende de la marca).

En todas las reglas:
- **Conexión WAN**: Auto.
- Marcá **Encendido**.
- Tocá **Aplicar**.

**Dirección IP WAN Host** dice **desde qué IP de internet se puede entrar**. Con la IP del VPS en los dos lados,
**solo tu servidor** llega a las cámaras y para el resto de internet esos puertos están cerrados. Si lo dejás en
`0.0.0.0 ~ 0.0.0.0`, entra cualquiera: no conviene.

**DDNS: no hace falta.** Dejalo en "Apagado". El servidor usa la IP de la casa que ve la placa.

---

## 6. Cargar las cámaras en el panel admin

1. En la app, con el usuario admin: **Casas** → elegí la casa → bajá hasta la tarjeta **Cámaras** →
   **Agregar cámara**.
2. Completá:
   - **Nombre**: Patio, Frente, Garage...
   - **Marca**: Testigo / ICSee (ya viene elegida).
   - **IP de la cámara en la casa**: la del paso 4.2 (ej. `192.168.1.51`).
   - **Usuario** y **Contraseña**: los del paso 4.1 (ej. usuario `mjua`).
   - **Puerto**: en la cámara `34567` (viene puesto); en el router el del paso 5 (cámara 1 → `34561`).
3. Tocá **Probar conexión**. Tiene que dar:
   - ✅ **Video**: la cámara responde y aceptó el usuario y la contraseña.
   - ✅ **Imagen**: llega imagen (solo si go2rtc ya está instalado en el servidor).
   - ✅ **Control de giro**: muestra el modelo de la cámara.
4. **Agregar cámara**. La familia ya la ve en su pestaña **Cámaras**.
5. **Guardia** (opcional): en la misma tarjeta, prendé **La guardia puede ver las cámaras** solo si querés que la
   guardia del barrio las vea en esa casa.

En la app, en el visor de cada cámara:
- **Mantener apretada una flecha** gira la cámara; al soltar se frena. Si se corta internet mientras gira, el servidor
  la frena solo a los 2–3 segundos.
- **Lupa + / −**: zoom (si la cámara tiene).
- **Posiciones 1 a 4**: tocar = ir. Mantener apretado = guardar hacia dónde mira ahora; si ya había una, pregunta antes de
  reemplazarla. Las guardadas se ven pintadas (la guardia no puede guardar).
- **Parlante** (sobre el video): escuchar o silenciar la cámara. Siempre arranca en silencio, el sonido no se guarda en la
  memoria externa y la guardia no lo escucha.
- **Persona con lupa** (sobre el video): recuadra a las personas mientras mirás en vivo. Lo analiza el celular (MediaPipe, de
  Google), no el servidor; la primera vez descarga unos 11 MB. Es una ayuda visual: no avisa, no graba y no dispara la alarma.
- **Detección de movimiento**: al desactivarla la cámara deja de grabar (graba por movimiento). El vivo sigue andando.
- **Luz de la cámara**: apagada siempre, al detectar a alguien (de noche) o prendida.
- **Señal WiFi** (ícono con porcentaje, sobre el video, en la lista y en el panel): la mide la propia cámara. Desde 75 % es muy buena,
  50 buena, 30 regular y menos es mala: conviene acercar el router o poner un repetidor. Se actualiza cada 10 s en el visor y cada 30
  en la lista, así se puede mover la cámara y ver si mejora. No mide la velocidad de internet. Si va por cable o es de otra marca, no sale.
- **Pantalla completa**: botón arriba a la derecha (el video se ve acostado y sigue el control de giro).

---

## 7. Problemas comunes

| Qué pasa | Qué revisar |
|---|---|
| "Video: no se pudo conectar" | La regla del router (IP LAN y puertos), que la cámara tenga la IP fija, que la IP del VPS esté bien en "Dirección IP WAN Host", o que la casa tenga CGNAT (paso 3). |
| Video ✅ pero "Imagen: no llegó" | Usuario o contraseña de la cámara. |
| "La cámara rechazó el usuario o la contraseña" (giro) | La contraseña. Algunas cámaras también fallan si su hora está muy mal: corregila en ICSee. |
| En la app: "Este celular no puede reproducir el formato..." | La cámara está en H.265: pasala a H.264 si ICSee lo permite (paso 4.3), o probá calidad **Baja**. |
| "La cámara bloqueó el usuario por intentos fallidos" | Se probó varias veces con una clave mala: esperá unos minutos y revisá la contraseña. |
| Probar el giro de una ICSee desde la PC (misma red) | En `backend`: `npx tsx scripts/probar-camara-icsee.ts IP USUARIO` (pide la contraseña al arrancar). |
| La prueba dice "Conectando a 192.168.x.x (IP local)" en el servidor | La placa de esa casa todavía no se conectó (no se conoce la IP pública) o está en la misma red que el servidor. Esperá a que la placa se conecte, o cargá la dirección a mano en la tarjeta Cámaras. |
| Se cambió la IP de la casa | No hay que hacer nada: el servidor toma la nueva cuando la placa se reconecta. |
| El video tarda o se corta | Probá calidad **Baja** en la cámara (menos datos). La subida de internet de la casa limita la calidad. |
| Aviso rojo "go2rtc no configurado" | Falta el paso 1 en la VPS (o `GO2RTC_URL` en `backend/.env` en tu PC). |

## Cámaras que vigilan con la alarma armada
Al armar, la app pregunta **"¿Qué cámaras vigilan?"** (se puede elegir ninguna). Si una de las elegidas ve a una persona
moviéndose, suena la alarma igual que con una puerta, con la foto del momento. Anda con la app cerrada: el video lo
mira el servidor y no sale a ningún otro servicio.

- **Empieza 1 minuto después** de tocar "armar", para dar tiempo a salir.
- **No distingue quién es**: no elegir una cámara donde vaya a quedar gente.
- **Puede fallar** a oscuras, con alguien tapado o muy lejos, y confundirse con la tele o un espejo. Es un refuerzo: no
  reemplaza a los sensores.
- No usa la detección de movimiento de la cámara: puede estar apagada.
- Usa internet de la casa mientras está armada (Testigo en calidad baja: unos 100 kbps, ~370 MB cada 8 horas por cámara).
- En el servidor, una cámara sin movimiento usa cerca del 4 % de un núcleo. Con movimiento, hasta ~20 %; las imágenes se
  analizan de a una, así que con muchas cámaras a la vez la detección tarda un poco más.
