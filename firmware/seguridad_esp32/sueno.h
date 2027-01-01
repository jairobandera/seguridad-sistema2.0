#pragma once
#include <Arduino.h>

// Sueño liviano con el WiFi apagado (alarma desarmada). El procesador se detiene y la memoria queda como está;
// se despierta al instante si la puerta cambia o aprietan BOOT, o solo cuando pasa el tiempo.
// El WiFi y el MQTT tienen que estar apagados antes (red::apagar, mqttmgr::dormir).
namespace sueno {
enum class Causa { TIEMPO, PUERTA, BOTON };

// Duerme hasta `ms`. `puertaAbierta`: el último estado confirmado de la puerta (si ya es otro, no duerme).
// `alPasar` se llama cada SUENO_TRAMO_MS (para medir la batería y avisarle al watchdog).
Causa dormir(uint32_t ms, bool puertaAbierta, void (*alPasar)());

// ¿Está enchufada a una computadora por USB? Dormida, el USB no anda y no se le podría subir el programa.
bool usbConectado();
}  // namespace sueno
