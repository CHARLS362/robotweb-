# Plan Maestro — Arquitectura ESP32 Maestro (Bluetooth) → Arduino Nano Esclavo (Brazo 24G6)

Este documento define el plan técnico completo para controlar el brazo robótico de 6 ejes **24G6 / E-Robot** usando un **ESP32 Dev Module como Maestro inalámbrico** y manteniendo el **Arduino Nano actual como Esclavo de tiempo real**, **sin modificar ni un solo cable del brazo armado**.

---

## 1. Arquitectura General del Sistema

La filosofía del diseño separa responsabilidades:
- **Arduino Nano (Esclavo de Tiempo Real):** Mantiene intacto su montaje en la placa de expansión, el regulador **LM2596S (5 V)**, los **6 servos de 25 kg** (`D4`–`D9`) y el módulo **Bluetooth HC-05 / HC-06** (`D2`–`D3`). Ejecuta el firmware `RobotArm_Pro.ino` (`v2.4`), encargado exclusivamente de generar pulsos PWM precisos, curvas en S, límites de seguridad y confirmar cada llegada con `DONE`.
- **ESP32 Dev Module (Maestro Inteligente):** Se conecta **inalámbricamente por Bluetooth Clásico (SPP)** al módulo `HC-05/HC-06` del brazo. Se encarga de la lógica de alto nivel: reconexión automática, ejecución de rutinas autónomas guardadas en memoria Flash, control por Wi-Fi/WebSocket desde el PC o celular, y futura conexión de sensores, joysticks o pantallas.
- **PC / Web App (`web/` + `servidor.py`):** Opcional para operación avanzada, visión por cámara (`DroidCam`), calibración homográfica y asistente de IA. Se comunica con el ESP32 por **Wi-Fi** (o USB).

```mermaid
flowchart LR
    PC["PC / Web App\n(Visión DroidCam + IA + Control)"] <-->|"Wi-Fi / WebSocket\n(o USB Serial)"| ESP["ESP32 Dev Module\n(MAESTRO)\nBluetooth Clásico SPP"]
    ESP <-->|"Bluetooth Inalámbrico\n9600 bps (SPP)"| BT["Módulo HC-05 / HC-06\n(En el brazo)"]
    BT <-->|"UART por interrupciones\nTXD→D2, RXD→D3"| NANO["Arduino Nano ATmega168\n(ESCLAVO Tiempo Real)\nRobotArm_Pro v2.4"]
    NANO -->|"PWM 500–2500 µs\nPines D4–D9"| SERVOS["6 Servos 25 kg\n(Ejes A–F)"]
    PSU["Fuente DC 6–12 V"] --> BUCK["LM2596S (5 V)"] --> NANO
    BUCK --> SERVOS
```

### Por qué esta opción (Opción 1) es la más segura y limpia
1. **Cero cambios de cableado en el brazo:** No hay que desmontar el Nano ni desarmar la base.
2. **Aislamiento eléctrico total:** No existe riesgo de dañar pines de `3.3 V` del ESP32 con señales de `5 V` del Nano.
3. **Sin reinicios por *brownout*:** El ESP32 usa su propia alimentación (USB o fuente 5 V independiente) y nunca sufre las caídas de tensión que producen los 6 servos de 25 kg sobre el `LM2596S`.

---

## 2. Requisitos de Hardware y Software

### Hardware
- **Brazo 24G6 armado** con Arduino Nano (`ATmega168` o `ATmega328P`), placa de expansión, `LM2596S` calibrado a `5.0 V`, 6 servos y módulo `HC-05` o `HC-06`.
- **ESP32 Dev Module clásico (chip ESP32 / WROOM-32):**
  > [!IMPORTANT]
  > Debe ser un **ESP32 clásico (ESP32-WROOM-32 / ESP32 DevKit v1)** que soporte **Bluetooth Clásico (BR/EDR)**. Los modelos **ESP32-S2, ESP32-S3 y ESP32-C3 NO sirven para esta opción** porque solo tienen Bluetooth Low Energy (BLE) y no pueden conectarse a un `HC-05/HC-06`.

