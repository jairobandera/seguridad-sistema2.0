#include "bateria.h"
#include "config.h"
#include <Preferences.h>

namespace {
// Curva de descarga típica de una celda Li-ion (mV en reposo -> %)
const int TABLA_MV[] = {3300, 3500, 3650, 3750, 3850, 4000, 4200};
const int TABLA_PCT[] = {0, 5, 20, 40, 60, 80, 100};
const int TABLA_N = sizeof(TABLA_MV) / sizeof(TABLA_MV[0]);

// Ventana de muestras (mV en la batería): una cada BATERIA_INTERVALO_MS
int muestras_[BATERIA_VENTANA];
int cantidad_ = 0;
int siguiente_ = 0;
unsigned long ultimaMuestra_ = 0;

float mvSuave_ = 0;      // promedio móvil entre reportes (sin cargador)
int pctReportado_ = -1;  // el % que se informa
int bajasSeguidas_ = 0;  // sin cargador, el % baja recién si se confirma dos veces

// Carga (como un celular: el % se estima por tiempo, la tensión con el cargador no dice cuánto hay)
bool cargando_ = false;
float pctCarga_ = 0;
int mvMaxCarga_ = 0;                 // tensión más alta durante la carga (si cae mucho: lo desenchufaron)
unsigned long faseFinalDesde_ = 0;   // desde cuándo está en la fase final de la carga (0 = todavía no)
float pctInicioFinal_ = 0;           // % que mostraba al entrar a la fase final
unsigned long cargaSupuestaDesde_ = 0;  // la carga se supuso al arrancar (ver arrancoCargando)
int mvInicioSupuesta_ = 0;              // tensión al suponerla: si no sube, no hay cargador
int sinSubir_ = 0;                      // mediciones seguidas sin haber subido
bool llenaEnchufada_ = false;        // terminó de cargar y el cargador sigue enchufado: "100 % Cargada" fijo

// Último % guardado en la memoria (para cuando arranca con el cargador ya enchufado)
Preferences prefs_;
int pctGuardado_ = -1;
unsigned long ultimoGuardado_ = 0;

// Marca de tiempo != 0 (0 significa "sin marca"). Solo cambia el caso de millis() == 0.
unsigned long marcaDeTiempo(unsigned long t) { return t ? t : 1; }
unsigned long reajusteEn_ = 0;       // tras desenchufar: cuándo tomar el % real (0 = nada pendiente)
unsigned long ultimaMedicion_ = 0;
bateria::Lectura ultima_;

// Tensión de las últimas mediciones: al enchufar el cargador sube de golpe
const int RECIENTES = 3;
int recientes_[RECIENTES];
int nRecientes_ = 0;
int iReciente_ = 0;

// Carga real de la celda (0-100) según la curva
int cargaCelda(int mv) {
  if (mv <= TABLA_MV[0]) return 0;
  if (mv >= TABLA_MV[TABLA_N - 1]) return 100;
  for (int i = 1; i < TABLA_N; i++) {
    if (mv <= TABLA_MV[i]) {
      return TABLA_PCT[i - 1] + (mv - TABLA_MV[i - 1]) * (TABLA_PCT[i] - TABLA_PCT[i - 1]) / (TABLA_MV[i] - TABLA_MV[i - 1]);
    }
  }
  return 100;
}

// % que le sirve al usuario: 0 % = BATERIA_MV_VACIA (la placa se apaga) y 100 % = BATERIA_MV_LLENA (recién cargada)
int porcentaje(int mv) {
  int vacia = cargaCelda(BATERIA_MV_VACIA);
  int llena = cargaCelda(BATERIA_MV_LLENA);
  if (llena <= vacia) return cargaCelda(mv);
  int pct = (cargaCelda(mv) - vacia) * 100 / (llena - vacia);
  return pct < 0 ? 0 : pct > 100 ? 100 : pct;
}

// Una muestra: promedio de varias lecturas seguidas (~0.3 ms), ya llevada a la tensión de la batería
int leerMuestra() {
  uint32_t suma = 0;
  for (int i = 0; i < BATERIA_LECTURAS; i++) suma += analogReadMilliVolts(BATERIA_PIN);
  return static_cast<int>(suma / BATERIA_LECTURAS * BATERIA_DIVISOR * BATERIA_CALIBRACION);
}

void ordenar(int* v, int n) {
  for (int i = 1; i < n; i++) {
    int x = v[i], j = i - 1;
    while (j >= 0 && v[j] > x) {
      v[j + 1] = v[j];
      j--;
    }
    v[j + 1] = x;
  }
}

void olvidarBateria() {
  mvSuave_ = 0;
  pctReportado_ = -1;
  bajasSeguidas_ = 0;
  cargando_ = false;
  cargaSupuestaDesde_ = 0;
  llenaEnchufada_ = false;
  reajusteEn_ = 0;
  nRecientes_ = 0;
  ultimaMedicion_ = 0;
}

// ¿Está enchufado el cargador? Con la pata CHRG del TP4056 es exacto; si no, se deduce de la tensión.
bool detectarCarga(int mv) {
#ifdef BATERIA_PIN_CARGA
  bool cargandoPin = digitalRead(BATERIA_PIN_CARGA) == LOW;
#ifdef BATERIA_PIN_LLENA
  // Con las dos patas el cargador dice todo: cargando, llena y enchufada, o sin cargador
  (void)mv;
  llenaEnchufada_ = digitalRead(BATERIA_PIN_LLENA) == LOW;
  return cargandoPin || llenaEnchufada_;
#else
  // Solo CHRG: apagada puede ser "terminó de cargar" o "lo desenchufaron". Si se apagó con la pila arriba de
  // todo, terminó; y sigue enchufado mientras no baje de donde el TP4056 la volvería a cargar
  if (cargandoPin) return true;
  if (cargando_ && !llenaEnchufada_ && mv >= BATERIA_MV_CARGA_COMPLETA) llenaEnchufada_ = true;
  if (llenaEnchufada_ && mv >= BATERIA_MV_RECARGA) return true;
  llenaEnchufada_ = false;
  return false;
#endif
#else
  if (llenaEnchufada_) {
    // Llena y enchufada: el cargador descansa y recarga solo; la tensión baja y sube, pero sigue enchufado
    // mientras no caiga por debajo de donde el TP4056 la habría vuelto a cargar
    if (mv >= BATERIA_MV_RECARGA) return true;
    llenaEnchufada_ = false;
    return false;
  }
  if (!cargando_) {
    // Sin cargador la tensión solo baja (o se recupera unos pocos mV): un salto grande es el cargador
    int base = mv;
    for (int i = 0; i < nRecientes_; i++) base = recientes_[i] < base ? recientes_[i] : base;
    return pctReportado_ >= 0 && mv - base >= BATERIA_SALTO_CARGA_MV;
  }
  // Cargando la tensión sube o se mantiene: si cae mucho desde el máximo, lo desenchufaron.
  // Si la carga se supuso al arrancar, al principio se exige menos caída: una pila cargada afuera
  // (sin cargador) baja de tensión sola en los primeros minutos.
  int caida = BATERIA_CAIDA_DESENCHUFE_MV;
  if (cargaSupuestaDesde_) {
    if (millis() - cargaSupuestaDesde_ < BATERIA_CARGA_SUPUESTA_MS) caida = BATERIA_CAIDA_SUPUESTA_MV;
  }
  return mvMaxCarga_ - mv < caida;
#endif
}

// ¿Arrancó con el cargador enchufado? (al quedarse sin pila y enchufarlo, o al subirle el programa).
// Sin la pata CHRG no se puede saber directo, pero la pila no gana carga sola: si al arrancar la tensión
// da bastante más % que el último guardado antes de apagarse, la están cargando. Se sigue desde ese %.
bool arrancoCargando(int mv, unsigned long ahora) {
#ifdef BATERIA_PIN_CARGA
  (void)mv;
  (void)ahora;
  return false;  // con la pata CHRG la carga se detecta exacta
#else
  if (pctReportado_ >= 0 || cargando_ || pctGuardado_ < 0) return false;
  if (porcentaje(mv) < pctGuardado_ + BATERIA_SALTO_ARRANQUE_PCT) return false;
  pctReportado_ = pctGuardado_;
  cargaSupuestaDesde_ = marcaDeTiempo(ahora);
  mvInicioSupuesta_ = mv;
  sinSubir_ = 0;
  return true;
#endif
}

// La carga supuesta no era tal: pusieron una pila cargada (la guardada estaba gastada). Se confirma 3 veces.
bool pilaCambiada(int mv, unsigned long ahora) {
  if (!cargando_ || !cargaSupuestaDesde_ || llenaEnchufada_) return false;
  bool sube = mv - mvInicioSupuesta_ >= BATERIA_CAMBIADA_SUBE_MV;
  if (sube || mv >= BATERIA_CAMBIADA_TOPE_MV || ahora - cargaSupuestaDesde_ < BATERIA_CAMBIADA_TRAS_MS) {
    sinSubir_ = 0;
    return false;
  }
  return ++sinSubir_ >= 3;
}

// Guarda el % en la memoria (sobrevive a que se apague): cuando cambia, como mucho cada 10 min
void guardarPct(unsigned long ahora) {
  if (pctReportado_ < 0 || pctReportado_ == pctGuardado_) return;
  if (ultimoGuardado_ && ahora - ultimoGuardado_ < BATERIA_GUARDAR_CADA_MS) return;
  prefs_.putInt("pct", pctReportado_);
  pctGuardado_ = pctReportado_;
  ultimoGuardado_ = marcaDeTiempo(ahora);
}

void recordar(int mv) {
  recientes_[iReciente_] = mv;
  iReciente_ = (iReciente_ + 1) % RECIENTES;
  if (nRecientes_ < RECIENTES) nRecientes_++;
}
}  // namespace

