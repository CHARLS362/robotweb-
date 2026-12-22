/*
 * RobotArm_Pro.ino  —  Firmware v2 para el brazo 24G6 / E-Robot (6 servos 25 kg)
 * Placa: Arduino Nano (ATmega328P o ATmega168) + placa de expansión + HC-05/HC-06 + LM2596S 5 V
 *
 * NANO CON ATmega168 (el del kit, comprobado con avrdude: firma 1E 94 06):
 *   En Arduino IDE elige Placa "Arduino Nano" y Procesador "ATmega168". Su bootloader
 *   va a 19200 baudios: con "ATmega328P" o "Old Bootloader" la carga falla con "not in sync".
 *   El 168 tiene la mitad de memoria (14 KB / 1 KB RAM): por eso este firmware no usa
 *   atof() ni print(float), y guarda 10 posiciones de la app en lugar de 20.
 *
 * GEOMETRÍA DEL KIT (paso 6 del manual: "使6个舵机输出轴角度归零"):
 *   El brazo se ensambla con TODOS los servos en 0°. En esa pose queda plegado en "C"
 *   sobre la base: brazo grande (B) horizontal hacia atrás, antebrazo (C→D) hacia arriba
 *   y muñeca (D→pinza) apuntando hacia delante. Al aumentar el ángulo cada articulación
 *   se DESPLIEGA. Con B=C=D=90° el brazo queda recto y vertical ("vela").
 *
 * QUÉ CAMBIA RESPECTO A LA VERSIÓN ANTERIOR:
 *  - Movimiento coordinado: los 6 ejes arrancan y llegan a la vez, con perfil de velocidad
 *    trapezoidal (aceleración y frenado suaves) y sin saltos al cambiar el objetivo a mitad
 *    de un movimiento. Menos picos de corriente sobre el LM2596S.
 *  - Arranque seguro: recuerda en EEPROM la última postura en reposo y arranca en ella
 *    (o en la pose de montaje la primera vez) en lugar de saltar a 90° a toda velocidad.
 *  - Comando PARK: pliega el brazo en la pose de montaje para guardarlo/apagarlo.
 *  - Aviso "DONE" al terminar cada movimiento: la web espera la llegada real en vez de
 *    adivinar tiempos.
 *  - Límites por eje configurables y guardados en EEPROM (LIM). Calibración (CAL)
 *    compatible con la versión anterior.
 *  - Responde solo por el canal que preguntó (USB o Bluetooth). Transmitir por
 *    v2.3: el Bluetooth ya no usa SoftwareSerial, que apagaba las interrupciones ~1 ms por
 *    carácter, retrasaba los pulsos de los servos y hacía caer el riel de 5 V (BtUart.h).
 *  - Arranque dormido: al encender NO se manda pulso a ningún servo, así nada salta aunque
 *    el brazo esté en otra postura. Los servos se activan con el primer movimiento (o ARM),
 *    uno a uno. POSE,a0..a5 indica dónde está el brazo de verdad antes de activarlo.
 *  - Movimiento natural: el perfil trapezoidal pasa por un filtro de 80 ms, que redondea
 *    los arranques y las frenadas (curva en S) y quita los tirones.
 *  - Sin objetos String (evita fragmentar los 2 KB de RAM del Nano).
 *  - App Android (Robot_Arm.apk): opcional desde v2.5 (APP_ANDROID en CONFIGURACIÓN).
 *
 * PROTOCOLO DE TEXTO (líneas terminadas en '\n', 9600 bps):
 *   PING | STATUS            -> OK,a0,a1,a2,a3,a4,a5,spd
 *   VER                      -> VER,<versión>
 *   M,i,ang                  mueve un eje
 *   A,a0,a1,a2,a3,a4,a5[,spd] mueve los 6 ejes coordinados (spd opcional = ms/grado)
 *   SPD,ms                   velocidad en milisegundos por grado (2..80)
 *   HOME | PARK | STOP
 *   CAL,i,offset | GETCAL    -> CAL,o0..o5
 *   LIM,i,min,max | GETLIM   -> LIM,min0,max0,...,min5,max5
 *   LIMRESET                 vuelve a los límites de fábrica
 *   REPORT,0|1               telemetría "P,a0..a5" cada 100 ms mientras se mueve
 *   POSE,a0..a5              declara la postura real del brazo con los servos dormidos (no mueve)
 *   ARM | RELAX              activa los servos | los suelta (quedan sin fuerza)
 *   STATUS añade al final 1 si los servos están activos y 0 si duermen
 *   MEM                      -> MEM,<bytes de RAM libres que la pila nunca usó desde el arranque>
 *   Eventos: READY,<ver>  DONE,<mV mín>  INFO,VBAJO,<mV>  INFO,RST,<causa>  ERR,...
 *
 * v2.5: bloque CONFIGURACIÓN al principio; la app Android pasa a ser opcional (APP_ANDROID);
 *       protección de voltaje en el propio Nano (frena si los 5 V caen durante un movimiento);
 *       descarta líneas a medias si se corta el Bluetooth.
 */

