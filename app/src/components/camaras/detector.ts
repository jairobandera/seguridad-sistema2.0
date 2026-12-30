/**
 * Recuadra a las personas en el video en vivo, dentro del WebView del reproductor.
 *
 * El análisis lo hace el celular con MediaPipe (Google, licencia Apache 2.0): el video no sale a ningún servicio.
 * Corre en un hilo aparte (Worker) y mira de a una imagen: si el celular es lento se atrasa el recuadro, nunca el video.
 * En el mismo hilo del video lo traba (medido: de 10 a 1,5 cuadros por segundo).
 *
 * La app lo maneja con window.ponerDeteccion(true | false). Avisa con postMessage {tipo:"deteccion", mensaje}:
 * un número de 0 a 100 (descarga) | "lista" | "error".
 */

/** Lo que baja el celular la primera vez (comprimido); después queda guardado */
export const DESCARGA_DETECTOR_MB = 11;

const PAQUETE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0";

// Versión fija y con su huella (SHA-256): si el archivo no es exactamente este, no se usa
const ARCHIVOS = {
  libreria: { url: `${PAQUETE}/vision_bundle.mjs`, bytes: 168229, sha: "hBJD+ubodaq8FO4VeO24yj63GKqikUaF3tua0Zil5D4=" },
  cargador: { url: `${PAQUETE}/wasm/vision_wasm_module_internal.js`, bytes: 345266, sha: "NZojzNOfL0GEvFk41XiMhZ7/fwdgw23Cm1+sw1IiEMg=" },
  motor: { url: `${PAQUETE}/wasm/vision_wasm_module_internal.wasm`, bytes: 13793942, sha: "lVEWnPi6YzrvJs5wnsT8kIRUCxGXBkQPZs6PlnQYzxo=" },
  modelo: {
    url: "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/int8/1/efficientdet_lite2.tflite",
    bytes: 7515971,
    sha: "s/UFVMsOpVnpAyiEX32bpNE8i/83KRTSTga8i7cvqJY=",
  },
};

/** Hilo aparte: baja (o toma lo guardado), prepara el detector y analiza las imágenes que recibe. */
const OBRERO_JS = `
var ARCHIVOS = ${JSON.stringify(ARCHIVOS)};
var GUARDADO = "guardiel-detector-1";
var total = 0, bajado = 0, avisado = -1, detector = null;
for (var k in ARCHIVOS) total += ARCHIVOS[k].bytes;

async function sirve(datos, a) {
  if (datos.byteLength !== a.bytes) return false;
  if (!self.crypto || !crypto.subtle) return true;
  var h = new Uint8Array(await crypto.subtle.digest("SHA-256", datos)), s = "";
  for (var i = 0; i < h.length; i++) s += String.fromCharCode(h[i]);
  return btoa(s) === a.sha;
}

async function traer(a, caja) {
  if (caja) {
    try {
      var g = await caja.match(a.url);
      if (g) {
        var viejo = await g.arrayBuffer();
        if (await sirve(viejo, a)) { bajado += a.bytes; return viejo; }
        await caja.delete(a.url);
      }
    } catch (e) {}
  }
  var r = await fetch(a.url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error("descarga " + r.status);
  var out = new Uint8Array(a.bytes), pos = 0, lector = r.body.getReader();
  for (;;) {
    var p = await lector.read();
    if (p.done) break;
    if (pos + p.value.length > a.bytes) throw new Error("archivo distinto");
    out.set(p.value, pos);
    pos += p.value.length;
    bajado += p.value.length;
    var va = Math.floor(bajado / total * 100);
    if (va > avisado) { avisado = va; postMessage({ avance: va }); }
  }
  if (pos !== a.bytes || !(await sirve(out.buffer, a))) throw new Error("archivo distinto");
  if (caja) { try { await caja.put(a.url, new Response(out.buffer)); } catch (e) {} }
  return out.buffer;
}

async function preparar() {
  var caja = null;
  try {
    caja = await caches.open(GUARDADO);
    (await caches.keys()).forEach(function (n) { if (n.indexOf("guardiel-detector-") === 0 && n !== GUARDADO) caches.delete(n); });
  } catch (e) {}
  var d = await Promise.all([traer(ARCHIVOS.libreria, caja), traer(ARCHIVOS.cargador, caja), traer(ARCHIVOS.motor, caja), traer(ARCHIVOS.modelo, caja)]);
  var dir = function (datos, tipo) { return URL.createObjectURL(new Blob([datos], { type: tipo })); };
  var mp = await import(dir(d[0], "text/javascript"));
  detector = await mp.ObjectDetector.createFromOptions(
    { wasmLoaderPath: dir(d[1], "text/javascript"), wasmBinaryPath: dir(d[2], "application/wasm") },
    { baseOptions: { modelAssetBuffer: new Uint8Array(d[3]), delegate: "CPU" }, runningMode: "VIDEO", scoreThreshold: 0.3, maxResults: 10, categoryAllowlist: ["person"] }
  );
  postMessage({ lista: true });
}

onmessage = function (e) {
  if (!e.data.imagen) { preparar().catch(function (err) { postMessage({ error: String(err && err.message || err) }); }); return; }
  var im = e.data.imagen, W = im.width, H = im.height;
  try {
    var r = detector.detectForVideo(im, e.data.t);
    postMessage({ personas: r.detections.map(function (d) {
      var b = d.boundingBox;
      return { p: d.categories[0].score, x: b.originX / W, y: b.originY / H, w: b.width / W, h: b.height / H };
    }) });
  } catch (err) { postMessage({ error: String(err && err.message || err) }); }
  im.close();
};
`;

