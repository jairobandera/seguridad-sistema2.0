import { ZOOM_JS } from "./reproductor";

/**
 * Página que corre dentro del WebView y reproduce una grabación. Recibe del backend (grabaciones.ws.ts) el video en
 * pedazos y a qué hora de la cámara corresponde cada parte: el video sale seguido y los ratos sin grabar se saltean.
 *
 * Avisa a la app: reproduciendo | tiempo {r} | fin | corte {r} | fuera {r} | error {mensaje} | formato
 * (r = hora de la cámara en milisegundos). La app la maneja con window.guardiel.pausar(sí/no), saltar(segundos)
 * y velocidad(0.5 a 2).
 */
export function htmlGrabacion(urlWs: string, pausado: boolean, velocidad: number): string {
  return `<!DOCTYPE html>
<html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
html,body{margin:0;padding:0;height:100%;background:#000;overflow:hidden;touch-action:none}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;will-change:transform}
#zoom{position:absolute;top:8px;right:8px;display:none;background:rgba(0,0,0,.55);color:#fff;font:600 13px sans-serif;padding:3px 9px;border-radius:12px}
</style>
</head><body>
<video id="v" muted playsinline></video>
<div id="zoom"></div>
<script>${ZOOM_JS}</script>
<script>
(function () {
  var ADELANTO_MAX = 25, ADELANTO_MIN = 10, GUARDAR_ATRAS = 40;
  var v = document.getElementById("v");
  var pausado = ${pausado ? "true" : "false"}, velocidad = ${Number(velocidad)};
  var horas = [], cola = [], sb = null, ws = null;
  var empezo = false, frenado = false, termino = false, cortado = false, cerrado = false, ultimo = -1;

  function aplicarVelocidad() { v.defaultPlaybackRate = velocidad; v.playbackRate = velocidad; }
  aplicarVelocidad();

  function avisar(m) { try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch (e) {} }
  function salir(m) { if (cerrado) return; cerrado = true; avisar(m); if (ws) ws.close(); }
  function aMs(t) { return Date.parse(t.replace(" ", "T") + "Z"); }
  /** Hora de la cámara en el segundo m del video */
  function horaEn(m) {
    var h = null;
    for (var i = horas.length - 1; i >= 0; i--) { if (horas[i].m <= m + 0.01) { h = horas[i]; break; } }
    h = h || horas[0];
    return h ? h.r + Math.max(0, m - h.m) * 1000 : null;
  }
  function mandar(tipo) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ tipo: tipo })); }

  var MS = window.ManagedMediaSource || window.MediaSource;
  if (!MS) { avisar({ tipo: "formato" }); return; }
  var ms = new MS();
  if (window.ManagedMediaSource) { v.disableRemotePlayback = true; v.srcObject = ms; }
  else { v.src = URL.createObjectURL(ms); }

  ms.addEventListener("sourceopen", function () {
    ws = new WebSocket(${JSON.stringify(urlWs)});
    ws.binaryType = "arraybuffer";
    ws.onmessage = function (ev) {
      if (typeof ev.data !== "string") { cola.push(ev.data); seguir(); return; }
      var m = {};
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.tipo === "formato") {
        // Si cambia a mitad de camino es la misma familia de video: el encabezado nuevo ya viene en los datos
        if (sb) return;
        try { sb = ms.addSourceBuffer(m.mime); sb.addEventListener("updateend", seguir); }
        catch (e) { salir({ tipo: "formato" }); }
      } else if (m.tipo === "hora") horas.push({ m: m.m, r: aMs(m.r) });
      else if (m.tipo === "fin") { termino = true; seguir(); if (!sb) salir({ tipo: "fin" }); }
      else if (m.tipo === "error") {
        // Con video ya recibido se trata como un corte: se termina de ver y la app reintenta desde ahí
        if (sb) cortado = true;
        else salir({ tipo: "error", mensaje: m.mensaje });
      }
    };
    ws.onclose = function () { if (!termino) { cortado = true; revisar(); } };
  }, { once: true });

  function recortar() {
    var b = v.buffered;
    if (!b.length || sb.updating) return;
    var limite = v.currentTime - GUARDAR_ATRAS;
    if (limite - b.start(0) > 10) { try { sb.remove(0, limite); } catch (e) {} }
  }

  function seguir() {
    if (!sb || sb.updating || cerrado) return;
    if (cola.length) {
      try { sb.appendBuffer(cola[0]); cola.shift(); }
      catch (e) {
        // Memoria llena: se libera lo ya visto y se reintenta en la próxima vuelta
        if (e.name === "QuotaExceededError") { GUARDAR_ATRAS = 5; recortar(); }
        else salir({ tipo: "error", mensaje: "No se pudo reproducir la grabación (" + e.name + ")" });
      }
      return;
    }
    // Sin esto el reproductor se queda esperando más datos y no llega a mostrar los últimos segundos
    if ((termino || cortado) && ms.readyState === "open") { try { ms.endOfStream(); } catch (e) {} }
    else recortar();
  }

  function adelanto() {
    var b = v.buffered;
    return b.length ? b.end(b.length - 1) - v.currentTime : 0;
  }

  function revisar() {
    if (cerrado) return;
    seguir();
    var a = adelanto();
    // Más rápido se gasta antes lo descargado: se guarda más por adelantado
    var factor = Math.max(1, velocidad);
    if (!frenado && a > ADELANTO_MAX * factor) { frenado = true; mandar("pausa"); }
    else if (frenado && a < ADELANTO_MIN * factor) { frenado = false; mandar("seguir"); }
    if (!pausado && v.paused && !v.ended && a > 0) v.play().catch(function () {});
    if (horas.length && Math.abs(v.currentTime - ultimo) > 0.4) {
      ultimo = v.currentTime;
      avisar({ tipo: "tiempo", r: horaEn(v.currentTime) });
    }
    // Se cortó sin haber recibido video: no hay nada que terminar de ver
    if (cortado && !pausado && !cola.length && !v.buffered.length) salir({ tipo: "corte", r: null });
  }
  setInterval(revisar, 250);

  v.addEventListener("playing", function () { if (!empezo) { empezo = true; avisar({ tipo: "reproduciendo" }); } });
  // Con el video en pausa también se muestra el primer cuadro
  v.addEventListener("loadeddata", function () { if (!empezo) { empezo = true; avisar({ tipo: "reproduciendo" }); } });
  // Si se cortó la conexión, se termina de ver lo que ya llegó y la app pide seguir desde ahí
  v.addEventListener("ended", function () { salir(termino ? { tipo: "fin" } : { tipo: "corte", r: horaEn(v.currentTime) }); });

  window.guardiel = {
    pausar: function (si) { pausado = si; if (si) v.pause(); else revisar(); },
    velocidad: function (x) { velocidad = x; aplicarVelocidad(); revisar(); },
    saltar: function (seg) {
      var destino = v.currentTime + seg, b = v.buffered;
      for (var i = 0; i < b.length; i++) {
        if (destino >= b.start(i) && destino < b.end(i) - 0.2) { v.currentTime = destino; revisar(); return; }
      }
      var r = horaEn(v.currentTime);
      if (r !== null) avisar({ tipo: "fuera", r: r + seg * 1000 });
    }
  };
})();
</script>
</body></html>`;
}