// ================================================================ LIBRERÍAS NECESARIAS
// Todas vienen con Arduino IDE; no hay que descargar nada de Internet.
//  - Servo.h      pulsos de los 6 servos (usa el Timer1). Viene con el IDE; si faltara:
//                 Herramientas > Administrar bibliotecas > "Servo" (de Arduino) > Instalar.
//  - EEPROM.h     guarda calibración, límites y la última postura. Incluida en el núcleo AVR.
//  - BtUart.h     puerto Bluetooth propio para el HC-06 (D2/D3, usa INT0 y el Timer2).
//                 Es un ARCHIVO DE ESTA MISMA CARPETA: debe estar junto a este .ino.
//                 No uses SoftwareSerial: bloquea los pulsos de los servos (ver BtUart.h).
//  - avr/io.h, avr/pgmspace.h  registros del ATmega (ADC para medir el voltaje, MCUSR para
//                 saber por qué se reinició) y textos guardados en flash (F(), PSTR()).
//  - string.h, ctype.h, math.h  strchr/strcmp_P, toupper y fabs/sqrt/round del C estándar.
//
// PLACA (Arduino IDE o arduino-cli):
//  - Herramientas > Placa > Arduino AVR Boards > "Arduino Nano"
//  - Herramientas > Procesador > "ATmega168"   (tu Nano: firma 1E 94 06, bootloader a 19200)
//  - Herramientas > Puerto > el COM del cable USB (COM18 en este PC). Graba con el Nano fuera
//    de la placa de expansión: así la fuente de los servos no interfiere con la carga.
//  - arduino-cli: arduino-cli compile --fqbn arduino:avr:nano:cpu=atmega168 RobotArm_Pro
//                 arduino-cli upload  --fqbn arduino:avr:nano:cpu=atmega168 -p COM18 RobotArm_Pro
//
// CONEXIONES (manual, foto 28): servos A..F en D4..D9 · HC-06 TXD -> D2, RXD -> D3 · 9600 baudios.
// Con la web: Conectar > COM19 (Bluetooth) o el COM del USB. La web es el cerebro; este
// programa solo ejecuta órdenes, protege los servos y responde a cada una (protocolo abajo).
#include <Arduino.h>
#include <avr/io.h>
#include <avr/pgmspace.h>
#include <string.h>
#include <ctype.h>
#include <math.h>
#include <Servo.h>
#include <EEPROM.h>
#include "BtUart.h"   // puerto Bluetooth sin bloquear interrupciones (ver el archivo)

#if !defined(__AVR_ATmega168__) && !defined(__AVR_ATmega328P__)
#error "Elige Placa: Arduino Nano y Procesador: ATmega168 (o ATmega328P si cambias de Nano)."
#endif

#define FW_VERSION "RobotArm24G6_v2.5"

// ================================================================ CONFIGURACIÓN
// Cambia estos valores y vuelve a grabar. Todo lo demás se ajusta desde la web.
//
// APP_ANDROID: 1 = acepta también la app Android Robot_Arm.apk (botones, grabar y reproducir).
//              0 = solo la web (texto). Libera ~1 KB de flash y 66 B de RAM en el ATmega168,
//                  que se usan para la protección de voltaje. La web es el cerebro: déjalo en 0.
#define APP_ANDROID 0
#if APP_ANDROID && defined(__AVR_ATmega168__)
#error "Con APP_ANDROID 1 el programa no cabe en el ATmega168 (14 KB). Déjalo en 0 o usa un Nano ATmega328P."
#endif
// Protección de voltaje (v2.5): si durante un movimiento los 5 V bajan de VCC_SLOW_MV,
// el Nano reduce la velocidad a VCC_SLOW_K para que el pico de corriente no lo reinicie,
// avisa con "INFO,VBAJO,<mV>" y recupera la velocidad poco a poco cuando el voltaje se normaliza.
#define VCC_SLOW_MV 4450
#define VCC_SLOW_K 0.35f
#define VCC_RECOVER_PER_S 0.5f   // cuánto se recupera la velocidad por segundo (0,5 = 2 s hasta el 100 %)

