// =====================================================================
// Seguridad Residencial — firmware ESP32 v2
//
// - Sensor de puerta (reed switch) en GPIO14, con antirrebote.
// - Configuración por Bluetooth desde la app (solo en "modo configuración").
// - Vinculación segura a la casa con código de un solo uso.
// - MQTT con usuario propio, QoS 1 y última voluntad (offline inmediato).
// - Los eventos se guardan en flash y se reenvían si no había conexión.
// - Informa el % de la batería 18650 si está conectada al divisor (GPIO34).
// - Nunca se bloquea: el sensor se lee siempre, haya o no conexión.
//
// Protocolo: docs/protocolo.md     Guía: firmware/README.md
// =====================================================================
#include <WiFi.h>
#include <ArduinoJson.h>
#include <esp_task_wdt.h>
#include <esp_mac.h>
#include "config.h"
#include "consola.h"
#include "almacen.h"
#include "led.h"
#include "sensor.h"
#include "red.h"
#include "mqtt_mgr.h"
#include "ble_prov.h"
#include "token.h"
#include "bateria.h"
#include "energia.h"
#include "sueno.h"

static const unsigned long INDEFINIDO = 0xFFFFFFFFUL;

String deviceId;

// Modo configuración (Bluetooth abierto)
unsigned long configHasta = 0;  // 0 = cerrado, INDEFINIDO = hasta configurar
unsigned long configDesde = 0;
bool bleAbiertoPorCaida = false;

// Asistente de configuración en curso (comando "setup" de la app)
enum class Fase { NADA, WIFI, VINCULAR, MQTT };
struct Trabajo {
  Fase fase = Fase::NADA;
  String ssid, pass, codigo;
  String ssidAnterior, passAnterior;
  unsigned long desde = 0;
  int intentos = 0;  // canjes del código que no tuvieron respuesta
} trabajo;

bool escaneoPendiente = false;

// Envío de eventos de la cola (de a uno, esperando confirmación del servidor)
int enVuelo = -1;
unsigned long enVueloDesde = 0;

unsigned long ultimaTelemetria = 0;
unsigned long reinicioEn = 0;  // reinicio programado (después de mandar el ACK)
bool borrarAlReiniciar = false;

unsigned long botonDesde = 0;