### Software y Herramientas
- **Arduino IDE 2.x** con el gestor de placas **esp32 by Espressif Systems** instalado (librería integrada `BluetoothSerial.h`).
- Firmware del esclavo ya presente en el proyecto: [RobotArm_Pro.ino](file:///C:/Users/ASUS/OneDrive/Escritorio/24G6%E8%88%B5%E6%9C%BA%E8%87%82%20(1)/24G6%E8%88%B5%E6%9C%BA%E8%87%82/firmware/RobotArm_Pro/RobotArm_Pro.ino) + [BtUart.h](file:///C:/Users/ASUS/OneDrive/Escritorio/24G6%E8%88%B5%E6%9C%BA%E8%87%82%20(1)/24G6%E8%88%B5%E6%9C%BA%E8%87%82/firmware/RobotArm_Pro/BtUart.h).

---

## 3. Verificación Previa del Esclavo (Arduino Nano)

Antes de programar el ESP32, validar estos 3 puntos en el brazo:

1. **Cableado Bluetooth acorde a `BtUart.h`:**
   - `VCC` del módulo → `V` (`5 V`)
   - `GND` del módulo → `G` (`GND`)
   - `TXD` del módulo → **`D2`** (RX por interrupción `INT0` del Nano)
   - `RXD` del módulo → **`D3`** (TX por `Timer2` del Nano)
   - *(Nota: si el Bluetooth no responde, verificar que `TXD` y `RXD` no estén cruzados respecto a la foto `28.jpg`).*
2. **Firmware v2.4 cargado:** En Arduino IDE elegir `Placa: Arduino Nano` y `Procesador: ATmega168` (si es el Nano del kit), retirando siempre el Nano de la placa de expansión antes de conectar el USB.
3. **Obtener la dirección MAC del `HC-05 / HC-06`:**
   - Empareja el módulo una vez en Windows o Android (PIN habitual `1234` o `0000`) y anota su **dirección MAC de 6 bytes** (ejemplo: `98:D3:31:F5:12:34`).
   - Conectar desde el ESP32 por **MAC** (`uint8_t address[6] = {0x98, 0xD3, 0x31, 0xF5, 0x12, 0x34}`) es mucho más rápido y fiable que buscar por nombre (`"HC-06"`).

---

## 4. Protocolo de Comunicación (ESP32 Maestro → Nano Esclavo)

El ESP32 enviará líneas ASCII terminadas en `\n` sobre el canal Bluetooth SPP (`9600 bps`), reutilizando el protocolo nativo de `RobotArm_Pro.ino` v2.4:

| Comando enviado por ESP32 | Función en el Arduino Nano | Respuesta esperada del Nano |
| :--- | :--- | :--- |
| `PING` / `STATUS` | Consulta postura actual, velocidad y si los servos están activos | `OK,a0,a1,a2,a3,a4,a5,spd,armed` |
| `VER` | Consulta versión de firmware del esclavo | `VER,RobotArm24G6_v2.4` |
| `ARM` / `RELAX` | Activa los servos (soft-start) / Suelta los servos sin fuerza | `INFO,ARM` / `INFO,RELAX` |
| `POSE,a0,a1,a2,a3,a4,a5` | Declara postura real antes de activar (sin mover) | `INFO,POSE` |
| `A,a0,a1,a2,a3,a4,a5[,spd]` | Mueve los 6 ejes coordinados con curva en S | `DONE` (al completar el movimiento) |
| `M,i,ang` | Mueve un solo eje `i` (`0`–`5`) al ángulo `ang` | `DONE` |
| `SPD,ms` | Velocidad base en ms/grado (`2`–`80`) | `INFO,SPD,<ms>` |
| `HOME` / `PARK` | Va a postura vertical (`HOME`) o plegado de reposo (`PARK`) | `DONE` |
| `STOP` | Parada inmediata de emergencia | `INFO,STOP` |
| `REPORT,0\|1` | Activa/desactiva telemetría periódica `P,a0..a5` cada 100 ms | `P,a0,a1,a2,a3,a4,a5` |
| `CAL,i,off` / `GETCAL` | Guarda o lee offsets de calibración en EEPROM | `CAL,o0,o1,o2,o3,o4,o5` |
| `LIM,i,min,max` / `GETLIM` | Guarda o lee límites mecánicos en EEPROM | `LIM,min0,max0,...,min5,max5` |

### Regla de Oro de Sincronización (`DONE`)
Para ejecutar secuencias profesionales sin adivinar tiempos:
1. El ESP32 envía un movimiento (`A,...\n`).
2. Pasa al estado `ESPERANDO_DONE` con un **timeout de seguridad** (ej. `8000 ms`).
3. Cuando el Nano responde `DONE`, el ESP32 espera la pausa del paso (`delayMs`) y lanza el siguiente paso.
4. Si ocurre un *timeout* o se pierde el Bluetooth, el ESP32 aborta la rutina de forma segura y registra el error.

---

## 5. Hoja de Ruta por Fases

### Fase 1 — Validación del Enlace Maestro-Esclavo (MVP)
- **Objetivo:** Que el ESP32 se conecte automáticamente por Bluetooth al `HC-06` del brazo, envíe `PING` y reciba `OK,...`.
- **Entregable:** Sketch `firmware/ESP32_Master/ESP32_Master.ino` con:
  - `SerialBT.begin("ESP32_ArmMaster", true)` (modo maestro).
  - `SerialBT.setPin("1234", 4)` y conexión por dirección MAC.
  - Puente transparente `USB Serial (115200)` ↔ `Bluetooth (9600)` para probar comandos manuales desde el Monitor Serie del PC.
  - Reconexión automática cada `3 s` si el brazo se apaga y vuelve a encender.

### Fase 2 — Control Seguro y Máquina de Estados en el ESP32
- **Objetivo:** Añadir lógica de control robusta en el ESP32.
- **Entregables:**
  - Máquina de estados: `DESCONECTADO` → `CONECTANDO` → `LISTO` → `MOVIENDO` → `PAUSA` → `EMERGENCIA`.
  - Sincronización estricta por `DONE` + *timeout* de seguridad.
  - **LED de estado** (LED interno `GPIO2` del ESP32): parpadeo lento = buscando brazo, fijo = conectado, parpadeo rápido = ejecutando rutina o error.
  - **Botón físico de Parada de Emergencia** (opcional, ej. `GPIO0` / botón `BOOT` del ESP32) que manda `STOP` al instante.

### Fase 3 — Motor de Rutinas Autónomas (Sin PC)
- **Objetivo:** Que el brazo pueda ejecutar tareas completas (ej. *Pick & Place*, *Apilado*, *Saludo*) solo encendiendo el ESP32 y el brazo.
- **Entregables:**
  - Almacenamiento de rutinas en la memoria Flash del ESP32 (**LittleFS** en formato `.json`, compatible con el mismo JSON que ya exporta tu web `index.html`).
  - Cálculo opcional de **Cinemática Inversa (IK)** y generador de **Apilado/Desapilado** portado desde `web/kinematics.js` a C++ en el ESP32.
  - Arranque seguro automático (`STATUS` → `ARM`) y apagado seguro (`PARK` → `RELAX`).

### Fase 4 — Integración Wi-Fi / WebSocket con la Web App (`web/`)
- **Objetivo:** Conectar tu interfaz actual ([index.html](file:///C:/Users/ASUS/OneDrive/Escritorio/24G6%E8%88%B5%E6%9C%BA%E8%87%82%20(1)/24G6%E8%88%B5%E6%9C%BA%E8%87%82/web/index.html) + [servidor.py](file:///C:/Users/ASUS/OneDrive/Escritorio/24G6%E8%88%B5%E6%9C%BA%E8%87%82%20(1)/24G6%E8%88%B5%E6%9C%BA%E8%87%82/web/servidor.py)) al ESP32 por **Wi-Fi**, eliminando el cable USB y Web Serial del PC.
- **Entregables:**
  - Servidor WebSocket en el ESP32 (`ws://<IP-ESP32>:81` o API HTTP/WebSocket).
  - En `web/app.js`, añadir un tercer modo de transporte: **`Conectar por Wi-Fi (ESP32)`** que envíe exactamente las mismas líneas (`A,...`, `M,...`, `STOP`, `HOME`) por WebSocket al ESP32, y este las reenvíe por Bluetooth al Nano.
  - Mantener toda la visión por cámara (`DroidCam` + `vision.js`) y la IA (`ia_backend.py`) corriendo en el PC con baja latencia.

### Fase 5 — Expansión Física (Opcional)
- **Controles locales en el ESP32:** Joystick analógico 2 ejes + potenciómetro de pinza, botones de `HOME / RUN / STOP`, o pantalla OLED `I2C (SDA=21, SCL=22)` mostrando ángulos y estado Bluetooth.
- **Sensores inteligentes:** Sensor de presencia/contacto en la pinza o sensor ultrasónico/ToF conectado al ESP32 para confirmar si realmente sujetó una pieza antes de apilarla.

---

## 6. Estructura Base del Firmware Maestro (`ESP32_Master.ino`)

Referencia mínima de cómo opera el núcleo de Fase 1 en el ESP32 Dev Module:

```cpp
#include "BluetoothSerial.h"

BluetoothSerial SerialBT;

// Reemplazar con la dirección MAC real de tu módulo HC-05 / HC-06
uint8_t slaveMac[6] = { 0x98, 0xD3, 0x31, 0xF5, 0x12, 0x34 };
const char* slavePin = "1234";

bool btConnected = false;
unsigned long lastReconnectTry = 0;

bool connectToArm() {
  Serial.println("[ESP32] Conectando al brazo por Bluetooth...");
  SerialBT.setPin(slavePin, 4);
  if (SerialBT.connect(slaveMac)) {
    Serial.println("[ESP32] Conectado al Arduino Nano.");
    SerialBT.println("PING");
    return true;
  }
  Serial.println("[ESP32] No se pudo conectar. Reintentando...");
  return false;
}

void setup() {
  Serial.begin(115200);
  // true = modo Maestro Bluetooth Clásico
  if (!SerialBT.begin("ESP32_ArmMaster", true)) {
    Serial.println("[ERROR] No se pudo iniciar Bluetooth Maestro.");
    while (true) delay(1000);
  }
  btConnected = connectToArm();
}

void loop() {
  // Reconexión automática
  if (!SerialBT.connected()) {
    btConnected = false;
    if (millis() - lastReconnectTry > 3000) {
      lastReconnectTry = millis();
      btConnected = connectToArm();
    }
    return;
  }
  btConnected = true;

  // Reenviar comandos del PC (USB) -> Nano (Bluetooth)
  while (Serial.available()) {
    SerialBT.write(Serial.read());
  }

  // Reenviar respuestas del Nano (Bluetooth) -> PC (USB)
  while (SerialBT.available()) {
    Serial.write(SerialBT.read());
  }
}
```

---

## 7. Checklist de Validación y Seguridad

- [ ] **Confirmar chip ESP32:** Verificar que el módulo es **ESP32 clásico (WROOM-32)** con Bluetooth BR/EDR.
- [ ] **Validar MAC y PIN del HC-06:** Confirmar dirección MAC de 6 bytes y PIN (`1234` o `0000`).
- [ ] **Prueba en vacío (`STATUS` / `VER`):** Confirmar que el ESP32 recibe `VER,RobotArm24G6_v2.4` y `OK,...` sin mover ningún servo todavía.
- [ ] **Prueba de movimiento seguro:** Enviar `ARM` seguido de `HOME` con velocidad lenta (`SPD,25`) y confirmar recepción de `DONE`.
- [ ] **Prueba de emergencia (`STOP`):** Durante un movimiento lento, enviar `STOP` y verificar detención instantánea.
- [ ] **Prueba de pérdida de enlace:** Apagar el brazo con el ESP32 encendido, volver a encender el brazo y verificar reconexión automática limpia.
