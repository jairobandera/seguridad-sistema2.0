# Herramienta de instalación de cámaras

Para instalar las cámaras ICSee (Testigo T889) en la casa de un cliente sin buscar IP ni copiar datos a mano.

## Qué necesitás
- Una notebook con **Windows** (no hay que instalar nada).
- Conectarla al **WiFi del cliente**, el mismo de las cámaras.
- Las cámaras **enchufadas y en línea** en ICSee.
- Esta carpeta `herramientas` (podés copiarla a un pendrive).

## Cómo se usa
1. Doble clic en **`instalar-camaras.cmd`**. Si Windows muestra "Windows protegió su PC", tocá **Más información → Ejecutar de todas formas**.
2. El programa:
   1. Revisa la red y la **IP pública** de la casa, y avisa si hay **CGNAT** (si hay, no se pueden abrir puertos).
   2. **Encuentra las cámaras** y muestra la IP y la MAC de cada una.
   3. Pregunta si querés **cargarlas en el panel automáticamente** (opcional). Si decís que sí, te pide tu email y clave de admin y te deja buscar la casa.
   4. Para cada cámara te pide el **usuario y la contraseña de ICSee** (cámara → ruedita → *Acerca del dispositivo*). Los comprueba y **la hace girar un poco** para que veas cuál es. Después le ponés un nombre.
   5. Elige las **IP fijas** (`.51`, `.52`…) y los **puertos del router** (`34561`, `34562`…) sin repetir los que ya estén cargados.
   6. Te muestra lo que hay que cargar en el **router de Antel** (Restricción de DHCP y Reenvío de puertos) y en el **panel**, y abre un **reporte** guardado en el Escritorio (`camaras-<casa>-<fecha>.html`), que se puede imprimir.
   7. Cuando configuraste el router y reiniciaste las cámaras, apretás Enter y **verifica** que cada cámara esté en su IP fija. Si las cargó en el panel, también **prueba la conexión desde el servidor**.
3. Las contraseñas no se guardan en ningún archivo.

## Solo buscar
Doble clic en **`buscar-camaras.cmd`**: muestra la red y las cámaras encontradas sin pedir ni cambiar nada.

## Si algo falla
| Qué pasa | Qué hacer |
|---|---|
| "No encontré cámaras" | Que estén enchufadas, en el mismo WiFi y en línea en ICSee. Probá de nuevo en un minuto. |
| "Usuario o contraseña incorrectos" | Revisalos en ICSee → *Acerca del dispositivo* (el usuario no es "admin"). |
| "La cámara bloqueó el usuario" | Esperá unos minutos antes de volver a intentar. |
| "La casa tiene CGNAT" | En esa casa no se pueden abrir puertos: hay que pedirle a Antel una IP pública. |
