#pragma once
#include <Arduino.h>
#include "almacen.h"
#include "bateria.h"

// Cliente MQTT (esp-mqtt del ESP-IDF): corre en su propia tarea, reconecta solo,
// soporta mqtt://, mqtts://, ws:// y wss://, QoS 1 y mensaje de "última voluntad".
namespace mqttmgr {

struct Comando {
  char id[48];
  char cmd[24];
  int8_t activo;  // campo "activo" de "ahorro" y "monitor": 1, 0 o -1 si no vino
};

// Diagnóstico que se manda en el "state" al (re)conectarse (docs/protocolo.md, campo "diag")
struct Diag {
  uint32_t cortesWifi = 0;      // cortes del WiFi desde el último reporte
  uint8_t motivoWifi = 0;       // motivo del último corte (código WIFI_REASON_*)
  uint32_t cortesMqtt = 0;      // cortes de la conexión con el servidor desde el último reporte
  const char* reinicio = nullptr;  // motivo del último reinicio (solo recién prendida)
  uint32_t prendidaSeg = 0;
  const char* ahorroWifi = "min";  // "max" o "min"
};

void configurar(const String& url, const String& user, const String& pass, const String& deviceId);
void detener();
bool conectado();
// true una sola vez después de cada conexión (para publicar el estado)
bool recienConectado();
// Rechazos seguidos por usuario/clave inválidos (placa desvinculada en el servidor)
int rechazos();
// Cortes de la conexión con el servidor (estando conectada) desde que se prendió
uint32_t cortes();

int publicarEstado(bool puertaAbierta, const String& ssid, int rssi, const String& ip, const bateria::Lectura& bat,
                   const Diag* diag = nullptr);
int publicarEvento(const EventoPuerta& e);
int publicarTelemetria(int rssi, const bateria::Lectura& bat);
int publicarAck(const char* id, bool ok, const char* error);
// Texto del monitor serial (QoS 0, sin JSON)
int publicarLog(const char* texto, size_t largo);

bool tomarComando(Comando& c);
bool tomarPublicado(int& msgId);

}  // namespace mqttmgr
