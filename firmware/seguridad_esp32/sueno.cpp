#include "sueno.h"
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <esp_timer.h>
#include "config.h"

namespace sueno {

Causa dormir(uint32_t ms, bool puertaAbierta, void (*alPasar)()) {
  const gpio_num_t sensor = static_cast<gpio_num_t>(SENSOR_PIN);
  const gpio_num_t boton = static_cast<gpio_num_t>(BOTON_PIN);
  const int quieta = puertaAbierta ? HIGH : LOW;  // abierta = HIGH (ver sensor.cpp)

  // La despierta el nivel contrario al de ahora: que se abra si está cerrada y que se cierre si está abierta
  gpio_wakeup_enable(sensor, puertaAbierta ? GPIO_INTR_LOW_LEVEL : GPIO_INTR_HIGH_LEVEL);
  gpio_wakeup_enable(boton, GPIO_INTR_LOW_LEVEL);
  // Que los dos pines sigan con su resistencia interna mientras duerme (si no, quedan al aire)
  gpio_sleep_sel_dis(sensor);
  gpio_sleep_sel_dis(boton);
  esp_sleep_enable_gpio_wakeup();

  const int64_t fin = esp_timer_get_time() + static_cast<int64_t>(ms) * 1000;
  Causa causa = Causa::TIEMPO;
  for (;;) {
    if (digitalRead(BOTON_PIN) == LOW) {
      causa = Causa::BOTON;
      break;
    }
    if (digitalRead(SENSOR_PIN) != quieta) {
      causa = Causa::PUERTA;
      break;
    }
    int64_t falta = fin - esp_timer_get_time();
    if (falta <= 0) break;
    const int64_t tramo = static_cast<int64_t>(SUENO_TRAMO_MS) * 1000;
    esp_sleep_enable_timer_wakeup(static_cast<uint64_t>(falta < tramo ? falta : tramo));
    // Si no pudo dormir (ej. el pin cambió justo ahora) se vuelve a mirar todo, sin girar en vacío
    if (esp_light_sleep_start() != ESP_OK) delay(5);
    alPasar();
  }

  gpio_wakeup_disable(sensor);
  gpio_wakeup_disable(boton);
  esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
  return causa;
}

bool usbConectado() {
#if ARDUINO_USB_MODE && ARDUINO_USB_CDC_ON_BOOT
  return Serial.isPlugged();
#else
  return false;
#endif
}

}  // namespace sueno
