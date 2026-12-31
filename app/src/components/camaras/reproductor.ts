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

/**
 * Mostrar cada imagen apenas llega (H.264). La cámara no aclara en su descripción del video (SPS) que las imágenes vienen
 * en orden, y sin eso muchos celulares se guardan varias "por las dudas" antes de mostrarlas: a 10 por segundo es más de
 * medio segundo de atraso. Acá se agrega esa aclaración (bitstream_restriction con reordenamiento 0). Si la descripción
 * trae algo que no se reconoce, queda como vino.
 */
export const SIN_ESPERA_JS = `
window.sinEspera = (function () {
  /** SPS (sin los 4 bytes de adelante cambiados) con la aclaración agregada. null = no hace falta o no se entiende. */
  function aclararSps(sps) {
    var limpio = [], ceros = 0, i;
    for (i = 0; i < sps.length; i++) {
      if (ceros >= 2 && sps[i] === 3) { ceros = 0; continue; }
      ceros = sps[i] === 0 ? ceros + 1 : 0;
      limpio.push(sps[i]);
    }
    var b = "";
    for (i = 4; i < limpio.length; i++) b += ("0000000" + limpio[i].toString(2)).slice(-8);
    var p = 0;
    function u(n) { if (p + n > b.length) throw 0; var x = parseInt(b.substr(p, n), 2); p += n; return x; }
    function ue() { var z = 0; while (u(1) === 0) z++; return z ? Math.pow(2, z) - 1 + u(z) : 0; }
    function aUe(x) { var t = (x + 1).toString(2); return new Array(t.length).join("0") + t; }
    var perfil = limpio[1], refs, n;
    ue();
    if ([100, 110, 122, 244, 44].indexOf(perfil) >= 0) {
      if (ue() === 3) return null;
      ue(); ue(); u(1);
      if (u(1)) return null; // matrices propias
    } else if ([66, 77, 88].indexOf(perfil) < 0) return null;
    ue();
    var orden = ue();
    if (orden === 0) ue();
    else if (orden === 1) { u(1); ue(); ue(); n = ue(); while (n--) ue(); }
    refs = ue(); u(1); ue(); ue();
    if (!u(1)) u(1);
    u(1);
    if (u(1)) { ue(); ue(); ue(); ue(); }
    var cabeza;
    if (u(1)) {
      if (u(1) && u(8) === 255) u(32);
      if (u(1)) u(1);
      if (u(1)) { u(4); if (u(1)) u(24); }
      if (u(1)) { ue(); ue(); }
      if (u(1)) { u(32); u(32); u(1); }
      if (u(1) || u(1)) return null; // datos de HRD: no se tocan
      u(1);
      cabeza = b.slice(0, p);
      if (u(1)) return null; // ya lo aclara
    } else cabeza = b.slice(0, p - 1) + "1" + "00000000"; // sin datos extra: se agregan, todos apagados
    var t = cabeza + "1" + "1" + aUe(2) + aUe(1) + aUe(15) + aUe(15) + aUe(0) + aUe(refs) + "1";
    while (t.length % 8) t += "0";
    var out = [], z = 0;
    function poner(x) { if (z >= 2 && x <= 3) { out.push(3); z = 0; } out.push(x); z = x === 0 ? z + 1 : 0; }
    for (i = 0; i < 4; i++) poner(limpio[i]);
    for (i = 0; i < t.length; i += 8) poner(parseInt(t.substr(i, 8), 2));
    return new Uint8Array(out);
  }

  function buscar(u8, tipo, desde, hasta) {
    var d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), p = desde;
    while (p + 8 <= hasta) {
      var n = d.getUint32(p);
      if (n < 8 || p + n > hasta) return -1;
      if (String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]) === tipo) return p;
      p += n;
    }
    return -1;
  }

  /** Encabezado (ftyp + moov) de la imagen con el SPS aclarado. Si no se puede, el mismo. */
  function encabezado(u8) {
    try {
      var d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), padres = [], ini = 0, fin = u8.length;
      // Cada caja y cuánto ocupa lo que va antes de las de adentro
      var camino = [["moov", 8], ["trak", 8], ["mdia", 8], ["minf", 8], ["stbl", 8], ["stsd", 16], ["avc1", 86], ["avcC", 8]];
      for (var i = 0; i < camino.length; i++) {
        var c = buscar(u8, camino[i][0], ini, fin);
        if (c < 0) return u8;
        padres.push(c);
        ini = c + camino[i][1];
        fin = c + d.getUint32(c);
      }
      if ((u8[ini + 5] & 31) !== 1) return u8;
      var largo = d.getUint16(ini + 6), a = ini + 8, nuevo = aclararSps(u8.subarray(a, a + largo));
      if (!nuevo) return u8;
      var dif = nuevo.length - largo, out = new Uint8Array(u8.length + dif), o = new DataView(out.buffer);
      out.set(u8.subarray(0, a));
      out.set(nuevo, a);
      out.set(u8.subarray(a + largo), a + nuevo.length);
      padres.forEach(function (x) { o.setUint32(x, d.getUint32(x) + dif); });
      o.setUint16(ini + 6, nuevo.length);
      return out;
    } catch (e) { return u8; }
  }

  /** La cámara repite su SPS en cada imagen completa: se anula (pasa a "relleno") para que valga el del encabezado. */
  function pedazo(u8) {
    var m = buscar(u8, "mdat", 0, u8.length);
    if (m < 0) return;
    var d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), p = m + 8, fin = m + d.getUint32(m);
    while (p + 5 <= fin) {
      var tipo = u8[p + 4] & 31;
      if (tipo === 7) u8[p + 4] = 12;
      else if (tipo >= 1 && tipo <= 5) return;
      p += 4 + d.getUint32(p);
    }
  }
  return { encabezado: encabezado, pedazo: pedazo, aclararSps: aclararSps };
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
<script>${SIN_ESPERA_JS}</script>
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

  var ws = null, empezo = false, recibidos = 0, vistoTimer = null;
  var imagen = null, sonido = null, conSonido = false;
  // Del sonido se guarda el formato y el encabezado: el reproductor recién se arma si lo habilitan
  var codecSonido = null, inicioSonido = null, pistaSonido = 0;

  /**
   * Una pista (imagen o sonido) en su propio elemento. Van separadas a propósito: la cámara apaga el micrófono mientras
   * gira y, si van juntas, el navegador deja la imagen esperando al sonido y quedaba congelada y muchos segundos atrás.
   */
  function crearPista(el, mime, alFallar) {
    var ms = new MS(), sb = null, cola = [];
    if (window.ManagedMediaSource) { el.disableRemotePlayback = true; el.srcObject = ms; }
    else { el.src = URL.createObjectURL(ms); }
    ms.addEventListener("sourceopen", function () {
      try {
        sb = ms.addSourceBuffer(mime);
        sb.mode = "segments";
        sb.addEventListener("updateend", alTerminar);
      } catch (e) { alFallar("formato", mime); return; }
      if (cola.length) agregar(juntar(cola.splice(0)));
    }, { once: true });

    function agregar(datos) {
      try { sb.appendBuffer(datos); }
      catch (e) {
        if (e.name === "QuotaExceededError") { cola = []; recortar(4); }
        else alFallar("error", "Error al reproducir (" + e.name + ")");
      }
    }
    function recortar(dejar) {
      var b = el.buffered;
      if (!b.length || sb.updating) return;
      var ini = b.start(0), fin = b.end(b.length - 1);
      if (fin - ini > dejar) { try { sb.remove(ini, fin - dejar); } catch (e) {} }
    }
    function alTerminar() {
      if (sb.updating) return;
      if (cola.length) { agregar(juntar(cola.splice(0))); return; }
      var b = el.buffered;
      if (!b.length) return;
      var ultimo = b.length - 1, ini = b.start(ultimo), fin = b.end(ultimo);
      var retraso = fin - el.currentTime;
      // En vivo, lo más pegado posible: si quedó muy atrás (o antes de un hueco) salta al final; si quedó un poco
      // atrás, reproduce más rápido hasta alcanzarlo
      if (retraso > 0.8 || el.currentTime < ini) {
        el.currentTime = Math.max(ini, fin - 0.15);
        el.playbackRate = 1;
      } else if (retraso > 0.5) el.playbackRate = 2;
      else if (retraso > 0.25) el.playbackRate = 1.3;
      else el.playbackRate = 1;
      if (el.paused) el.play().catch(function () {});
      // No acumular video viejo en memoria
      if (fin - b.start(0) > 20) recortar(8);
    }
    return {
      poner: function (datos) {
        if (!sb || sb.updating || cola.length) cola.push(datos);
        else agregar(datos);
      },
    };
  }

  function cortarSonido() {
    if (!sonido) return;
    var a = sonido.el;
    sonido = null;
    try { a.pause(); a.removeAttribute("src"); a.srcObject = null; a.load(); } catch (e) {}
  }
  function armarSonido() {
    if (sonido || !conSonido || !inicioSonido) return;
    var a = document.createElement("audio");
    var fallo = function () { conSonido = false; cortarSonido(); avisar("sin_permiso_sonido"); };
    sonido = { el: a, pista: crearPista(a, 'audio/mp4; codecs="' + codecSonido + '"', fallo) };
    sonido.pista.poner(inicioSonido);
    a.play().catch(function (e) { if (e.name === "NotAllowedError") fallo(); });
  }
  window.ponerSonido = function (si) {
    conSonido = si;
    if (si) armarSonido();
    else cortarSonido();
  };

  // ---- Separar imagen y sonido. Formato: cajas [largo de 4 bytes][nombre de 4 letras][contenido], unas dentro de otras
  function cajas(u8, desde, hasta) {
    var d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [], p = desde;
    while (p + 8 <= hasta) {
      var n = d.getUint32(p);
      if (n < 8 || p + n > hasta) break;
      out.push({ tipo: String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]), ini: p, fin: p + n });
      p += n;
    }
    return out;
  }
  function hija(u8, c, tipo) { return cajas(u8, c.ini + 8, c.fin).filter(function (x) { return x.tipo === tipo; })[0]; }
  function numero(u8, p) { return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(p); }

  /** El encabezado con una sola pista. */
  function encabezadoDe(u8, id) {
    var partes = [];
    cajas(u8, 0, u8.length).forEach(function (c) {
      if (c.tipo !== "moov") { partes.push(u8.slice(c.ini, c.fin)); return; }
      var adentro = [];
      cajas(u8, c.ini + 8, c.fin).forEach(function (x) {
        if (x.tipo === "trak" && idDePista(u8, x) !== id) return;
        if (x.tipo !== "mvex") { adentro.push(u8.slice(x.ini, x.fin)); return; }
        adentro.push(caja("mvex", cajas(u8, x.ini + 8, x.fin).filter(function (t) {
          return t.tipo !== "trex" || numero(u8, t.ini + 12) === id;
        }).map(function (t) { return u8.slice(t.ini, t.fin); })));
      });
      partes.push(caja("moov", adentro));
    });
    return juntar(partes);
  }
  function idDePista(u8, trak) {
    var t = hija(u8, trak, "tkhd");
    return t ? numero(u8, t.ini + (u8[t.ini + 8] === 1 ? 28 : 20)) : 0;
  }
  function esDeSonido(u8, trak) {
    var m = hija(u8, trak, "mdia"), h = m && hija(u8, m, "hdlr");
    return !!h && String.fromCharCode(u8[h.ini + 16], u8[h.ini + 17], u8[h.ini + 18], u8[h.ini + 19]) === "soun";
  }
  function caja(tipo, partes) {
    var cuerpo = juntar(partes), out = new Uint8Array(cuerpo.length + 8);
    new DataView(out.buffer).setUint32(0, out.length);
    for (var i = 0; i < 4; i++) out[4 + i] = tipo.charCodeAt(i);
    out.set(cuerpo, 8);
    return out;
  }
  function juntar(lista) {
    var total = 0, i;
    for (i = 0; i < lista.length; i++) total += lista[i].length;
    var out = new Uint8Array(total), pos = 0;
    for (i = 0; i < lista.length; i++) { out.set(lista[i], pos); pos += lista[i].length; }
    return out;
  }

  var aclarado = false;
  function ponerImagen(u8, esEncabezado) {
    if (esEncabezado) {
      var e = window.sinEspera.encabezado(u8);
      aclarado = e !== u8;
      u8 = e;
    } else if (aclarado) window.sinEspera.pedazo(u8);
    imagen.poner(u8);
  }

  function repartir(u8) {
    var cs = cajas(u8, 0, u8.length);
    var moov = cs.filter(function (c) { return c.tipo === "moov"; })[0];
    if (!codecSonido) { ponerImagen(u8, !!moov); return; }
    if (moov) {
      var idImagen = 0;
      cajas(u8, moov.ini + 8, moov.fin).forEach(function (x) {
        if (x.tipo !== "trak") return;
        if (esDeSonido(u8, x)) pistaSonido = idDePista(u8, x);
        else idImagen = idDePista(u8, x);
      });
      ponerImagen(encabezadoDe(u8, idImagen), true);
      inicioSonido = encabezadoDe(u8, pistaSonido);
      armarSonido();
      return;
    }
    // Cada pedazo ("moof" + "mdat") es de una sola pista
    var moof = cs[0], traf = moof && moof.tipo === "moof" && hija(u8, moof, "traf"), tfhd = traf && hija(u8, traf, "tfhd");
    if (tfhd && numero(u8, tfhd.ini + 12) === pistaSonido) { if (sonido) sonido.pista.poner(u8); }
    else ponerImagen(u8, false);
  }

  // El servidor compara esto con lo que mandó: si el internet del celular no da abasto, saltea video en vez de atrasarse
  function confirmar(bytes) {
    recibidos += bytes;
    // Como mucho cada 200 ms, pero lo último siempre se confirma aunque no llegue nada más
    if (vistoTimer) return;
    vistoTimer = setTimeout(function () {
      vistoTimer = null;
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: "visto", value: recibidos }));
    }, 200);
  }

  function abrir() {
    ws = new WebSocket(URL_WS);
    ws.binaryType = "arraybuffer";
    ws.onopen = function () { ws.send(JSON.stringify({ type: "mse", value: soportados })); };
    ws.onmessage = function (ev) {
      if (typeof ev.data === "string") {
        var m = {};
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === "mse") {
          var codecs = (/codecs="([^"]*)"/.exec(m.value) || ["", ""])[1].split(",").map(function (c) { return c.trim(); });
          var deSonido = codecs.filter(function (c) { return /^(flac|mp4a|opus)/i.test(c); });
          var deImagen = codecs.filter(function (c) { return deSonido.indexOf(c) < 0; });
          codecSonido = deImagen.length && deSonido.length ? deSonido[0] : null;
          imagen = crearPista(v, codecSonido ? 'video/mp4; codecs="' + deImagen.join(",") + '"' : m.value, function (tipo, detalle) {
            avisar(tipo, detalle);
            ws.close();
          });
          avisar("sonido", codecSonido ? "si" : "no");
        } else if (m.type === "error") {
          avisar(/codec/i.test(String(m.value)) ? "formato" : "error", m.value);
        }
        return;
      }
      confirmar(ev.data.byteLength);
      if (imagen) repartir(new Uint8Array(ev.data));
    };
    ws.onclose = function () { avisar("cerrado"); };
  }
  abrir();

  v.addEventListener("playing", function () { if (!empezo) { empezo = true; avisar("reproduciendo"); } });
})();
</script>
</body></html>`;
}