// ---------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------
String leerDeviceId() {
  // Se lee del eFuse: no depende de que el WiFi ya esté iniciado (WiFi.macAddress() puede dar ceros)
  uint8_t mac[6] = {0};
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char buf[13];
  snprintf(buf, sizeof(buf), "%02X%02X%02X%02X%02X%02X", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return String(buf);
}

void responder(const JsonDocument& doc) {
  String s;
  serializeJson(doc, s);
  ble::enviar(s);
}

void progreso(const char* fase) {
  JsonDocument d;
  d["r"] = "progreso";
  d["fase"] = fase;
  responder(d);
  consola.printf("[setup] %s\n", fase);
}

void error(const char* fase, const char* motivo) {
  JsonDocument d;
  d["r"] = "error";
  d["fase"] = fase;
  d["motivo"] = motivo;
  responder(d);
  consola.printf("[setup] error %s: %s\n", fase, motivo);
}

void abrirModoConfig(unsigned long duracion) {
  configDesde = millis();
  configHasta = duracion == INDEFINIDO ? INDEFINIDO : millis() + duracion;
  energia::bluetoothAbierto(true);  // sale del ahorro antes de prender el Bluetooth
  ble::abrir(deviceId, almacen::vinculada());
}

void cerrarModoConfig() {
  configHasta = 0;
  bleAbiertoPorCaida = false;
  ble::cerrar();
  energia::bluetoothAbierto(false);
}

bool modoConfig() { return configHasta != 0; }

void iniciarMqtt() {
  if (!almacen::vinculada()) return;
  mqttmgr::configurar(almacen::mqttUrl(), almacen::mqttUser(), almacen::mqttPass(), deviceId);
}

void publicarEstado() {
  if (mqttmgr::conectado())
    mqttmgr::publicarEstado(sensor::puertaAbierta(), red::ssidActual(), red::rssi(), red::ip(), bateria::medir());
}

// Diagnóstico: cortes ya informados al servidor y si ya se informó el motivo del reinicio
uint32_t cortesWifiInformados = 0;
uint32_t cortesMqttInformados = 0;
bool reinicioInformado = false;
// Cortes ya vistos por el loop (para el ahorro adaptativo del WiFi)
uint32_t cortesWifiVistos = 0;
uint32_t cortesMqttVistos = 0;

// Dormir con la alarma desarmada (ver revisarSueno)
uint16_t permisoDormirSeg = 0;       // lo que dejó dormir el servidor en ESTA conexión (0 = quedarse despierta)
bool modoRecibido = false;           // en esta conexión el servidor ya dijo si armada o desarmada
bool ultimaVezPodiaDormir = false;   // lo último que dijo el servidor: sin conexión se sigue igual
bool enCiclo = false;                // viene de dormir y todavía no se decidió qué hacer
bool mqttApagado = false;            // despierta, esperando el WiFi para abrir la conexión con el servidor
unsigned long despertoEn = 0;
unsigned long despiertaHasta = 0;    // recién prendida o tocaron BOOT: no duerme hasta acá
unsigned long despedidaEn = 0;       // ya avisó que va a dormir
unsigned long ultimoContacto = 0;    // última vez conectada al servidor
unsigned long ultimoBlePorCaida = 0;
uint32_t despertares = 0;
int despertaresFallidos = 0;

// El WiFi anda pero no llega al servidor
unsigned long sinServidorDesde = 0;
unsigned long esperaSinServidor = SIN_SERVIDOR_REINICIA_WIFI_MS;
uint32_t wifiReiniciado = 0;
uint32_t wifiReiniciadoInformado = 0;

const char* codigoReinicio();

/** Al (re)conectarse: el estado + qué pasó desde el último reporte (cortes, reinicio). */
void publicarEstadoConDiag() {
  if (!mqttmgr::conectado()) return;
  mqttmgr::Diag d;
  uint32_t cw = red::cortes(), cm = mqttmgr::cortes();
  d.cortesWifi = cw - cortesWifiInformados;
  d.motivoWifi = red::motivoUltimoCorte();
  d.cortesMqtt = cm - cortesMqttInformados;
  d.reinicio = reinicioInformado ? nullptr : codigoReinicio();
  d.prendidaSeg = millis() / 1000;
  d.ahorroWifi = energia::ahorroWifi();
  d.wifiReiniciado = wifiReiniciado - wifiReiniciadoInformado;
  String antena = red::antena();
  d.antena = antena.c_str();
  if (mqttmgr::publicarEstado(sensor::puertaAbierta(), red::ssidActual(), red::rssi(), red::ip(), bateria::medir(), &d) >= 0) {
    cortesWifiInformados = cw;
    cortesMqttInformados = cm;
    wifiReiniciadoInformado = wifiReiniciado;
    reinicioInformado = true;
  }
  consola.printf("[diag] cortes WiFi %lu (motivo %u), cortes servidor %lu, WiFi reiniciado %lu, antena %s, ahorro WiFi %s\n",
                 static_cast<unsigned long>(d.cortesWifi), d.motivoWifi, static_cast<unsigned long>(d.cortesMqtt),
                 static_cast<unsigned long>(d.wifiReiniciado), d.antena, d.ahorroWifi);
}

/** Cada corte nuevo de WiFi o del servidor le avisa al ahorro adaptativo. */
void revisarCortes() {
  uint32_t cw = red::cortes(), cm = mqttmgr::cortes();
  if (cw != cortesWifiVistos || cm != cortesMqttVistos) {
    // Un corte de WiFi también corta el servidor: se cuenta una vez
    energia::avisarCorte();
    cortesWifiVistos = cw;
    cortesMqttVistos = cm;
  }
}

void programarReinicio(unsigned long ms, bool borrar) {
  reinicioEn = millis() + ms;
  borrarAlReiniciar = borrar;
}

// ---------------------------------------------------------------------
// Comandos por Bluetooth
// ---------------------------------------------------------------------
void comandoBle(const String& linea) {
  JsonDocument doc;
  if (deserializeJson(doc, linea) != DeserializationError::Ok) return error("comando", "json_invalido");
  String cmd = doc["cmd"] | "";

  if (cmd == "info") {
    JsonDocument r;
    r["r"] = "info";
    r["id"] = deviceId;
    r["fw"] = FW_VERSION;
    r["vinculada"] = almacen::vinculada();
    JsonObject w = r["wifi"].to<JsonObject>();
    w["ok"] = red::conectado();
    w["ssid"] = red::conectado() ? red::ssidActual() : almacen::ssid();
    if (red::conectado()) w["rssi"] = red::rssi();
    return responder(r);
  }

  if (cmd == "scan") {
    if (trabajo.fase != Fase::NADA) return error("comando", "ocupado");
    red::iniciarEscaneo();
    escaneoPendiente = true;
    return;
  }

  if (cmd == "setup") {
    if (trabajo.fase != Fase::NADA) return error("comando", "ocupado");
    String ssid = doc["ssid"] | "";
    String pass = doc["pass"] | "";
    String codigo = doc["codigo"] | "";
    String token = doc["token"] | "";
    String api = doc["api"] | "";
    if (!ssid.length() || ssid.length() > 32 || pass.length() > 64) return error("comando", "json_invalido");

    if (almacen::vinculada()) {
      // Placa vinculada: solo el dueño (con token del servidor) puede cambiar el WiFi
      if (!tokenConfigValido(token, deviceId, almacen::secreto(), red::horaValida())) return error("comando", "token_invalido");
      codigo = "";
    } else if (!codigo.length()) {
      return error("vinculacion", "codigo_invalido");
    }
    if (api.startsWith("http://") || api.startsWith("https://")) almacen::guardarApiUrl(api);

    trabajo.fase = Fase::WIFI;
    trabajo.ssid = ssid;
    trabajo.pass = pass;
    trabajo.codigo = codigo;
    trabajo.intentos = 0;
    trabajo.ssidAnterior = almacen::ssid();
    trabajo.passAnterior = almacen::pass();
    trabajo.desde = millis();
    progreso("wifi_conectando");
    red::probar(ssid, pass);
    return;
  }

  if (cmd == "factory_reset") {
    String token = doc["token"] | "";
    if (almacen::vinculada() && !tokenConfigValido(token, deviceId, almacen::secreto(), red::horaValida())) {
      return error("comando", "token_invalido");
    }
    JsonDocument r;
    r["r"] = "ok";
    responder(r);
    programarReinicio(800, true);
    return;
  }

  error("comando", "desconocido");
}

// ---------------------------------------------------------------------
// Asistente de configuración (no bloqueante, avanza en cada loop)
// ---------------------------------------------------------------------
void avanzarTrabajo() {
  switch (trabajo.fase) {
    case Fase::NADA:
      return;

    case Fase::WIFI: {
      red::ResultadoWifi r = red::resultadoPrueba();
      if (r == red::ResultadoWifi::EN_CURSO) return;
      if (r != red::ResultadoWifi::OK) {
        error("wifi", red::motivo(r));
        // Volver a la red anterior si había una
        red::conectar(trabajo.ssidAnterior, trabajo.passAnterior);
        trabajo.fase = Fase::NADA;
        return;
      }
      almacen::guardarWifi(trabajo.ssid, trabajo.pass);
      red::conectar(trabajo.ssid, trabajo.pass);  // deja activa la reconexión normal
      consola.printf("[wifi] conectada a %s, IP %s\n", trabajo.ssid.c_str(), red::ip().c_str());
      progreso("wifi_ok");
      if (trabajo.codigo.length()) {
        trabajo.fase = Fase::VINCULAR;
      } else {
        trabajo.fase = Fase::MQTT;
        trabajo.desde = millis();
      }
      return;
    }

    case Fase::VINCULAR: {
      // Entre reintentos se espera sin bloquear el loop
      if (millis() < trabajo.desde) return;
      if (trabajo.intentos == 0) progreso("vinculando");
      red::RespuestaProvision p = red::provisionar(almacen::apiUrl(), deviceId, trabajo.codigo, almacen::secretoHex());
      if (p.http <= 0 && ++trabajo.intentos < PROVISION_INTENTOS) {
        consola.printf("[setup] reintento de vinculacion %d\n", trabajo.intentos + 1);
        trabajo.desde = millis() + PROVISION_ESPERA_MS;
        return;
      }
      trabajo.codigo = "";
      trabajo.intentos = 0;
      if (p.http == 200 && p.mqttUrl.length() && p.mqttUser.length() && p.mqttPass.length()) {
        almacen::guardarMqtt(p.mqttUrl, p.mqttUser, p.mqttPass);
        almacen::reiniciarSeq();
        almacen::colaVaciar();
        enVuelo = -1;
        ble::actualizarInfo(true);
        progreso("vinculada");
        iniciarMqtt();
        trabajo.fase = Fase::MQTT;
        trabajo.desde = millis();
        return;
      }
      const char* motivo = p.http == 0                    ? "sin_internet"
                           : p.error == "codigo_invalido" ? "codigo_invalido"
                           : p.error == "ya_vinculada"    ? "ya_vinculada"
                                                          : "servidor";
      error("vinculacion", motivo);
      trabajo.fase = Fase::NADA;
      return;
    }

    case Fase::MQTT:
      if (mqttmgr::conectado()) {
        progreso("mqtt_ok");
        progreso("listo");
        trabajo.fase = Fase::NADA;
        // Deja el Bluetooth unos segundos para que la app lea el resultado
        configHasta = millis() + 20000UL;
        return;
      }
      if (millis() - trabajo.desde > MQTT_TIMEOUT_SETUP_MS) {
        error("mqtt", "timeout");
        trabajo.fase = Fase::NADA;
      }
      return;
  }
}

// ---------------------------------------------------------------------
// Monitor serial
// ---------------------------------------------------------------------
unsigned long ultimaLineaBateria = 0;

void imprimirBateria(const bateria::Lectura& bat) {
  if (bat.pct >= 0) consola.printf("[bateria] %d mV (%d %%)%s\n", bat.mv, bat.pct, bat.cargando ? " cargando" : "");
  else consola.printf("[bateria] sin pila: enchufado por USB (lectura %d mV)\n", bat.mv);
}

const char* motivoReinicio() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "se prendio (corriente)";
    case ESP_RST_SW: return "reinicio pedido";
    case ESP_RST_PANIC: return "error del programa";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "se colgo (watchdog)";
    case ESP_RST_BROWNOUT: return "le falto tension (pila baja o fuente debil)";
    case ESP_RST_DEEPSLEEP: return "salio de reposo";
    case ESP_RST_EXT: return "boton de reset";
    default: return "desconocido";
  }
}

