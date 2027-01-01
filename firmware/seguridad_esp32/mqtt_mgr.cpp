#include "mqtt_mgr.h"
#include <ArduinoJson.h>
#include <mqtt_client.h>
#include <esp_crt_bundle.h>
#include "config.h"

namespace {
esp_mqtt_client_handle_t cliente = nullptr;
String url_, user_, pass_, base_, topicEstado_, topicCmd_, lwt_;
volatile bool conectado_ = false;
volatile bool recienConectado_ = false;
volatile int rechazos_ = 0;
volatile uint32_t cortes_ = 0;  // cortes de la conexión con el servidor desde que se prendió
QueueHandle_t colaComandos = nullptr;
QueueHandle_t colaPublicados = nullptr;

void alEvento(void*, esp_event_base_t, int32_t id, void* datos) {
  auto* e = static_cast<esp_mqtt_event_handle_t>(datos);
  switch (static_cast<esp_mqtt_event_id_t>(id)) {
    case MQTT_EVENT_CONNECTED:
      conectado_ = true;
      recienConectado_ = true;
      rechazos_ = 0;
      esp_mqtt_client_subscribe(cliente, topicCmd_.c_str(), 1);
      break;
    case MQTT_EVENT_DISCONNECTED:
      if (conectado_) cortes_++;  // solo si estaba conectada (los reintentos fallidos no cuentan)
      conectado_ = false;
      break;
    case MQTT_EVENT_PUBLISHED:
      xQueueSend(colaPublicados, &e->msg_id, 0);
      break;
    case MQTT_EVENT_DATA: {
      // Los comandos son chicos: se ignoran mensajes fragmentados
      if (e->current_data_offset != 0 || e->data_len != e->total_data_len) break;
      JsonDocument doc;
      if (deserializeJson(doc, e->data, e->data_len) != DeserializationError::Ok) break;
      mqttmgr::Comando c = {};
      strlcpy(c.id, doc["id"] | "", sizeof(c.id));
      strlcpy(c.cmd, doc["cmd"] | "", sizeof(c.cmd));
      c.dormir = doc["dormir"] | 0;
      c.activo = doc["activo"].is<bool>() ? (doc["activo"].as<bool>() ? 1 : 0) : -1;
      xQueueSend(colaComandos, &c, 0);
      break;
    }
    case MQTT_EVENT_ERROR:
      if (e->error_handle && e->error_handle->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
        auto rc = e->error_handle->connect_return_code;
        if (rc == MQTT_CONNECTION_REFUSE_BAD_USERNAME || rc == MQTT_CONNECTION_REFUSE_NOT_AUTHORIZED) rechazos_++;
      }
      break;
    default:
      break;
  }
}

int publicar(const String& topic, const JsonDocument& doc, int qos, bool retain) {
  if (!cliente) return -1;
  String json;
  serializeJson(doc, json);
  // enqueue no bloquea: el mensaje se manda desde la tarea MQTT (y se reintenta si es QoS 1)
  return esp_mqtt_client_enqueue(cliente, topic.c_str(), json.c_str(), json.length(), qos, retain, true);
}
}  // namespace

