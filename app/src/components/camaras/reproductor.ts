/**
 * Página que corre dentro del WebView y reproduce el video en vivo.
 *
 * Habla el protocolo de go2rtc (pasando por nuestro backend): manda {"type":"mse","value":"<códecs que
 * soporta el celular>"}, recibe {"type":"mse","value":"video/mp4; codecs=..."} y después pedazos de video
 * fMP4 que se van agregando a un MediaSource. Se mantiene siempre cerca del final (en vivo) y descarta lo viejo.
 *
 * Avisa a la app con postMessage: reproduciendo | cerrado | error | formato (el celular no soporta el códec).
 */
export function htmlReproductor(urlWs: string): string {
  return `<!DOCTYPE html>
<html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000}
</style>
</head><body>
<video id="v" autoplay muted playsinline></video>
<script>
(function () {
  var URL_WS = ${JSON.stringify(urlWs)};
  var v = document.getElementById("v");
  function avisar(tipo, mensaje) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify({ tipo: tipo, mensaje: mensaje || null })); } catch (e) {}
  }
  var MS = window.ManagedMediaSource || window.MediaSource;
  if (!MS) { avisar("formato", "sin MediaSource"); return; }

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