// Motivo del último reinicio, corto y sin tildes (va en el diagnóstico al servidor)
const char* codigoReinicio() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "corriente";
    case ESP_RST_SW: return "pedido";
    case ESP_RST_PANIC: return "error";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "tension_baja";
    case ESP_RST_DEEPSLEEP: return "reposo";
    case ESP_RST_EXT: return "boton";
    default: return "desconocido";
  }
}

// Lo primero que ve el admin al abrir el monitor
void imprimirResumen() {
  unsigned long seg = millis() / 1000;
  consola.printf("\n===== Monitor de %s (v%s, %s) =====\n", deviceId.c_str(), FW_VERSION, PLACA_NOMBRE);
  consola.printf("Prendida hace %luh %02lum %02lus | ultimo reinicio: %s\n", seg / 3600, (seg / 60) % 60, seg % 60,
                 motivoReinicio());
  consola.printf("WiFi: %s (%d dBm) IP %s | memoria libre: %u bytes\n", red::ssidActual().c_str(), red::rssi(),
                 red::ip().c_str(), static_cast<unsigned>(ESP.getFreeHeap()));
  consola.printf("Puerta: %s | modo ahorro: %s (WiFi %s)\n", sensor::puertaAbierta() ? "ABIERTA" : "CERRADA",
                 energia::enAhorro() ? "si" : "no", energia::ahorroWifi());
  consola.printf("Antena: %s | WiFi reiniciado por no llegar al servidor: %lu | despertares: %lu\n", red::antena().c_str(),
                 static_cast<unsigned long>(wifiReiniciado), static_cast<unsigned long>(despertares));
  consola.printf("Cortes desde que se prendio: WiFi %lu (ultimo motivo %u), servidor %lu\n",
                 static_cast<unsigned long>(red::cortes()), red::motivoUltimoCorte(),
                 static_cast<unsigned long>(mqttmgr::cortes()));
  imprimirBateria(bateria::medir());
}