namespace mqttmgr {

void configurar(const String& url, const String& user, const String& pass, const String& deviceId) {
  detener();
  if (!colaComandos) colaComandos = xQueueCreate(8, sizeof(Comando));
  if (!colaPublicados) colaPublicados = xQueueCreate(16, sizeof(int));
  url_ = url;
  user_ = user;
  pass_ = pass;
  base_ = "dev/" + deviceId;
  topicEstado_ = base_ + "/state";
  topicCmd_ = base_ + "/cmd";
  lwt_ = "{\"online\":false}";

  esp_mqtt_client_config_t cfg = {};
  cfg.broker.address.uri = url_.c_str();
  if (url_.startsWith("mqtts://") || url_.startsWith("wss://")) {
    cfg.broker.verification.crt_bundle_attach = esp_crt_bundle_attach;
  }
  cfg.credentials.client_id = user_.c_str();
  cfg.credentials.username = user_.c_str();
  cfg.credentials.authentication.password = pass_.c_str();
  cfg.session.keepalive = MQTT_KEEPALIVE_SEG;
  cfg.session.disable_clean_session = true;  // el servidor guarda los comandos si la placa se desconecta
  cfg.session.last_will.topic = topicEstado_.c_str();
  cfg.session.last_will.msg = lwt_.c_str();
  cfg.session.last_will.msg_len = lwt_.length();
  cfg.session.last_will.qos = 1;
  cfg.session.last_will.retain = 1;
  cfg.network.reconnect_timeout_ms = 5000;
  cfg.network.timeout_ms = 10000;
  cfg.buffer.size = 1024;

  cliente = esp_mqtt_client_init(&cfg);
  if (!cliente) return;
  esp_mqtt_client_register_event(cliente, MQTT_EVENT_ANY, alEvento, nullptr);
  esp_mqtt_client_start(cliente);
}

void detener() {
  if (cliente) {
    esp_mqtt_client_stop(cliente);
    esp_mqtt_client_destroy(cliente);
    cliente = nullptr;
  }
  conectado_ = false;
  recienConectado_ = false;
  rechazos_ = 0;
}

void dormir() {
  if (!cliente) return;
  conectado_ = false;  // lo cortamos nosotros: no cuenta como corte
  recienConectado_ = false;
  esp_mqtt_client_stop(cliente);  // manda el DISCONNECT: el servidor no dispara la "última voluntad"
}

void despertar() {
  if (cliente) esp_mqtt_client_start(cliente);
}

void reconectar() {
  if (cliente && !conectado_) esp_mqtt_client_reconnect(cliente);
}

bool conectado() { return cliente && conectado_; }

bool recienConectado() {
  if (!recienConectado_) return false;
  recienConectado_ = false;
  return true;
}

int rechazos() { return rechazos_; }
uint32_t cortes() { return cortes_; }

int publicarEstado(bool puertaAbierta, const String& ssid, int rssi, const String& ip, const bateria::Lectura& bat,
                   const Diag* diag) {
  JsonDocument doc;
  doc["online"] = true;
  doc["puerta"] = puertaAbierta ? "abierta" : "cerrada";
  doc["fw"] = FW_VERSION;
  doc["ssid"] = ssid;
  if (rssi < 0) doc["rssi"] = rssi;
  doc["ip"] = ip;
  if (bat.pct >= 0) {
    doc["bat"] = bat.pct;
    doc["mv"] = bat.mv;
    doc["carga"] = bat.cargando;
  }
  if (diag) {
    // Qué pasó desde el último reporte (el servidor lo guarda en el evento de reconexión)
    JsonObject d = doc["diag"].to<JsonObject>();
    if (diag->cortesWifi) {
      d["cw"] = diag->cortesWifi;
      d["wifi"] = diag->motivoWifi;
    }
    if (diag->cortesMqtt) d["cm"] = diag->cortesMqtt;
    if (diag->reinicio) d["rr"] = diag->reinicio;
    d["up"] = diag->prendidaSeg;
    if (diag->wifiReiniciado) d["wr"] = diag->wifiReiniciado;
    if (diag->antena[0]) d["ant"] = diag->antena;
    d["ps"] = diag->ahorroWifi;
  }
  return publicar(topicEstado_, doc, 1, true);
}

int publicarEvento(const EventoPuerta& e) {
  JsonDocument doc;
  doc["seq"] = e.seq;
  doc["tipo"] = e.abierta ? "PUERTA_ABIERTA" : "PUERTA_CERRADA";
  doc["ts"] = e.ts;
  // Hace cuánto pasó, con el mismo reloj que la marcó: el servidor no depende de que la placa tenga bien la hora
  time_t ahora = time(nullptr);
  if (e.ts && ahora >= static_cast<time_t>(e.ts) && ahora - static_cast<time_t>(e.ts) < 86400) {
    doc["hace"] = static_cast<uint32_t>(ahora - static_cast<time_t>(e.ts));
  }
  return publicar(base_ + "/event", doc, 1, false);
}

int publicarDormir(uint16_t seg) {
  if (!cliente) return -1;
  char json[48];
  int n = snprintf(json, sizeof(json), "{\"online\":true,\"duerme\":%u}", seg);
  // Directo y sin guardar: si no llega, que no se mande más tarde, ya despierta
  return esp_mqtt_client_publish(cliente, topicEstado_.c_str(), json, n, 0, false);
}

int publicarTelemetria(int rssi, const bateria::Lectura& bat, bool pideModo) {
  JsonDocument doc;
  if (pideModo) doc["pide"] = true;
  if (rssi < 0) doc["rssi"] = rssi;
  doc["uptime"] = millis() / 1000;
  doc["heap"] = ESP.getFreeHeap();
  if (bat.pct >= 0) {
    doc["bat"] = bat.pct;
    doc["mv"] = bat.mv;
    doc["carga"] = bat.cargando;
  }
  return publicar(base_ + "/telemetry", doc, 0, false);
}

int publicarAck(const char* id, bool ok, const char* error) {
  JsonDocument doc;
  doc["id"] = id;
  doc["ok"] = ok;
  if (error) doc["error"] = error;
  else doc["error"] = nullptr;
  return publicar(base_ + "/ack", doc, 1, false);
}

int publicarLog(const char* texto, size_t largo) {
  if (!cliente) return -1;
  return esp_mqtt_client_enqueue(cliente, (base_ + "/log").c_str(), texto, largo, 0, false, true);
}

bool tomarComando(Comando& c) { return colaComandos && xQueueReceive(colaComandos, &c, 0) == pdTRUE; }
bool tomarPublicado(int& msgId) { return colaPublicados && xQueueReceive(colaPublicados, &msgId, 0) == pdTRUE; }

}  // namespace mqttmgr