// Cableado del manual (foto 28): TXD del módulo -> pin 2, RXD del módulo -> pin 3.
// El Nano recibe por D2 y transmite por D3. (v2.0 y la versión anterior los tenían al revés.)
BtUart btSerial;  // RX=D2 (desde TXD del módulo), TX=D3 (hacia RXD del módulo), 9600 baudios

const uint8_t NUM_SERVOS = 6;
// Servos A B C D E F en los pines 4, 5, 6, 7, 8, 9 (foto 28).
// Macros en vez de tablas: en el ATmega168 cada tabla ocuparía RAM.
#define servoPin(i) (4 + (i))
// Pose de montaje del kit (paso 6): todos los servos a 0°, brazo plegado en "C".
#define ASSEMBLY_ANGLE 0.0f
// HOME = brazo vertical (B=C=D=90°), pinza a 45°.
#define homeAngle(i) ((i) == 5 ? 45.0f : 90.0f)
// Límites de fábrica: pinza F 10°–130°, el resto 0°–180°.
#define defMin(i) ((uint8_t)((i) == 5 ? 10 : 0))
#define defMax(i) ((uint8_t)((i) == 5 ? 130 : 180))

// EEPROM
const int EE_CAL = 0;    // [0]=0xA6, [1..6] offset int8 * 0.25°  (compatible con v1)
const int EE_LIM = 8;    // [8]=0xB1, [9..14] min, [15..20] max
const int EE_POSE = 24;  // [24]=0xC3, [25..36] int16 ángulo*10
const uint8_t MAGIC_CAL = 0xA6, MAGIC_LIM = 0xB1, MAGIC_POSE = 0xC3;

// Movimiento
const uint8_t TICK_MS = 10;
const float ACCEL_FACTOR = 2.0;   // aceleración suave = vmax * 2 /s (reduce picos de corriente en LM2596S)
const unsigned long POSE_SAVE_IDLE_MS = 2500;
const float SMOOTH_TAU = 0.12;    // s: filtro de salida más suave (curva en S anti-tirones)
float slowK = 1.0;                // 1 = velocidad normal; baja si cae el voltaje (protección v2.5)

Servo servos[NUM_SERVOS];
float pos[NUM_SERVOS], vel[NUM_SERVOS], target[NUM_SERVOS];
float out[NUM_SERVOS];           // posición suavizada que se envía al servo
bool armed = false;              // false: servos sin pulso (arranque dormido o RELAX)
float vmaxAxis[NUM_SERVOS];      // la aceleración se deriva de esta velocidad en accOf, así se ahorran 24 B de RAM
int8_t calQ[NUM_SERVOS];         // offset de calibración en cuartos de grado (como en la EEPROM)
uint8_t limMin[NUM_SERVOS], limMax[NUM_SERVOS];
int8_t jogDir[NUM_SERVOS];
float msPerDeg = 22.0;

bool wasMoving = false;
// Salud: el Nano y los servos comparten los 5 V. Si los servos se sobreexigen, el voltaje cae.
// Se mide con la referencia interna de 1,1 V (sin cables extra) y se informa el mínimo de cada movimiento.
uint16_t vMin = 0xFFFF;

bool poseDirty = false;
unsigned long idleSince = 0;
unsigned long lastTick = 0;
unsigned long lastReport = 0;
bool reportEnabled = false;

// Canales serie
struct Port {
  Stream *s;
  char buf[48];
  uint8_t len;
  unsigned long lastByte;
  bool lastWasCR;
  bool overflow;   // línea demasiado larga: se descarta entera hasta el '\n'
};
Port usbPort = {&Serial, {0}, 0, 0, false, false};
Port btPort = {&btSerial, {0}, 0, 0, false, false};
Stream *host = nullptr;  // último canal que envió un comando de texto (recibe DONE)

// Grabación/reproducción de la app Android
#if APP_ANDROID
#if defined(__AVR_ATmega168__)
const uint8_t MAX_SAVED = 10;   // 1 KB de RAM
#else
const uint8_t MAX_SAVED = 20;
#endif
uint8_t savedPos[MAX_SAVED][NUM_SERVOS];   // grados enteros: la app mueve en pasos de 1° o más
uint8_t savedCount = 0;
bool legacyRunning = false;
uint8_t legacyIndex = 0;
unsigned long legacyWait = 0;
#define STOP_LEGACY() (legacyRunning = false)
#else
#define STOP_LEGACY() ((void)0)
#endif