// ---------------------------------------------------------------------
// Comandos por MQTT
// ---------------------------------------------------------------------
void comandosMqtt() {
  mqttmgr::Comando c;
  while (mqttmgr::tomarComando(c)) {
    String cmd = c.cmd;
    consola.printf("[mqtt] comando %s\n", c.cmd);
    if (cmd == "ping") {
      mqttmgr::publicarAck(c.id, true, nullptr);
      publicarEstado();
    } else if (cmd == "open_ble") {
      mqttmgr::publicarAck(c.id, true, nullptr);
      abrirModoConfig(MODO_CONFIG_MS);
    } else if (cmd == "ahorro" && c.activo >= 0) {
      // Hibernación: alarma desarmada (o dispositivo afuera del armado) -> ahorro; armada -> normal
      energia::pedirAhorro(c.activo == 1);
      modoRecibido = true;
      permisoDormirSeg = c.activo == 1 ? c.dormir : 0;
      ultimaVezPodiaDormir = permisoDormirSeg > 0;
      despedidaEn = 0;
      if (!ultimaVezPodiaDormir) enCiclo = false;  // armada: se queda despierta aunque se corte la conexión
      mqttmgr::publicarAck(c.id, true, nullptr);
    } else if (cmd == "monitor" && c.activo >= 0) {
      // Monitor serial desde el panel del admin: mientras esté abierto se renueva cada minuto
      bool estaba = monitor::activo();
      monitor::activar(c.activo == 1);
      mqttmgr::publicarAck(c.id, true, nullptr);
      if (c.activo == 1 && !estaba) imprimirResumen();
    } else if (cmd == "reboot") {
      mqttmgr::publicarAck(c.id, true, nullptr);
      programarReinicio(1500, false);
    } else if (cmd == "factory_reset") {
      mqttmgr::publicarAck(c.id, true, nullptr);
      programarReinicio(1500, true);
    } else {
      mqttmgr::publicarAck(c.id, false, "desconocido");
    }
  }
}

