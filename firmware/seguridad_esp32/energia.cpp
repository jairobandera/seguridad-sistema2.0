#include "energia.h"
#include "consola.h"
#include <WiFi.h>
#include "config.h"

namespace {
bool pedido_ = false;
bool ble_ = false;
bool aplicado_ = false;
bool maxBloqueado_ = false;  // el ahorro máximo del WiFi cortaba la conexión: no se usa más hasta reiniciar
wifi_ps_type_t psAplicado_ = WIFI_PS_MIN_MODEM;

// Cortes recientes estando en ahorro máximo
unsigned long cortes_[AHORRO_CORTES_MAX] = {0};
int iCorte_ = 0;

void aplicar() {
  bool ahorro = pedido_ && !ble_;
  wifi_ps_type_t ps = ahorro && !maxBloqueado_ ? WIFI_PS_MAX_MODEM : WIFI_PS_MIN_MODEM;
  if (ahorro == aplicado_ && ps == psAplicado_) return;
  if (ahorro != aplicado_) {
    // 80 MHz es el mínimo con el que funciona el WiFi
    setCpuFrequencyMhz(ahorro ? CPU_MHZ_AHORRO : CPU_MHZ_NORMAL);
  }
  aplicado_ = ahorro;
  psAplicado_ = ps;
  // Ahorro máximo: la radio duerme entre beacons del router (más demora para recibir, nada para enviar)
  WiFi.setSleep(ps);
  consola.printf("[energia] %s (CPU %lu MHz, WiFi %s)\n", ahorro ? "ahorro activado" : "modo normal",
                 static_cast<unsigned long>(getCpuFrequencyMhz()), energia::ahorroWifi());
}
}  // namespace

namespace energia {
void pedirAhorro(bool activo) {
  pedido_ = activo;
  aplicar();
}

void bluetoothAbierto(bool abierto) {
  ble_ = abierto;
  aplicar();
}

bool enAhorro() { return aplicado_; }

void avisarCorte() {
  if (psAplicado_ != WIFI_PS_MAX_MODEM || maxBloqueado_) return;
  unsigned long ahora = millis();
  // Un corte del WiFi corta también el servidor, que se entera unos segundos después: es el mismo corte
  static unsigned long ultimo = 0;
  if (ultimo && ahora - ultimo < 90000UL) return;
  ultimo = ahora ? ahora : 1;
  cortes_[iCorte_] = ahora ? ahora : 1;  // 0 = vacío (nunca "| 1": puede quedar en el futuro)
  iCorte_ = (iCorte_ + 1) % AHORRO_CORTES_MAX;
  // El más viejo de los últimos AHORRO_CORTES_MAX cortes, ¿está dentro de la ventana?
  unsigned long masViejo = cortes_[iCorte_];
  if (masViejo && ahora - masViejo <= AHORRO_CORTES_VENTANA_MS) {
    maxBloqueado_ = true;
    consola.printf("[energia] %d cortes en ahorro maximo: paso al ahorro normal del WiFi\n", AHORRO_CORTES_MAX);
    aplicar();
  }
}

const char* ahorroWifi() { return psAplicado_ == WIFI_PS_MAX_MODEM ? "max" : "min"; }
}  // namespace energia
