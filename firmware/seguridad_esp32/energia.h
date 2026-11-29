#pragma once
#include <Arduino.h>

// Hibernación (modo ahorro): con la alarma desarmada el servidor manda {"cmd":"ahorro","activo":true}.
// Baja el procesador a 80 MHz y pone el WiFi en ahorro máximo. El WiFi, el MQTT, el sensor de la puerta
// y la batería siguen funcionando igual (la puerta se ve en vivo y la placa se entera al armar).
// Con el Bluetooth abierto no se aplica: necesita la radio y el procesador en modo normal.
//
// Ahorro adaptativo: con algunos routers el ahorro máximo del WiFi hace que la placa se desconecte
// (el router la "olvida" mientras duerme). Si se corta AHORRO_CORTES_MAX veces en AHORRO_CORTES_VENTANA_MS
// estando en ahorro máximo, pasa sola al ahorro normal del WiFi hasta que se reinicie.
namespace energia {
void pedirAhorro(bool activo);  // lo que pide el servidor
void bluetoothAbierto(bool abierto);
bool enAhorro();                // lo que está aplicado ahora
void avisarCorte();             // se cortó el WiFi o el servidor (lo llama el loop)
const char* ahorroWifi();       // "max" o "min": el ahorro del WiFi aplicado ahora
}  // namespace energia