// ---------------------------------------------------------------------
// Eventos de puerta
// ---------------------------------------------------------------------
void registrarCambioPuerta(bool abierta) {
  consola.printf("[puerta] %s\n", abierta ? "ABIERTA" : "CERRADA");
  if (almacen::vinculada()) {
    EventoPuerta e;
    e.seq = almacen::siguienteSeq();
    e.ts = red::horaValida() ? static_cast<uint32_t>(time(nullptr)) : 0;
    e.abierta = abierta ? 1 : 0;
    almacen::colaAgregar(e);
  }
  publicarEstado();
}

void enviarCola() {
  int id;
  while (mqttmgr::tomarPublicado(id)) {
    if (id == enVuelo) {
      almacen::colaQuitarPrimero();
      enVuelo = -1;
    }
  }
  if (!mqttmgr::conectado()) {
    enVuelo = -1;
    return;
  }
  // Sin confirmación en 15 s: se reenvía (el servidor descarta duplicados por seq)
  if (enVuelo >= 0 && millis() - enVueloDesde > 15000UL) enVuelo = -1;
  if (enVuelo < 0 && !almacen::colaVacia()) {
    enVuelo = mqttmgr::publicarEvento(almacen::colaPrimero());
    enVueloDesde = millis();
  }
}

// ---------------------------------------------------------------------
// Botón BOOT: 5 s = Bluetooth 10 min, 15 s = restablecer de fábrica
// ---------------------------------------------------------------------
void revisarBoton() {
  bool apretado = digitalRead(BOTON_PIN) == LOW;
  if (apretado && !botonDesde) botonDesde = millis();
  if (!apretado && botonDesde) {
    unsigned long dur = millis() - botonDesde;
    botonDesde = 0;
    despiertaHasta = millis() + DORMIR_TRAS_BOTON_MS;
    if (dur >= BOTON_RESET_MS) {
      consola.println("[boton] restablecer de fabrica");
      programarReinicio(100, true);
    } else if (dur >= BOTON_CONFIG_MS) {
      consola.println("[boton] modo configuracion");
      abrirModoConfig(MODO_CONFIG_MS);
    }
  }
}