namespace bateria {

void iniciar() {
  analogSetPinAttenuation(BATERIA_PIN, ADC_11db);  // rango completo (hasta ~3.1 V en el pin)
#ifdef BATERIA_PIN_CARGA
  pinMode(BATERIA_PIN_CARGA, INPUT_PULLUP);  // CHRG del TP4056 es de colector abierto
#endif
#ifdef BATERIA_PIN_LLENA
  pinMode(BATERIA_PIN_LLENA, INPUT_PULLUP);  // STDBY también es de colector abierto
#endif
  prefs_.begin("bateria", false);
  pctGuardado_ = prefs_.getInt("pct", -1);
}

static void tomarMuestra() {
  ultimaMuestra_ = millis();
  muestras_[siguiente_] = leerMuestra();
  siguiente_ = (siguiente_ + 1) % BATERIA_VENTANA;
  if (cantidad_ < BATERIA_VENTANA) cantidad_++;
}

void actualizar() {
  if (cantidad_ && millis() - ultimaMuestra_ < BATERIA_INTERVALO_MS) return;
  tomarMuestra();
}

Lectura medir() {
  Lectura r;
  // Recién arrancada: se completa la ventana mínima en el momento
  while (cantidad_ < 4) tomarMuestra();
  int v[BATERIA_VENTANA];
  for (int i = 0; i < cantidad_; i++) v[i] = muestras_[i];
  ordenar(v, cantidad_);

  // Cuando transmite el WiFi la tensión cae un instante: se usa la franja alta (percentil 50 a 90),
  // que es la tensión real de la batería, y se descartan los picos de ruido de arriba.
  int p10 = cantidad_ / 10, p50 = cantidad_ / 2, p90 = (cantidad_ * 9) / 10;  // índices válidos (< cantidad_)
  int hasta = p90 > p50 ? p90 : p50 + 1;
  long suma = 0;
  for (int i = p50; i < hasta; i++) suma += v[i];
  int mv = static_cast<int>(suma / (hasta - p50));

  // Pin al aire: las muestras saltan mucho. Fuera de rango: no hay una 18650 conectada.
  int dispersion = v[p90] - v[p10];
  bool hayBateria = dispersion <= BATERIA_RUIDO_MAX_MV && mv >= BATERIA_MIN_MV && mv <= BATERIA_MAX_MV;
  if (!hayBateria) {
    olvidarBateria();
    r.mv = mv;
    ultima_ = r;
    return r;
  }

  unsigned long ahora = millis();
  float minutos = ultimaMedicion_ ? (ahora - ultimaMedicion_) / 60000.0f : 0;
  ultimaMedicion_ = ahora;

  bool antes = cargando_;
  if (arrancoCargando(mv, ahora)) {
    cargando_ = true;  // pctReportado_ ya tiene el % guardado: la carga sigue desde ahí
  } else {
    cargando_ = detectarCarga(mv);
  }
  recordar(mv);
  if (pilaCambiada(mv, ahora)) {
    // La tensión ya está asentada: se toma el % real de una, sin esperar el reajuste de "recién desenchufado"
    cargando_ = antes = false;
    cargaSupuestaDesde_ = 0;
    mvSuave_ = mv;
    bajasSeguidas_ = 0;
    reajusteEn_ = 0;
    pctReportado_ = porcentaje(mv);
  }

  if (cargando_ && !antes) {
    // Recién enchufado: arranca desde el % que tenía (no desde la tensión, que subió de golpe)
    pctCarga_ = pctReportado_ >= 0 ? pctReportado_ : porcentaje(mv);
    mvMaxCarga_ = mv;
    faseFinalDesde_ = 0;
    reajusteEn_ = 0;
  } else if (!cargando_ && antes) {
    // Recién desenchufado: la tensión tarda unos minutos en asentarse; después se toma el % real
    mvSuave_ = mv;
    bajasSeguidas_ = 0;
    reajusteEn_ = marcaDeTiempo(ahora + BATERIA_REAJUSTE_MS);
    cargaSupuestaDesde_ = 0;
  }

  if (cargando_) {
    if (mv > mvMaxCarga_) mvMaxCarga_ = mv;
    if (mv >= BATERIA_MV_CARGA_COMPLETA && !faseFinalDesde_) {
      // Empieza la fase final: la pila tiene ~75-85 %. De acá a "Cargada" falta ~1 h 30
      // OJO: nunca "ahora | 1" (puede quedar 1 ms en el futuro: la resta da negativa, en unsigned es enorme
      // y marcaba "Cargada" al instante; así saltó de 8 % a 99 % en nov 2026)
      faseFinalDesde_ = marcaDeTiempo(ahora);
      pctInicioFinal_ = pctCarga_;
    }
    if (!faseFinalDesde_) {
      // Fase de corriente constante: sube de a poco y no pasa del % típico del inicio de la fase final
      pctCarga_ += minutos * BATERIA_CARGA_PCT_MIN;
      if (pctCarga_ > BATERIA_PCT_FASE_FINAL) pctCarga_ = BATERIA_PCT_FASE_FINAL;
    } else {
      // Fase final: sube parejo hasta 99 % en el tiempo que tarda en terminar (nunca baja)
      float avance = static_cast<float>(ahora - faseFinalDesde_) / BATERIA_LLENA_TRAS_MS;
      if (avance > 1) avance = 1;
      float objetivo = pctInicioFinal_ + (99 - pctInicioFinal_) * avance;
      if (objetivo > pctCarga_) pctCarga_ = objetivo;
    }
    bool llena = faseFinalDesde_ && ahora - faseFinalDesde_ >= BATERIA_LLENA_TRAS_MS;
#ifndef BATERIA_PIN_LLENA
    if (llena) llenaEnchufada_ = true;  // con la pata STDBY lo dice el cargador (detectarCarga)
#endif
    // Como en un celular: 100 % recién cuando terminó de cargar, y queda en 100 mientras siga enchufado
    if (llena || llenaEnchufada_) pctCarga_ = 100;
    else if (pctCarga_ > 99) pctCarga_ = 99;
    pctReportado_ = static_cast<int>(pctCarga_);
    r.mv = mv;
  } else {
    mvSuave_ = mvSuave_ == 0 ? mv : mvSuave_ * 0.7f + mv * 0.3f;
    int pct = porcentaje(static_cast<int>(mvSuave_));
    if (pctReportado_ < 0) {
      pctReportado_ = pct;
    } else if (reajusteEn_) {
      // Tras desenchufar, a los minutos se toma el % real: si es más, se sube de una; si es menos, baja de a
      // poco (como un celular, nunca salta para abajo)
      if ((long)(ahora - reajusteEn_) >= 0) {
        if (pct > pctReportado_) pctReportado_ = pct;
        reajusteEn_ = 0;
      }
    } else if (pct < pctReportado_) {
      // Sin cargador el % solo baja, de a 1 punto y recién si se confirma dos veces (no por un bajón de un
      // instante ni de golpe, por ejemplo de 100 a 92 al desenchufarla llena)
      if (++bajasSeguidas_ >= 2) {
        pctReportado_--;
        bajasSeguidas_ = 0;
      }
    } else {
      bajasSeguidas_ = 0;
    }
    r.mv = static_cast<int>(mvSuave_);
  }
  guardarPct(ahora);
  r.pct = pctReportado_;
  r.cargando = cargando_;
  ultima_ = r;
  return r;
}

Lectura ultima() { return ultima_; }

}  // namespace bateria
