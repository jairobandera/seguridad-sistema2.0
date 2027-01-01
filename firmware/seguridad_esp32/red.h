#pragma once
#include <Arduino.h>

namespace red {

enum class ResultadoWifi { EN_CURSO, OK, CLAVE_INCORRECTA, RED_NO_ENCONTRADA, TIMEOUT };

void iniciar();
// Conexión normal con reconexión automática
void conectar(const String& ssid, const String& pass);
void actualizar();
bool conectado();
// Diagnóstico: cortes del WiFi (estando conectada) desde que se prendió y motivo del último
uint32_t cortes();
uint8_t motivoUltimoCorte();
// ms que lleva caído el WiFi (0 si está conectado o no hay red configurada)
unsigned long caidoHace();

// El WiFi figura conectado pero no pasan datos: corta y vuelve a conectar buscando la mejor antena
void reiniciar();
// Antena a la que está conectada: final de su dirección y canal ("A1B2C3/6"), o vacío
String antena();

// Dormir: apaga la radio del todo. encender() la prende y se conecta directo a la antena de la última vez
// (mucho más rápido que buscar); `buscar` = elegir de nuevo la mejor
void apagar();
void encender(bool buscar);

// Prueba una red nueva (para el asistente de la app) sin bloquear
void probar(const String& ssid, const String& pass);
ResultadoWifi resultadoPrueba();
const char* motivo(ResultadoWifi r);

// Escaneo asíncrono: -1 en curso, -2 sin escaneo/falló, >=0 cantidad de redes
void iniciarEscaneo();
int escaneoListo();
String redesJson(int cantidad);  // {"r":"redes","lista":[...]} y libera el escaneo

String ssidActual();
int rssi();
String ip();
bool horaValida();

struct RespuestaProvision {
  int http = 0;  // 0 = no se pudo conectar; -1 = no llegó la respuesta
  String error;
  String mqttUrl, mqttUser, mqttPass;
};
RespuestaProvision provisionar(const String& api, const String& deviceId, const String& codigo, const String& secretHex);

}  // namespace red