void actualizarLed() {
  if (botonDesde && millis() - botonDesde >= BOTON_RESET_MS) led::patron(PatronLed::RESET);
  else if (botonDesde && millis() - botonDesde >= BOTON_CONFIG_MS) led::patron(PatronLed::CONFIG);
  else if (modoConfig()) led::patron(PatronLed::CONFIG);
  else if (enCiclo && millis() - despertoEn < DORMIR_SIN_CONEXION_PUERTA_MS) led::patron(PatronLed::APAGADO);  // se despierta cada minuto: conectándose no destella
  else if (!red::conectado()) led::patron(PatronLed::SIN_WIFI);
  else if (!mqttmgr::conectado()) led::patron(PatronLed::SIN_MQTT);
  // En ahorro no se gasta ni el destello de "todo OK"
  else led::patron(energia::enAhorro() ? PatronLed::APAGADO : PatronLed::OK);
  led::actualizar();
}

// ---------------------------------------------------------------------
// WiFi conectado pero sin llegar al servidor
// ---------------------------------------------------------------------
/**
 * El WiFi puede figurar conectado y no pasar datos (un repetidor que perdió al router, un router que "se olvidó" de la
 * placa). El ESP32 no se da cuenta: quedaba así hasta 9 minutos. Se reinicia el WiFi, que vuelve a elegir antena.
 */
void revisarServidor() {
  if (mqttmgr::conectado()) {
    sinServidorDesde = 0;
    esperaSinServidor = SIN_SERVIDOR_REINICIA_WIFI_MS;
    ultimoContacto = millis();
    return;
  }
  if (!almacen::vinculada() || !red::conectado() || mqttApagado || modoConfig() || trabajo.fase != Fase::NADA) {
    sinServidorDesde = 0;
    return;
  }
  if (!sinServidorDesde) {
    sinServidorDesde = millis() ? millis() : 1;
    return;
  }
  if (millis() - sinServidorDesde < esperaSinServidor) return;
  consola.printf("[wifi] conectado pero sin llegar al servidor hace %lu s: reinicio el WiFi\n", esperaSinServidor / 1000);
  wifiReiniciado++;
  sinServidorDesde = 0;
  // Si el que está caído es el servidor, no sirve de nada insistir tan seguido
  esperaSinServidor = min(esperaSinServidor * 2, SIN_SERVIDOR_MAX_MS);
  red::reiniciar();
}

// ---------------------------------------------------------------------
// Dormir con la alarma desarmada
// ---------------------------------------------------------------------
void mientrasDuerme() {
  esp_task_wdt_reset();
  bateria::actualizar();
}

void dormir(uint16_t seg) {
  consola.printf("[sueno] a dormir %u s\n", seg);
  Serial.flush();
  led::patron(PatronLed::APAGADO);
  led::actualizar();
  mqttmgr::dormir();
  red::apagar();
  sueno::Causa causa = sueno::dormir(seg * 1000UL, sensor::puertaAbierta(), mientrasDuerme);

  despertares++;
  despertoEn = millis();
  despedidaEn = 0;
  permisoDormirSeg = 0;
  modoRecibido = false;
  enCiclo = true;
  mqttApagado = true;
  enVuelo = -1;
  ultimaTelemetria = ultimaLineaBateria = despertoEn;
  energia::pedirAhorro(false);  // a toda velocidad: conectarse antes gasta menos que conectarse despacio
  red::encender(despertaresFallidos > 0 || despertares % DORMIR_BUSCAR_ANTENA_CADA == 0);
  const char* porque = causa == sueno::Causa::PUERTA ? "la puerta" : causa == sueno::Causa::BOTON ? "el boton" : "el reloj";
  consola.printf("[sueno] despierta por %s\n", porque);
}