// ---------------------------------------------------------------- RAM libre (diagnóstico)
// Al arrancar se rellena la RAM libre con 0xA5. MEM cuenta los bytes que siguen intactos:
// es el margen real que nunca usó la pila (importante en el ATmega168, con 1 KB).
extern char __heap_start;
// Direcciones como enteros y el registro SP: comparar punteros de objetos distintos es
// comportamiento indefinido en C++ y el optimizador puede romper el bucle.
void paintStack() {
  uint16_t a = (uint16_t)&__heap_start, e = SP - 48;
  while (a < e) { *(volatile uint8_t *)a = 0xA5; a++; }
}
unsigned stackUntouched() {
  uint16_t a = (uint16_t)&__heap_start, e = SP - 48;
  unsigned n = 0;
  while (a < e && *(volatile uint8_t *)a != 0xA5) a++;  // salta bytes ya usados al inicio
  while (a < e && *(volatile uint8_t *)a == 0xA5) { n++; a++; }
  return n;
}

// ---------------------------------------------------------------- utilidades
float clampAngle(uint8_t i, float a) {
  if (a < limMin[i]) return limMin[i];
  if (a > limMax[i]) return limMax[i];
  return a;
}

float calDeg(uint8_t i) { return calQ[i] * 0.25; }
float accOf(uint8_t i) { return max(vmaxAxis[i] * ACCEL_FACTOR, 5.0f); }

int angleToMicros(uint8_t i, float a) {
  float c = a + calDeg(i);
  if (c < 0) c = 0;
  if (c > 180) c = 180;
  return (int)(500.0 + c * (2000.0 / 180.0) + 0.5);
}

void writeServo(uint8_t i) {
  servos[i].writeMicroseconds(angleToMicros(i, out[i]));  // solo copia un valor: es barato
}

// Activa los servos de uno en uno en la postura conocida: el pulso se carga antes de attach
// para que el primero no sea de 1500 us, que haría saltar el brazo a 90 grados.
void armServos() {
  if (armed) return;
  armed = true;
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    int us = angleToMicros(i, out[i]);
    servos[i].writeMicroseconds(us);
    servos[i].attach(servoPin(i), 500, 2500);
    servos[i].writeMicroseconds(us);
    delay(350);  // pausa amplia para que el LM2596S recupere los 5 V entre cada servo (evita RST,4)
  }
}

void relaxServos() {
  for (uint8_t i = 0; i < NUM_SERVOS; i++) servos[i].detach();
  armed = false;
}

// Imprime x con 'dec' decimales sin print(float) (ahorra ~1 KB de flash en el ATmega168).
void printFixed(Stream *s, float x, uint8_t dec) {
  long scale = (dec == 2) ? 100 : 10;
  long v = (long)(x * scale + (x < 0 ? -0.5 : 0.5));
  if (v < 0) { s->print('-'); v = -v; }
  s->print(v / scale);
  s->print('.');
  long frac = v % scale;
  if (dec == 2 && frac < 10) s->print('0');
  s->print(frac);
}

void printAngles(Stream *s) {
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    s->print(',');
    printFixed(s, out[i], 1);
  }
}

uint16_t readVcc() {
  ADMUX = _BV(REFS0) | 0x0E;      // AVcc como referencia, medir la banda prohibida de 1,1 V
  for (uint8_t k = 0; k < 2; k++) {  // la 1.ª lectura tras cambiar de canal sale baja: se descarta
    ADCSRA |= _BV(ADSC);
    while (ADCSRA & _BV(ADSC)) {}
  }
  return (uint16_t)(1126400UL / ADC);
}

void sendStatus(Stream *s) {
  s->print(F("OK"));
  printAngles(s);
  s->print(',');
  printFixed(s, msPerDeg, 1);
  s->print(armed ? F(",1,") : F(",0,"));
  s->println(readVcc());
}

void sendCal(Stream *s) {
  s->print(F("CAL"));
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    s->print(',');
    printFixed(s, calDeg(i), 2);
  }
  s->println();
}

void sendLim(Stream *s) {
  s->print(F("LIM"));
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    s->print(',');
    s->print(limMin[i]);
    s->print(',');
    s->print(limMax[i]);
  }
  s->println();
}

