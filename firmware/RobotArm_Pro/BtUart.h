// BtUart.h — puerto serie por software a 9600 baudios para el HC-06 (D2 = RX, D3 = TX).
//
// Por qué no SoftwareSerial: SoftwareSerial apaga TODAS las interrupciones durante cada
// carácter (~1 ms a 9600 baudios), al enviar y al recibir. Mientras tanto la librería Servo
// no puede terminar el pulso a tiempo: un pulso de 1,5 ms sale de hasta 2,5 ms (≈90° de
// orden durante un instante). Los servos de 25 kg responden con un pico de corriente, el
// riel de 5 V cae y el HC-06 o el Nano se reinician a mitad de la respuesta (medido en el
// brazo real: respuestas cortadas y el LED del HC-06 volviendo a parpadear).
//
// Cómo funciona este puerto, sin bloquear interrupciones más de unos microsegundos:
//  - RX: la interrupción INT0 de D2 anota el instante de cada flanco con micros(). Del tiempo
//    entre flancos salen cuántos bits seguidos tenían el mismo nivel (1 bit = 104 µs).
//  - TX: el Timer2 (libre: Servo usa el Timer1 y millis() el Timer0) dispara una interrupción
//    cada 104 µs y pone el siguiente bit en D3.
// Mismo cableado que el manual (foto 28): TXD del módulo -> D2, RXD del módulo -> D3.

#pragma once
#include <Arduino.h>

namespace btu {
const uint8_t BIT_US = 104;   // 9600 baudios = 104,17 µs por bit
const uint8_t RXN = 32;       // búfer de recepción (potencia de 2)

volatile uint8_t rxBuf[RXN];
volatile uint8_t rxHead = 0, rxTail = 0;
volatile uint8_t rxActive = 0, rxIdx = 0, rxData = 0, rxLevel = 1;
volatile uint16_t rxEdge = 0;

volatile uint8_t txByte = 0, txBit = 0;
volatile bool txBusy = false;

// Añade n bits de nivel 'level' al carácter en curso. Índice 0 = bit de arranque,
// 1..8 = datos (LSB primero), 9 = bit de parada.
inline void pushBits(uint8_t level, uint8_t n) {
  while (n-- && rxActive) {
    if (rxIdx == 0) {
      rxIdx = 1;
    } else if (rxIdx <= 8) {
      if (level) rxData |= (uint8_t)(1 << (rxIdx - 1));
      rxIdx++;
    } else {
      uint8_t h = (rxHead + 1) & (RXN - 1);
      if (level && h != rxTail) {  // solo con bit de parada válido
        rxBuf[rxHead] = rxData;
        rxHead = h;
      }
      rxActive = 0;
    }
  }
}

void rxEdgeIsr() {
  uint16_t now = (uint16_t)micros();
  uint8_t level = (PIND >> 2) & 1;  // D2 = PD2
  if (rxActive) {
    uint16_t dt = now - rxEdge;
    uint8_t n = dt > 1200 ? 11 : (uint8_t)((dt + BIT_US / 2) / BIT_US);
    pushBits(rxLevel, n);
  }
  if (!rxActive && level == 0) {  // flanco de bajada = bit de arranque
    rxActive = 1;
    rxIdx = 0;
    rxData = 0;
  }
  rxEdge = now;
  rxLevel = level;
}

// Un carácter que termina en bits a 1 no tiene flanco final: se cierra por tiempo.
inline void rxPoll() {
  if (!rxActive) return;
  uint8_t s = SREG;
  cli();
  if (rxActive && (uint16_t)((uint16_t)micros() - rxEdge) > 11 * BIT_US) pushBits(rxLevel, 11);
  SREG = s;
}
}  // namespace btu

ISR(TIMER2_COMPA_vect) {
  uint8_t b = btu::txBit;  // 1..8 datos, 9 parada, 10 fin
  if (b <= 8) {
    if (btu::txByte & 1) PORTD |= _BV(3);
    else PORTD &= ~_BV(3);
    btu::txByte >>= 1;
  } else if (b == 9) {
    PORTD |= _BV(3);
  } else {
    TIMSK2 &= ~_BV(OCIE2A);
    btu::txBusy = false;
    return;
  }
  btu::txBit = b + 1;
}

class BtUart : public Stream {
 public:
  void begin() {
    pinMode(3, OUTPUT);
    digitalWrite(3, HIGH);  // línea en reposo
    pinMode(2, INPUT_PULLUP);
    TCCR2A = _BV(WGM21);    // Timer2 en modo CTC
    TCCR2B = _BV(CS21);     // 16 MHz / 8 = 2 MHz
    OCR2A = 207;            // 208 pasos = 104 µs (9615 baudios, error 0,16 %)
    attachInterrupt(digitalPinToInterrupt(2), btu::rxEdgeIsr, CHANGE);
  }
  int available() {
    btu::rxPoll();
    return (btu::rxHead - btu::rxTail) & (btu::RXN - 1);
  }
  int peek() {
    btu::rxPoll();
    if (btu::rxHead == btu::rxTail) return -1;
    return btu::rxBuf[btu::rxTail];
  }
  int read() {
    btu::rxPoll();
    if (btu::rxHead == btu::rxTail) return -1;
    uint8_t c = btu::rxBuf[btu::rxTail];
    btu::rxTail = (btu::rxTail + 1) & (btu::RXN - 1);
    return c;
  }
  void flush() {
    while (btu::txBusy) {}
  }
  // Espera al carácter anterior con las interrupciones ACTIVAS (los servos siguen exactos).
  size_t write(uint8_t b) {
    while (btu::txBusy) {}
    uint8_t s = SREG;
    cli();
    btu::txByte = b;
    btu::txBit = 1;
    btu::txBusy = true;
    PORTD &= ~_BV(3);  // bit de arranque ya
    TCNT2 = 0;
    TIFR2 = _BV(OCF2A);
    TIMSK2 |= _BV(OCIE2A);
    SREG = s;
    return 1;
  }
  using Print::write;
};