/**
 * Con la alarma desarmada duerme casi todo el tiempo. Cada conexión le pregunta al servidor cómo tiene que estar y solo
 * duerme si le contestó que puede: armada (o armándose) queda siempre despierta, como antes.
 */
void revisarSueno() {
#if DORMIR_DESARMADA
  // Despierta de nuevo: la conexión con el servidor se abre recién con el WiFi listo (si no, pierde 5 s)
  if (mqttApagado && red::conectado()) {
    mqttApagado = false;
    mqttmgr::despertar();
  }
  // Cumplido se pone en 0: comparar con un millis() de hace 25 días da al revés
  if (despiertaHasta && (long)(millis() - despiertaHasta) >= 0) despiertaHasta = 0;
  bateria::Lectura bat = bateria::ultima();
  bool ocupada = modoConfig() || trabajo.fase != Fase::NADA || escaneoPendiente || monitor::activo() || reinicioEn ||
                 botonDesde || sensor::cambiando() || despiertaHasta ||
                 bat.cargando || bat.pct < 0 ||  // enchufada: no hace falta ahorrar
                 sueno::usbConectado();
  if (ocupada || !almacen::vinculada()) {
    despedidaEn = 0;
    return;
  }
  if (mqttmgr::conectado()) {
    despertaresFallidos = 0;
    if (!permisoDormirSeg || !almacen::colaVacia() || enVuelo >= 0) {
      despedidaEn = 0;
      return;
    }
    if (!despedidaEn) {
      mqttmgr::publicarDormir(permisoDormirSeg);
      despedidaEn = millis() ? millis() : 1;
    } else if (millis() - despedidaEn >= DORMIR_DESPEDIDA_MS) {
      dormir(permisoDormirSeg);
    }
    return;
  }
  // Se despertó y no logra conectarse: vuelve a dormir y prueba en la próxima. Si tiene una apertura para avisar insiste más
  if (!enCiclo || !ultimaVezPodiaDormir) return;
  unsigned long limite = almacen::colaVacia() ? DORMIR_SIN_CONEXION_MS : DORMIR_SIN_CONEXION_PUERTA_MS;
  if (millis() - despertoEn < limite) return;
  despertaresFallidos++;
  // ¿Cambiaron el router? Mucho tiempo sin WiFi: abre el Bluetooth, pero no seguido (gasta mucho)
  if (!red::conectado() && millis() - ultimoContacto > WIFI_CAIDO_ABRE_BLE_MS &&
      (!ultimoBlePorCaida || millis() - ultimoBlePorCaida > DORMIR_ABRE_BLE_CADA_MS)) {
    ultimoBlePorCaida = millis() ? millis() : 1;
    consola.println("[sueno] sin WiFi hace rato: Bluetooth abierto");
    abrirModoConfig(MODO_CONFIG_MS);
    bleAbiertoPorCaida = true;
    return;
  }
  dormir(despertaresFallidos >= DORMIR_FALLOS_LARGO ? DORMIR_LARGO_SEG : DORMIR_CADA_SEG);
#endif
}

// ---------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(200);
  monitor::iniciar();
  consola.printf("\n===== Seguridad Residencial v%s (%s) =====\n", FW_VERSION, PLACA_NOMBRE);

  esp_task_wdt_config_t wdt = {};
  wdt.timeout_ms = WATCHDOG_MS;
  wdt.trigger_panic = true;
  esp_task_wdt_reconfigure(&wdt);
  esp_task_wdt_add(nullptr);

  pinMode(BOTON_PIN, INPUT_PULLUP);
  led::iniciar();
  sensor::iniciar();
  bateria::iniciar();
  almacen::iniciar();
  red::iniciar();
  deviceId = leerDeviceId();
  consola.printf("deviceId: %s | vinculada: %s | eventos en cola: %u\n", deviceId.c_str(),
                almacen::vinculada() ? "si" : "no", static_cast<unsigned>(almacen::colaTamano()));

  configTzTime(ZONA_HORARIA, "pool.ntp.org", "time.google.com");

  red::conectar(almacen::ssid(), almacen::pass());
  iniciarMqtt();
  despiertaHasta = millis() + DORMIR_TRAS_PRENDER_MS;

  if (!almacen::ssid().length() || !almacen::vinculada()) {
    consola.println("Sin configurar: Bluetooth abierto esperando la app");
    abrirModoConfig(INDEFINIDO);
  }
}