// ---------------------------------------------------------------- EEPROM
void loadSettings() {
  bool calOk = EEPROM.read(EE_CAL) == MAGIC_CAL;
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    int8_t q = calOk ? (int8_t)EEPROM.read(EE_CAL + 1 + i) : 0;
    calQ[i] = constrain(q, -80, 80);
  }
  bool limOk = EEPROM.read(EE_LIM) == MAGIC_LIM;
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    limMin[i] = limOk ? EEPROM.read(EE_LIM + 1 + i) : defMin(i);
    limMax[i] = limOk ? EEPROM.read(EE_LIM + 7 + i) : defMax(i);
    if (limMin[i] > 180 || limMax[i] > 180 || limMin[i] >= limMax[i]) {
      limMin[i] = defMin(i);
      limMax[i] = defMax(i);
    }
  }
}

void saveCal() {
  EEPROM.update(EE_CAL, MAGIC_CAL);
  for (uint8_t i = 0; i < NUM_SERVOS; i++) EEPROM.update(EE_CAL + 1 + i, (uint8_t)calQ[i]);
}

void saveLim() {
  EEPROM.update(EE_LIM, MAGIC_LIM);
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    EEPROM.update(EE_LIM + 1 + i, limMin[i]);
    EEPROM.update(EE_LIM + 7 + i, limMax[i]);
  }
}

bool loadPose(float *out) {
  if (EEPROM.read(EE_POSE) != MAGIC_POSE) return false;
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    int16_t v;
    EEPROM.get(EE_POSE + 1 + i * 2, v);
    if (v < 0 || v > 1800) return false;
    out[i] = v / 10.0;
  }
  return true;
}

// EEPROM.put solo reescribe bytes que cambian: el desgaste es mínimo.
void savePose() {
  EEPROM.update(EE_POSE, MAGIC_POSE);
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    int16_t v = (int16_t)round(pos[i] * 10);
    EEPROM.put(EE_POSE + 1 + i * 2, v);
  }
}

// ---------------------------------------------------------------- planificador
float baseVmax() { return 1000.0 / msPerDeg; }  // grados/segundo

// Fija velocidades por eje para que todos los ejes marcados lleguen a la vez.
void planMove(uint8_t mask) {
  float maxDelta = 0;
  for (uint8_t i = 0; i < NUM_SERVOS; i++)
    if (mask & (1 << i)) maxDelta = max(maxDelta, (float)fabs(target[i] - pos[i]));
  if (maxDelta < 0.01) return;
  float vmax = baseVmax();
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    if (!(mask & (1 << i))) continue;
    float frac = fabs(target[i] - pos[i]) / maxDelta;
    vmaxAxis[i] = max(vmax * frac, 1.0f);
  }
}

void moveAll(const float *angles) {
  armServos();
  STOP_LEGACY();
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    jogDir[i] = 0;
    target[i] = clampAngle(i, angles[i]);
  }
  planMove(0x3F);
}

void moveOne(uint8_t i, float ang) {
  armServos();
  STOP_LEGACY();
  jogDir[i] = 0;
  target[i] = clampAngle(i, ang);
  planMove(1 << i);
}

#if APP_ANDROID
void startJog(uint8_t i, int8_t dir) {
  armServos();
  STOP_LEGACY();
  jogDir[i] = dir;
  target[i] = dir > 0 ? limMax[i] : limMin[i];
  vmaxAxis[i] = baseVmax();
}

// Frenado suave: el objetivo pasa a ser el punto donde el eje se detiene.
void stopJog(uint8_t i) {
  jogDir[i] = 0;
  float a = accOf(i);
  float brake = vel[i] * vel[i] / (2 * a);
  target[i] = clampAngle(i, pos[i] + (vel[i] > 0 ? brake : -brake));
}
#endif

void emergencyStop() {
  STOP_LEGACY();
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    jogDir[i] = 0;
    pos[i] = target[i] = out[i];  // se queda donde está el servo de verdad
    vel[i] = 0;
  }
}

// Devuelve true si algún eje sigue en movimiento.
bool motionTick(float dt) {
  bool moving = false;
  float k = dt / (SMOOTH_TAU + dt);
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    float d = target[i] - pos[i];
    if (fabs(d) < 0.02 && fabs(vel[i]) < 1.0) {
      vel[i] = 0;
      pos[i] = target[i];
    } else {
      moving = true;
      float a = accOf(i);
      float vdes = min(vmaxAxis[i] * slowK, (float)sqrt(2 * a * fabs(d)));
      if (d < 0) vdes = -vdes;
      float dv = constrain(vdes - vel[i], -a * dt, a * dt);
      vel[i] += dv;
      float step = vel[i] * dt;
      if ((d > 0 && step >= d) || (d < 0 && step <= d)) {
        pos[i] = target[i];
        vel[i] = 0;
      } else {
        pos[i] += step;
      }
    }
    // Salida suavizada: sigue al trapecio con un retardo de primer orden.
    float e = pos[i] - out[i];
    if (fabs(e) < 0.03) {
      if (out[i] != pos[i]) { out[i] = pos[i]; writeServo(i); }
      continue;
    }
    moving = true;
    out[i] += e * k;
    writeServo(i);
  }
  return moving;
}

