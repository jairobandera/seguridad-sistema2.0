#pragma once
#include <Arduino.h>

namespace sensor {
void iniciar();
// Devuelve true si la puerta cambió de estado (ya filtrado el rebote)
bool actualizar();
bool cambiando();  // se está moviendo: todavía no se confirmó el cambio
bool puertaAbierta();
}  // namespace sensor