void loop() {
  esp_task_wdt_reset();

  if (sensor::actualizar()) registrarCambioPuerta(sensor::puertaAbierta());
  revisarBoton();
  red::actualizar();
  bateria::actualizar();

  String linea;
  while (ble::tomarLinea(linea)) comandoBle(linea);

  if (escaneoPendiente) {
    int n = red::escaneoListo();
    if (n >= 0) {
      escaneoPendiente = false;
      ble::enviar(red::redesJson(n));
    } else if (n == -2) {
      escaneoPendiente = false;
      ble::enviar("{\"r\":\"redes\",\"lista\":[]}");
    }
  }

  avanzarTrabajo();

  // MQTT
  revisarCortes();
  if (mqttmgr::recienConectado()) {
    consola.println("[mqtt] conectado");
    permisoDormirSeg = 0;  // en cada conexión hay que volver a preguntar
    modoRecibido = false;
    publicarEstadoConDiag();
  }
  comandosMqtt();
  enviarCola();
  if (mqttmgr::conectado() && millis() - ultimaTelemetria > TELEMETRIA_MS) {
    ultimaTelemetria = millis();
    ultimaLineaBateria = millis();
    bateria::Lectura bat = bateria::medir();
    imprimirBateria(bat);
    mqttmgr::publicarTelemetria(red::rssi(), bat, !modoRecibido);
  } else if (monitor::activo() && millis() - ultimaLineaBateria > MONITOR_BATERIA_MS) {
    // Con el monitor abierto se ve la batería más seguido (para seguir cómo baja)
    ultimaLineaBateria = millis();
    imprimirBateria(bateria::medir());
  }
  monitor::enviarPendiente();
  revisarServidor();
  // El servidor rechaza nuestras credenciales: la placa fue desvinculada
  if (almacen::vinculada() && mqttmgr::rechazos() >= MQTT_RECHAZOS_DESVINCULAR) {
    consola.println("[mqtt] credenciales rechazadas: placa desvinculada");
    mqttmgr::detener();
    almacen::borrarVinculacion();
    almacen::colaVaciar();
    ble::actualizarInfo(false);
    abrirModoConfig(INDEFINIDO);
  }

  // WiFi caído mucho tiempo (¿cambiaron el router?): abre el Bluetooth para reconfigurar
  if (!modoConfig() && red::caidoHace() > WIFI_CAIDO_ABRE_BLE_MS) {
    consola.printf("WiFi caido hace %lu min: Bluetooth abierto\n", WIFI_CAIDO_ABRE_BLE_MS / 60000UL);
    abrirModoConfig(MODO_CONFIG_MS);
    bleAbiertoPorCaida = true;
  }
  if (bleAbiertoPorCaida && red::conectado() && !ble::clienteConectado() && trabajo.fase == Fase::NADA) {
    cerrarModoConfig();
  }

  // Cierre del modo configuración
  if (modoConfig() && configHasta != INDEFINIDO && (long)(millis() - configHasta) > 0 && !ble::clienteConectado() &&
      trabajo.fase == Fase::NADA) {
    cerrarModoConfig();
  }
  if (configHasta == INDEFINIDO && almacen::vinculada() && red::conectado() && trabajo.fase == Fase::NADA &&
      !ble::clienteConectado() && millis() - configDesde > 60000UL) {
    cerrarModoConfig();
  }

  if (reinicioEn && (long)(millis() - reinicioEn) > 0) {
    if (borrarAlReiniciar) almacen::borrarTodo();
    consola.println("Reiniciando...");
    Serial.flush();
    ESP.restart();
  }

  actualizarLed();
  revisarSueno();
  delay(5);
}