// ---------------------------------------------------------------- app Android (bytes)
#if APP_ANDROID
void legacySpeed(uint8_t v) {
  // La app envía round(350 - deslizador), es decir 0..250: menor = más rápido.
  msPerDeg = constrain(v * 0.09, 3.0, 40.0);
}

void processLegacy(uint8_t b) {
  switch (b) {
    case 0:
      for (uint8_t i = 0; i < NUM_SERVOS; i++)
        if (jogDir[i] != 0) stopJog(i);
      break;
    case 10: legacyRunning = false; savedCount = 0; break;
    case 12:
      if (savedCount < MAX_SAVED) {
        for (uint8_t i = 0; i < NUM_SERVOS; i++) savedPos[savedCount][i] = (uint8_t)(pos[i] + 0.5);
        savedCount++;
      }
      break;
    case 14:
      if (savedCount > 0) {
        float p[NUM_SERVOS];
        for (uint8_t i = 0; i < NUM_SERVOS; i++) p[i] = savedPos[0][i];
        moveAll(p);
        legacyRunning = true;
        legacyIndex = 0;
        legacyWait = 0;
      }
      break;
    case 15: legacyRunning = false; break;
    case 16: startJog(0, -1); break;
    case 17: startJog(0, 1); break;
    case 18: startJog(1, 1); break;
    case 19: startJog(1, -1); break;
    case 20: startJog(2, -1); break;
    case 21: startJog(2, 1); break;
    case 22: startJog(3, 1); break;
    case 23: startJog(3, -1); break;
    case 24: startJog(4, -1); break;
    case 25: startJog(4, 1); break;
    case 26: startJog(5, -1); break;
    case 27: startJog(5, 1); break;
    default: legacySpeed(b); break;  // 1..9, 11, 13: valores bajos del deslizador
  }
}
#endif

// ---------------------------------------------------------------- comandos de texto
// Número decimal simple ("-12.5", "90", "3.25") sin atof(), que ocupa ~1,5 KB.
float parseNum(const char *t) {
  while (*t == ' ') t++;
  bool neg = false;
  if (*t == '-') { neg = true; t++; } else if (*t == '+') t++;
  long ip = 0, fp = 0, div = 1;
  while (*t >= '0' && *t <= '9') { ip = ip * 10 + (*t - '0'); t++; }
  if (*t == '.') {
    t++;
    while (*t >= '0' && *t <= '9') {
      if (div < 10000) { fp = fp * 10 + (*t - '0'); div *= 10; }
      t++;
    }
  }
  float v = ip + (float)fp / div;
  return neg ? -v : v;
}

uint8_t splitArgs(char *line, float *vals, uint8_t maxVals) {
  uint8_t n = 0;
  char *tok = line;
  while (tok && *tok && n < maxVals) {
    vals[n++] = parseNum(tok);
    tok = strchr(tok, ',');
    if (tok) tok++;
  }
  return n;
}

