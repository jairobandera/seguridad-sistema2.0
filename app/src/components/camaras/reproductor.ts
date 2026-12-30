import { DETECTOR_CSS, DETECTOR_JS } from "./detector";

/**
 * Página que corre dentro del WebView y reproduce el video en vivo.
 *
 * Habla el protocolo de go2rtc (pasando por nuestro backend): manda {"type":"mse","value":"<códecs que
 * soporta el celular>"}, recibe {"type":"mse","value":"video/mp4; codecs=..."} y después pedazos de video
 * fMP4 que se van agregando a un MediaSource. Se mantiene siempre cerca del final (en vivo) y descarta lo viejo.
 *
 * Arranca en silencio; la app lo habilita o lo silencia con window.ponerSonido(true | false).
 *
 * Avisa a la app con postMessage: reproduciendo | cerrado | error | formato (el celular no soporta el códec) |
 * sonido (mensaje "si" o "no": si la cámara manda sonido) | sin_permiso_sonido (el celular no dejó habilitarlo).
 */
/**
 * Zoom digital con los dedos (como en ICSee), para cámaras sin zoom óptico:
 * pellizcar = acercar/alejar (hasta 5x) · un dedo = moverse por la imagen ampliada · doble toque = acercar 2,5x
 * en ese punto o volver a tamaño normal. Solo agranda la imagen en el celular: la cámara no se entera.
 */
export const ZOOM_JS = `
(function () {
  var v = document.getElementById("v");
  var cartel = document.getElementById("zoom");
  var capa = document.getElementById("personas"); // los recuadros acompañan el zoom (solo en el video en vivo)
  var MAX = 5;
  var escala = 1, tx = 0, ty = 0;
  var gesto = null, ultimoToque = 0, ocultar = null;
  v.style.transformOrigin = "0 0";

  function limitar() {
    var W = window.innerWidth, H = window.innerHeight;
    if (escala <= 1.01) { escala = 1; tx = 0; ty = 0; return; }
    tx = Math.min(0, Math.max(W - W * escala, tx));
    ty = Math.min(0, Math.max(H - H * escala, ty));
  }
  function aplicar() {
    limitar();
    v.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + escala + ")";
    if (capa) { capa.style.transform = v.style.transform; capa.style.setProperty("--e", escala); }
    if (escala > 1) {
      cartel.textContent = escala.toFixed(1).replace(".", ",") + "x";
      cartel.style.display = "block";
      if (ocultar) clearTimeout(ocultar);
      ocultar = setTimeout(function () { cartel.style.display = "none"; }, 1500);
    } else {
      cartel.style.display = "none";
    }
  }
  function distancia(t) { var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY; return Math.sqrt(dx * dx + dy * dy) || 1; }
  function centro(t) { return { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 }; }
  /** Acerca a la escala s dejando quieto el punto (px, py) de la pantalla */
  function zoomEn(s, px, py, s0, tx0, ty0) {
    var cx = (px - tx0) / s0, cy = (py - ty0) / s0;
    escala = Math.max(1, Math.min(MAX, s));
    tx = px - cx * escala;
    ty = py - cy * escala;
  }
  function empezarPaneo(t) { gesto = { tipo: "paneo", x0: t.clientX, y0: t.clientY, tx0: tx, ty0: ty }; }

  document.addEventListener("touchstart", function (e) {
    var t = e.touches;
    if (t.length === 2) {
      var c = centro(t);
      gesto = { tipo: "pellizco", d0: distancia(t), s0: escala, cx0: c.x, cy0: c.y, tx0: tx, ty0: ty };
    } else if (t.length === 1) {
      var ahora = Date.now();
      if (ahora - ultimoToque < 300) {
        // Doble toque: acerca en ese punto o vuelve a normal
        if (escala > 1) { escala = 1; } else { zoomEn(2.5, t[0].clientX, t[0].clientY, escala, tx, ty); }
        aplicar();
        ultimoToque = 0;
        gesto = null;
        return;
      }
      ultimoToque = ahora;
      if (escala > 1) empezarPaneo(t[0]);
    }
  }, { passive: false });

  document.addEventListener("touchmove", function (e) {
    if (!gesto) return;
    e.preventDefault();
    var t = e.touches;
    if (gesto.tipo === "pellizco" && t.length >= 2) {
      var c = centro(t);
      zoomEn(gesto.s0 * distancia(t) / gesto.d0, gesto.cx0, gesto.cy0, gesto.s0, gesto.tx0, gesto.ty0);
      // Mover los dos dedos juntos también desplaza la imagen
      tx += c.x - gesto.cx0;
      ty += c.y - gesto.cy0;
      aplicar();
    } else if (gesto.tipo === "paneo" && t.length === 1) {
      tx = gesto.tx0 + (t[0].clientX - gesto.x0);
      ty = gesto.ty0 + (t[0].clientY - gesto.y0);
      aplicar();
    }
  }, { passive: false });

  document.addEventListener("touchend", function (e) {
    var t = e.touches;
    if (t.length === 1 && escala > 1) empezarPaneo(t[0]);
    else if (t.length === 0) gesto = null;
  });

  window.addEventListener("resize", aplicar);
})();
`;

