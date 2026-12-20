# Guía: cámaras IP

Con esta guía se suman cámaras IP a una casa. La familia las ve en vivo y las gira desde la pestaña **Cámaras** de la
app. Están pensadas para las **Testigo T889** (app ICSee), pero sirve cualquier cámara con **RTSP** (video) y, para
girar, **ONVIF**.

```
App del cliente ──► Backend (VPS) ──► go2rtc (VPS, interno) ──► Router de la casa (puertos abiertos) ──► Cámaras
                     │
                     └── giro y zoom (ONVIF) ──────────────────► Router de la casa ──────────────────────► Cámaras
```

- **go2rtc** (gratis, https://github.com/AlexxIT/go2rtc) toma el video de la cámara y lo entrega en un formato que el
  celular reproduce. Solo el backend le habla: no queda expuesto a internet.
- La app **nunca** recibe la IP ni la contraseña de la cámara. Pide al backend un pase que dura 60 segundos y sirve
  una sola vez.
- **No hace falta DDNS**: el servidor toma la IP pública de la casa de la conexión de la placa ESP32. Si la casa no
  tiene placa, en el panel se puede escribir una dirección a mano (DDNS o IP fija).
- Solo el **admin** carga las cámaras. La **guardia** las ve únicamente si el admin lo habilita en esa casa.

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
> 5. Que la VPS pueda **salir** por TCP a los puertos que se abren en los routers de las casas (5541–5549 y
>    8891–8899). Normalmente ya puede: el firewall solo frena lo que entra.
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

## 4. En cada casa: configurar las cámaras en ICSee

Para cada cámara, en la app **ICSee**:
1. **IP fija**: entrá a la cámara → ⚙️ **Configuración** → **Red** (o "Configuración de red") → apagá DHCP y poné una
   IP fija con el mismo comienzo que el router. Por ejemplo:
   - Cámara 1: `192.168.1.51`
   - Cámara 2: `192.168.1.52`
   - Cámara 3: `192.168.1.53`

   Si ICSee no lo permite, reservale la IP en el router (sección DHCP / reserva de IP).
2. **Contraseña**: poné una contraseña a la cámara (⚙️ → **Contraseña** o "Gestión de usuarios"). El usuario es
   `admin`. Anotala: se carga en el panel.
3. **Video en H.264** (importante): ⚙️ → **Configuración de video** o "Codificación" → **H.264** (no H.265 ni H.265+).
   Muchos celulares no reproducen H.265 en vivo.
4. La Testigo T889 trae **ONVIF encendido en el puerto 8899**. Si tu modelo tiene la opción, verificá que esté
   activado.

---

## 5. En cada casa: abrir los puertos del router

Cada cámara necesita **2 reglas** (video y giro). En el router de Antel: **Reenvío de puertos** → **Crear nuevo**:

| Nombre | Protocolo | Dirección IP WAN Host | LAN Host | Puerto WAN | Puerto de LAN Host |
|---|---|---|---|---|---|
| cam1-video | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.51 | 5541 ~ 5541 | 554 ~ 554 |
| cam1-giro | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.51 | 8891 ~ 8891 | 8899 ~ 8899 |
| cam2-video | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.52 | 5542 ~ 5542 | 554 ~ 554 |
| cam2-giro | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.52 | 8892 ~ 8892 | 8899 ~ 8899 |
| cam3-video | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.53 | 5543 ~ 5543 | 554 ~ 554 |
| cam3-giro | TCP | IP-DEL-VPS ~ IP-DEL-VPS | 192.168.1.53 | 8893 ~ 8893 | 8899 ~ 8899 |

En todas las reglas:
- **Conexión WAN**: Auto.
- Marcá **Encendido**.
- Tocá **Aplicar**.

**Dirección IP WAN Host** dice **desde qué IP de internet se puede entrar**. Con la IP del VPS en los dos lados,
**solo tu servidor** llega a las cámaras y para el resto de internet esos puertos están cerrados. Si lo dejás en
`0.0.0.0 ~ 0.0.0.0`, entra cualquiera: no conviene.

Para la cámara 4 en adelante seguí la numeración: 5544/8894, 5545/8895, etc.

**DDNS: no hace falta.** Dejalo en "Apagado". El servidor usa la IP de la casa que ve la placa.

---

## 6. Cargar las cámaras en el panel admin

1. En la app, con el usuario admin: **Casas** → elegí la casa → bajá hasta la tarjeta **Cámaras** →
   **Agregar cámara**.
2. Completá:
   - **Nombre**: Patio, Frente, Garage...
   - **Marca**: Testigo / ICSee (ya viene elegida).
   - **IP de la cámara en la casa**: la del paso 4 (ej. `192.168.1.51`).
   - **Usuario**: `admin`. **Contraseña**: la del paso 4.
   - **Puertos en la cámara**: video `554`, giro `8899` (vienen puestos).
   - **Puertos abiertos en el router**: los del paso 5 (cámara 1 → `5541` y `8891`).
3. Tocá **Probar conexión**. Tiene que dar:
   - ✅ **Video**: el puerto llega a la cámara.
   - ✅ **Imagen**: llega imagen (prueba también el usuario y la contraseña).
   - ✅ **Giro**: muestra el modelo y si la cámara gira. Si gira, el interruptor "La cámara gira" se prende solo.
4. **Agregar cámara**. La familia ya la ve en su pestaña **Cámaras**.
5. **Guardia** (opcional): en la misma tarjeta, prendé **La guardia puede ver las cámaras** solo si querés que la
   guardia del barrio las vea en esa casa.

En la app, en el visor de cada cámara:
- **Mantener apretada una flecha** gira la cámara; al soltar se frena. Si se corta internet mientras gira, el servidor
  la frena solo a los 2–3 segundos.
- **Lupa + / −**: zoom (si la cámara tiene).
- **Posiciones 1 a 4**: tocar = ir. Mantener apretado = guardar hacia dónde mira ahora (la guardia no puede guardar).
- **Pantalla completa**: botón arriba a la derecha (el video se ve acostado y sigue el control de giro).

---

## 7. Problemas comunes

| Qué pasa | Qué revisar |
|---|---|
| "Video: no se pudo conectar" | La regla del router (IP LAN y puertos), que la cámara tenga la IP fija, que la IP del VPS esté bien en "Dirección IP WAN Host", o que la casa tenga CGNAT (paso 3). |
| Video ✅ pero "Imagen: no llegó" | Usuario o contraseña de la cámara. |
| "La cámara rechazó el usuario o la contraseña" (giro) | La contraseña. Algunas cámaras también fallan si su hora está muy mal: corregila en ICSee. |
| En la app: "Este celular no puede reproducir el formato..." | La cámara está en H.265: pasala a H.264 (paso 4.3). |
| La prueba dice "Conectando a 192.168.x.x (IP local)" en el servidor | La placa de esa casa todavía no se conectó (no se conoce la IP pública) o está en la misma red que el servidor. Esperá a que la placa se conecte, o cargá la dirección a mano en la tarjeta Cámaras. |
| Se cambió la IP de la casa | No hay que hacer nada: el servidor toma la nueva cuando la placa se reconecta. |
| El video tarda o se corta | Probá calidad **Baja** en la cámara (menos datos). La subida de internet de la casa limita la calidad. |
| Aviso rojo "go2rtc no configurado" | Falta el paso 1 en la VPS (o `GO2RTC_URL` en `backend/.env` en tu PC). |