/** Va en la página del reproductor, después del zoom. Dibuja sobre #personas, que acompaña el zoom del video. */
export const DETECTOR_JS = `
(function () {
  var v = document.getElementById("v"), capa = document.getElementById("personas");
  // Para aparecer hace falta estar bastante seguro; para seguir mostrando a quien ya estaba, alcanza con menos
  var APARECER = 0.45, CADA_MS = 250, ANCHO = 640;
  var obrero = null, lista = false, turno = null, pedidoEn = 0, cajas = [];

  function avisar(m) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ tipo: "deteccion", mensaje: String(m) })); } catch (e) {}
  }
  function limitar(n) { return Math.max(0, Math.min(1, n)); }

  function apagar() {
    if (turno) clearTimeout(turno);
    turno = null;
    if (obrero) obrero.terminate();
    obrero = null;
    lista = false;
    dibujar([]);
  }

  function prender() {
    if (obrero) return;
    var url = null, mio;
    try {
      url = URL.createObjectURL(new Blob([${JSON.stringify(OBRERO_JS)}], { type: "text/javascript" }));
      mio = obrero = new Worker(url, { type: "module" });
    } catch (e) { apagar(); avisar("error"); return; }
    mio.onerror = function () { if (obrero === mio) { apagar(); avisar("error"); } };
    mio.onmessage = function (e) {
      if (obrero !== mio) return;
      var m = e.data;
      if (m.error) { apagar(); avisar("error"); }
      else if (m.avance !== undefined) avisar(m.avance);
      else if (m.lista) { lista = true; avisar("lista"); mirar(); }
      else if (m.personas) {
        dibujar(m.personas);
        // Un respiro después de cada imagen, más largo cuanto más le costó: no calienta a los celulares lentos
        var tardo = performance.now() - pedidoEn;
        turno = setTimeout(mirar, Math.max(CADA_MS - tardo, tardo * 0.5));
      }
    };
    mio.postMessage({});
  }

  function mirar() {
    var mio = obrero;
    if (!mio || !lista) return;
    if (v.readyState < 2 || !v.videoWidth || v.paused) { turno = setTimeout(mirar, 500); return; }
    pedidoEn = performance.now();
    var ancho = Math.min(ANCHO, v.videoWidth), alto = Math.round(ancho * v.videoHeight / v.videoWidth);
    createImageBitmap(v, { resizeWidth: ancho, resizeHeight: alto })
      .catch(function () { return createImageBitmap(v); })
      .then(function (im) {
        if (obrero === mio) mio.postMessage({ imagen: im, t: pedidoEn }, [im]);
        else im.close();
      })
      .catch(function () { if (obrero === mio) turno = setTimeout(mirar, 1000); });
  }

  function parecido(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / (a.w * a.h + b.w * b.h - w * h);
  }

  function dibujar(personas) {
    var libres = cajas, nuevas = [];
    personas.sort(function (a, b) { return b.p - a.p; }).forEach(function (q) {
      // Es la misma persona de recién si el recuadro cae casi en el mismo lugar: se mueve en vez de crear otro
      var mejor = null, cuanto = 0.2;
      libres.forEach(function (c) { var n = parecido(c.q, q); if (n > cuanto) { mejor = c; cuanto = n; } });
      if (!mejor && q.p < APARECER) return;
      if (mejor) libres = libres.filter(function (c) { return c !== mejor; });
      else {
        mejor = { el: document.createElement("div") };
        mejor.el.className = "persona";
        mejor.el.innerHTML = "<span>Persona</span>";
        capa.appendChild(mejor.el);
      }
      mejor.q = q;
      nuevas.push(mejor);
    });
    libres.forEach(function (c) { c.el.remove(); });
    cajas = nuevas;
    ubicar();
  }

  function ubicar() {
    // El video entra completo en la pantalla y puede dejar franjas a los costados o arriba y abajo
    var W = window.innerWidth, H = window.innerHeight, k = Math.min(W / (v.videoWidth || W), H / (v.videoHeight || H));
    var vw = (v.videoWidth || W) * k, vh = (v.videoHeight || H) * k, x0 = (W - vw) / 2, y0 = (H - vh) / 2;
    cajas.forEach(function (c) {
      var x = limitar(c.q.x), y = limitar(c.q.y), s = c.el.style;
      s.left = x0 + x * vw + "px";
      s.top = y0 + y * vh + "px";
      s.width = (limitar(c.q.x + c.q.w) - x) * vw + "px";
      s.height = (limitar(c.q.y + c.q.h) - y) * vh + "px";
    });
  }

  window.addEventListener("resize", ubicar);
  window.ponerDeteccion = function (si) { if (si) prender(); else apagar(); };
})();
`;

export const DETECTOR_CSS = `
#personas{position:absolute;inset:0;pointer-events:none;transform-origin:0 0;--e:1}
.persona{position:absolute;box-sizing:border-box;border:calc(2px / var(--e)) solid #3DDC84;border-radius:calc(4px / var(--e));transition:left .15s linear,top .15s linear,width .15s linear,height .15s linear}
.persona span{position:absolute;left:0;top:0;transform-origin:0 0;transform:scale(calc(1 / var(--e)));background:#3DDC84;color:#00210E;font:600 11px sans-serif;padding:1px 5px;border-radius:0 0 4px 0}`;