void processLine(Port &p) {
  char *line = p.buf;
  while (*line == ' ') line++;
  for (char *c = line; *c; c++) *c = toupper(*c);
  Stream *s = p.s;
  host = s;

  char *comma = strchr(line, ',');
  char *args = nullptr;
  if (comma) {
    *comma = 0;
    args = comma + 1;
  }
  float v[7];
  uint8_t n = args ? splitArgs(args, v, 7) : 0;

  if (!strcmp_P(line, PSTR("PING")) || !strcmp_P(line, PSTR("STATUS"))) { sendStatus(s); return; }
  if (!strcmp_P(line, PSTR("VER"))) { s->print(F("VER,")); s->println(F(FW_VERSION)); return; }
  if (!strcmp_P(line, PSTR("HOME"))) {
    float h[NUM_SERVOS];
    for (uint8_t i = 0; i < NUM_SERVOS; i++) h[i] = homeAngle(i);
    moveAll(h);
    s->println(F("INFO,HOME"));
    return;
  }
  if (!strcmp_P(line, PSTR("PARK"))) {
    float park[NUM_SERVOS];
    for (uint8_t i = 0; i < NUM_SERVOS; i++) park[i] = target[i];
    park[1] = park[2] = park[3] = ASSEMBLY_ANGLE;
    moveAll(park);
    s->println(F("INFO,PARK"));
    return;
  }
  if (!strcmp_P(line, PSTR("STOP"))) { emergencyStop(); s->println(F("INFO,STOP")); sendStatus(s); return; }
  if (!strcmp_P(line, PSTR("GETCAL"))) { sendCal(s); return; }
  if (!strcmp_P(line, PSTR("GETLIM"))) { sendLim(s); return; }
  if (!strcmp_P(line, PSTR("LIMRESET"))) {
    for (uint8_t i = 0; i < NUM_SERVOS; i++) { limMin[i] = defMin(i); limMax[i] = defMax(i); }
    saveLim();
    sendLim(s);
    return;
  }
  if (!strcmp_P(line, PSTR("SPD")) && n >= 1) {
    msPerDeg = constrain(v[0], 2.0, 80.0);
    s->print(F("INFO,SPD,"));
    printFixed(s, msPerDeg, 1);
    s->println();
    return;
  }
  if (!strcmp_P(line, PSTR("M")) && n >= 2) {
    int i = (int)v[0];
    if (i >= 0 && i < NUM_SERVOS) moveOne(i, v[1]);
    else s->println(F("ERR,EJE"));
    return;
  }
  if (!strcmp_P(line, PSTR("A")) && n >= NUM_SERVOS) {
    if (n >= 7) msPerDeg = constrain(v[6], 2.0, 80.0);
    moveAll(v);
    return;
  }
  if (!strcmp_P(line, PSTR("CAL")) && n >= 2) {
    int i = (int)v[0];
    if (i >= 0 && i < NUM_SERVOS) {
      calQ[i] = constrain((int)round(v[1] * 4), -80, 80);  // ±20° en pasos de 0,25°
      saveCal();
      writeServo(i);
      sendCal(s);
    }
    return;
  }
  if (!strcmp_P(line, PSTR("LIM")) && n >= 3) {
    int i = (int)v[0];
    int lo = constrain((int)v[1], 0, 180), hi = constrain((int)v[2], 0, 180);
    if (i >= 0 && i < NUM_SERVOS && lo < hi) {
      limMin[i] = lo;
      limMax[i] = hi;
      saveLim();
      target[i] = clampAngle(i, target[i]);
      planMove(1 << i);
      sendLim(s);
    } else {
      s->println(F("ERR,LIM"));
    }
    return;
  }
  if (!strcmp_P(line, PSTR("REPORT")) && n >= 1) { reportEnabled = v[0] != 0; return; }
  if (!strcmp_P(line, PSTR("POSE")) && n >= NUM_SERVOS) {
    if (armed) { s->println(F("ERR,ACTIVO")); return; }
    for (uint8_t i = 0; i < NUM_SERVOS; i++) { pos[i] = target[i] = out[i] = clampAngle(i, v[i]); vel[i] = 0; jogDir[i] = 0; }
    savePose();
    sendStatus(s);
    return;
  }
  if (!strcmp_P(line, PSTR("ARM"))) { armServos(); sendStatus(s); return; }
  if (!strcmp_P(line, PSTR("RELAX"))) { emergencyStop(); relaxServos(); savePose(); s->println(F("INFO,RELAX")); return; }
  if (!strcmp_P(line, PSTR("MEM"))) { s->print(F("MEM,")); s->println(stackUntouched()); return; }
  s->print(F("ERR,CMD,"));
  s->println(line);
}

// Separa el texto (web/monitor serie) de los bytes sueltos de la app Android.
void handleByte(Port &p, uint8_t c) {
  unsigned long now = millis();
  if (c == '\r' || c == '\n') {
    bool skip = (c == '\n' && p.lastWasCR);  // "\r\n" del monitor serie
    p.lastWasCR = (c == '\r');
    if (p.overflow) {
      p.overflow = false;
      p.len = 0;
      p.s->println(F("ERR,LARGO"));
    } else if (p.len > 0) {
      p.buf[p.len] = 0;
      processLine(p);
      p.len = 0;
    }
#if APP_ANDROID
    else if (c == '\n' && !skip) processLegacy(10);  // RESET de la app Android
#else
    (void)skip;
#endif
    return;
  }
  p.lastWasCR = false;
  if (c < 28 || c >= 128) {   // bytes de la app Android (botones y deslizador) o ruido de la línea
    p.len = 0;
    p.overflow = false;
#if APP_ANDROID
    if (c < 28) processLegacy(c); else legacySpeed(c);
#endif
    return;
  }
  p.lastByte = now;
  if (p.overflow) return;
  if (p.len < sizeof(p.buf) - 1) p.buf[p.len++] = c;
  else { p.len = 0; p.overflow = true; }
  p.lastByte = now;
}