export function htmlReproductor(urlWs: string): string {
  return `<!DOCTYPE html>
<html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden;touch-action:none}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;will-change:transform}
#zoom{position:absolute;top:8px;right:8px;display:none;background:rgba(0,0,0,.55);color:#fff;font:600 13px sans-serif;padding:3px 9px;border-radius:12px}${DETECTOR_CSS}
</style>
</head><body>
<video id="v" autoplay muted playsinline></video>
<div id="personas"></div>
<div id="zoom"></div>
<script>${ZOOM_JS}</script>
<script>${DETECTOR_JS}</script>
<script>
(function () {
  var URL_WS = ${JSON.stringify(urlWs)};
  var v = document.getElementById("v");
  function avisar(tipo, mensaje) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ tipo: tipo, mensaje: mensaje || null })); } catch (e) {}
  }
  var MS = window.ManagedMediaSource || window.MediaSource;
  if (!MS) { avisar("formato", "sin MediaSource"); return; }

  window.ponerSonido = function (si) {
    v.muted = !si;
    if (!si || !v.paused) return;
    v.play().catch(silenciar);
  };
  function silenciar() {
    v.muted = true;
    v.play().catch(function () {});
    avisar("sin_permiso_sonido");
  }

  var CODECS = ["avc1.640029", "avc1.64002A", "avc1.640033", "avc1.4D401F", "avc1.42E01E", "hvc1.1.6.L153.B0", "mp4a.40.2", "mp4a.40.5", "flac", "opus"];
  var soportados = CODECS.filter(function (c) {
    try { return MS.isTypeSupported('video/mp4; codecs="' + c + '"'); } catch (e) { return false; }
  }).join(",");

  var ms = new MS();
  var sb = null, cola = [], ws = null, empezo = false;
  if (window.ManagedMediaSource) { v.disableRemotePlayback = true; v.srcObject = ms; }
  else { v.src = URL.createObjectURL(ms); }

  ms.addEventListener("sourceopen", abrir, { once: true });

  function abrir() {
    ws = new WebSocket(URL_WS);
    ws.binaryType = "arraybuffer";
    ws.onopen = function () { ws.send(JSON.stringify({ type: "mse", value: soportados })); };
    ws.onmessage = function (ev) {
      if (typeof ev.data === "string") {
        var m = {};
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === "mse") {
          try {
            sb = ms.addSourceBuffer(m.value);
            sb.mode = "segments";
            sb.addEventListener("updateend", alTerminar);
            avisar("sonido", /flac|mp4a|opus/i.test(m.value) ? "si" : "no");
          } catch (e) { avisar("formato", m.value); ws.close(); }
        } else if (m.type === "error") {
          avisar(/codec/i.test(String(m.value)) ? "formato" : "error", m.value);
        }
        return;
      }
      if (!sb) return;
      if (sb.updating || cola.length) cola.push(ev.data);
      else agregar(ev.data);
    };
    ws.onclose = function () { avisar("cerrado"); };
  }

  function juntar(lista) {
    var total = 0, i;
    for (i = 0; i < lista.length; i++) total += lista[i].byteLength;
    var out = new Uint8Array(total), pos = 0;
    for (i = 0; i < lista.length; i++) { out.set(new Uint8Array(lista[i]), pos); pos += lista[i].byteLength; }
    return out;
  }

  function agregar(datos) {
    try { sb.appendBuffer(datos); }
    catch (e) {
      if (e.name === "QuotaExceededError") { cola = []; recortar(4); }
      else { avisar("error", "Error al reproducir (" + e.name + ")"); if (ws) ws.close(); }
    }
  }

  function recortar(dejar) {
    var b = v.buffered;
    if (!b.length || sb.updating) return false;
    var ini = b.start(0), fin = b.end(b.length - 1);
    if (fin - ini > dejar) { try { sb.remove(ini, fin - dejar); return true; } catch (e) {} }
    return false;
  }

  function alTerminar() {
    if (sb.updating) return;
    if (cola.length) { agregar(juntar(cola.splice(0))); return; }
    var b = v.buffered;
    if (!b.length) return;
    var fin = b.end(b.length - 1);
    var retraso = fin - v.currentTime;
    // En vivo, lo más pegado posible: si quedó más de 1 s atrás salta al final; si quedó un poco atrás,
    // reproduce un 15 % más rápido hasta alcanzarlo (no se nota y no corta la imagen)
    if (retraso > 1 || v.currentTime < b.start(0)) {
      v.currentTime = Math.max(b.start(0), fin - 0.15);
      v.playbackRate = 1;
    } else if (retraso > 0.4) {
      v.playbackRate = 1.15;
    } else {
      v.playbackRate = 1;
    }
    if (v.paused) v.play().catch(function () {});
    // No acumular video viejo en memoria
    if (fin - b.start(0) > 20) recortar(8);
  }

  v.addEventListener("playing", function () { if (!empezo) { empezo = true; avisar("reproduciendo"); } });
})();
</script>
</body></html>`;
}