// Si llegan caracteres sin '\n' durante 150 ms, eran valores del deslizador de la app.
void checkPortTimeout(Port &p, unsigned long now) {
  if (p.overflow && now - p.lastByte > 1000) p.overflow = false;  // línea larga sin '\n'
#if APP_ANDROID
  if (p.len > 0 && now - p.lastByte > 150) {
    legacySpeed((uint8_t)p.buf[p.len - 1]);
    p.len = 0;
  }
#else
  if (p.len > 0 && now - p.lastByte > 2000) p.len = 0;   // línea a medias (se cortó el Bluetooth)
#endif
}

// ---------------------------------------------------------------- setup / loop
void setup() {
  paintStack();
  Serial.begin(9600);
  btSerial.begin();
  loadSettings();

  float start[NUM_SERVOS];
  bool fromEeprom = loadPose(start);
  if (!fromEeprom)
    for (uint8_t i = 0; i < NUM_SERVOS; i++) start[i] = ASSEMBLY_ANGLE;

  // Arranque dormido: se recuerda la postura pero no se manda pulso hasta el primer movimiento.
  for (uint8_t i = 0; i < NUM_SERVOS; i++) {
    pos[i] = target[i] = out[i] = clampAngle(i, start[i]);
    vel[i] = 0;
    vmaxAxis[i] = baseVmax();
    jogDir[i] = 0;
  }

  // La referencia interna de 1,1 V tarda unos milisegundos en estabilizarse tras el arranque:
  // sin esta espera, la primera medida de voltaje sale ~1 V más baja (falsa alarma en la web).
  readVcc();
  delay(10);
  readVcc();
  uint8_t rst = MCUSR;
  MCUSR = 0;
  Stream *outs[2] = { &Serial, &btSerial };
  for (uint8_t k = 0; k < 2; k++) {
    Stream *o = outs[k];
    o->print(F("READY,"));
    o->println(F(FW_VERSION));
    o->print(F("INFO,RST,"));      // bits: 1 encendido, 2 botón reset, 4 caída de voltaje, 8 watchdog
    o->println(rst);
    o->println(F("INFO,SLEEP"));
    sendStatus(o);
  }
  lastTick = millis();
}

void loop() {
  while (Serial.available() > 0) handleByte(usbPort, (uint8_t)Serial.read());
  while (btSerial.available() > 0) handleByte(btPort, (uint8_t)btSerial.read());

  unsigned long now = millis();
  checkPortTimeout(usbPort, now);
  checkPortTimeout(btPort, now);

  if (now - lastTick < TICK_MS) return;
  float dt = (now - lastTick) / 1000.0;
  if (dt > 0.05) dt = 0.05;
  lastTick = now;

  bool moving = motionTick(dt);
  if (moving) {
    uint16_t v = readVcc();
    if (v < vMin) vMin = v;
    // Protección de voltaje: frenar antes de que el pico de corriente reinicie el Nano.
    if (v < VCC_SLOW_MV) {
      if (slowK > VCC_SLOW_K) {
        slowK = VCC_SLOW_K;
        if (host) { host->print(F("INFO,VBAJO,")); host->println(v); }
      }
    } else if (slowK < 1.0) {
      slowK += VCC_RECOVER_PER_S * dt;
      if (slowK > 1.0) slowK = 1.0;
    }
  }

  if (moving) {
    poseDirty = true;
    if (reportEnabled && host && now - lastReport >= 100) {
      lastReport = now;
      host->print('P');
      printAngles(host);
      host->println();
    }
  } else {
    if (wasMoving) {
      idleSince = now;
      if (host) { host->print(F("DONE,")); host->println(vMin); }
      vMin = 0xFFFF;
    }
    if (poseDirty && now - idleSince > POSE_SAVE_IDLE_MS) {
      savePose();
      poseDirty = false;
    }
#if APP_ANDROID
    // Reproducción de posiciones grabadas con la app Android
    if (legacyRunning && savedCount > 0) {
      if (legacyWait == 0) legacyWait = now;
      else if (now - legacyWait >= 400) {
        legacyWait = 0;
        legacyIndex = (legacyIndex + 1) % savedCount;
        float p[NUM_SERVOS];
        for (uint8_t i = 0; i < NUM_SERVOS; i++) p[i] = savedPos[legacyIndex][i];
        moveAll(p);
        legacyRunning = true;  // moveAll lo desactiva
      }
    }
#endif
  }
  wasMoving = moving;
}
