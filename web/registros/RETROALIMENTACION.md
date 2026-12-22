# Retroalimentación de los servos — Brazo 24G6

Generado automáticamente por la web el 15/12/2026 18:36, a partir de `registros/eventos.jsonl`.
La web usa estos mismos datos como base para frenar: reduce la velocidad o rechaza los
movimientos que llevan a un servo a una zona donde ya falló.

> **Orden de los cables:** Base en D9, Hombro en D8, Codo en D7, Muñeca en D5, Giro de la pinza en D6, Pinza en D4 (desde 11/12/2026 11:06).
> Los 114 eventos anteriores se registraron con los cables en otro orden: cada botón movía otra pieza,
> así que se dejan fuera de este informe y del freno de la web (no dicen qué pieza sufrió de verdad).

**Periodo:** 11/12/2026 11:06 a 15/12/2026 18:35 · **212 eventos**

## Resumen por tipo

| Evento | Veces |
| :-- | --: |
| Autoajuste de velocidad de un motor | 47 |
| Caída de voltaje durante un movimiento | 42 |
| Se perdió la conexión | 40 |
| Un motor llegó a su tope | 32 |
| Movimiento frenado por protección | 15 |
| Resumen de uso de una sesión | 14 |
| El Nano se reinició (caída de voltaje) | 8 |
| Diagnóstico de un motor que no responde | 7 |
| El brazo no confirmó un movimiento | 6 |
| Calibración de velocidad y fuerza | 1 |

## Servos que más sufren

| Servo | Eventos | Carga máx. | Zona con más problemas |
| :-- | --: | --: | :-- |
| B Hombro | 27 | 32 % | 0–15° (15), 15–30° (6) |
| C Codo | 16 | 7 % | 15–30° (6), 90–105° (3) |
| D Muñeca | 16 | 4 % | 0–15° (5), 45–60° (3) |
| E Giro pinza | 16 | — | 0–15° (5), 75–90° (4) |
| A Base | 15 | — | 0–15° (7), 180–195° (4) |
| F Pinza | 11 | — | 0–15° (5), 15–30° (4) |

## Caídas de voltaje y reinicios

- Voltaje más bajo medido: **4.38 V** (normal: 4,8–5,1 V).
- Reinicios del Nano: **8**. Cada uno es un pico de corriente que tumbó los 5 V.
- Últimas posturas donde ocurrió (A, B, C, D, E, F):
  - 11, 45, 40, 0, 0, 10
  - 11, 45, 45, 0, 0, 10
  - 11, 45, 50, 0, 0, 10
  - 11, 45, 55, 0, 0, 10
  - 11, 45, 60, 0, 0, 10

## Recomendaciones

1. La fuente no aguanta los picos: usa **12 V y 3 A o más**, pon un **condensador de 1000–2200 µF** entre V y G de la placa, o un regulador de 5–6 V y 8–10 A solo para los servos.
2. El servo **B Hombro** carga el peso del brazo: evita tener el brazo estirado en horizontal mucho tiempo y deja el brazo en reposo (vertical o plegado) entre tareas.
3. Se cortó el Bluetooth: si coincide con caídas de voltaje, es la misma causa (la fuente).

## Diagnósticos de motores

| Fecha | Motor | Resultado |
| :-- | :-- | :-- |
| 15/12/2026 18:33 | C Codo | Codo: posible bloqueo (cae 435 mV a cualquier velocidad) |
| 15/12/2026 17:58 | C Codo | Codo: posible bloqueo (cae 364 mV a cualquier velocidad) |
| 11/12/2026 17:46 | E Giro pinza | Giro de la pinza: posible bloqueo (cae 403 mV a cualquier velocidad) |
| 11/12/2026 17:25 | E Giro pinza | Giro de la pinza: posible bloqueo (cae 419 mV a cualquier velocidad) |
| 11/12/2026 16:11 | F Pinza | Pinza: posible bloqueo (cae 303 mV a cualquier velocidad) |
| 11/12/2026 16:11 | C Codo | Codo: posible bloqueo (cae 322 mV a cualquier velocidad) |
| 11/12/2026 16:05 | E Giro pinza | Giro de la pinza: posible bloqueo (cae 326 mV a cualquier velocidad) |

## Autoajuste (lo que el brazo aprendió solo)

Con cada movimiento el Nano informa el voltaje mínimo (`DONE,<mV>`). Si cae mucho, ese motor pasa a ir más despacio; si varios movimientos seguidos salen limpios, recupera velocidad poco a poco.

| Motor | Velocidad segura | Movimientos | Más despacio | Más rápido |
| :-- | :-- | --: | --: | --: |
| A Base | muy despacio (29 ms/°) | 116 | 8 | 4 |
| B Hombro | muy despacio (54 ms/°) | 65 | 7 | 5 |
| C Codo | muy despacio (32 ms/°) | 80 | 12 | 2 |
| D Muñeca | muy despacio (26 ms/°) | 76 | 6 | 5 |
| E Giro pinza | muy despacio (60 ms/°) | 87 | 9 | 0 |
| F Pinza | despacio (24 ms/°) | 72 | 8 | 1 |

Voltaje de referencia en reposo: **4.94 V**.

Últimos ajustes:

- 15/12/2026 18:33: C Codo 43 → 32 ms/° (el voltaje cae igual aunque vaya despacio)
- 15/12/2026 18:33: C Codo 32 → 43 ms/° (el voltaje cayó 435 mV)
- 15/12/2026 18:33: B Hombro 60 → 54 ms/° (6 movimientos seguidos sin forzarse)
- 15/12/2026 18:25: E Giro pinza 50 → 60 ms/° (el Nano se reinició o dejó de responder)
- 15/12/2026 18:25: F Pinza 18 → 24 ms/° (el voltaje cayó 447 mV)
- 15/12/2026 18:25: E Giro pinza 38 → 50 ms/° (el voltaje cayó 393 mV)
- 15/12/2026 18:24: C Codo 24 → 32 ms/° (el voltaje cayó 393 mV)
- 15/12/2026 18:24: A Base 32 → 29 ms/° (6 movimientos seguidos sin forzarse)

**Opinión de la IA:** El brazo está sufriendo micro-cortes de energía porque los motores demandan más potencia de la que la fuente puede entregar, provocando reinicios del sistema. Hemos ralentizado significativamente el hombro y la pinza para evitar que el robot se bloquee. Se recomienda no realizar movimientos bruscos y considerar una fuente de alimentación independiente para los motores.

## Topes alcanzados

| Motor | Lado | Veces |
| :-- | :-- | --: |
| B Hombro | abajo (cerca de 0°) | 7 |
| F Pinza | abajo (cerca de 0°) | 5 |
| A Base | abajo (cerca de 0°) | 5 |
| D Muñeca | abajo (cerca de 0°) | 5 |
| E Giro pinza | abajo (cerca de 0°) | 4 |
| A Base | arriba (cerca de 180°) | 3 |
| C Codo | abajo (cerca de 0°) | 2 |
| D Muñeca | arriba (cerca de 180°) | 1 |

## Movimientos sin confirmar

El Nano no respondió «DONE» a **6** movimientos. Suele ser el Bluetooth (cortes o datos perdidos) o un reinicio del Nano por falta de corriente.

## Uso de cada motor

Sumando 14 resúmenes de sesión (73 minutos de uso).

| Motor | Movimientos | Grados recorridos | Frenados | Topes |
| :-- | --: | --: | --: | --: |
| A Base | 64 | 1040° | 0 | 14 |
| B Hombro | 48 | 866° | 14 | 17 |
| C Codo | 69 | 1365° | 2 | 4 |
| D Muñeca | 61 | 936° | 1 | 15 |
| E Giro pinza | 62 | 1125° | 0 | 5 |
| F Pinza | 35 | 562° | 0 | 9 |

## Qué actualizar

### En la web

- La velocidad general debería quedar en 20 ms/° o más hasta mejorar la fuente.
- Se frenaron 12 movimientos por B Hombro: las tareas piden posturas al límite; acerca las piezas a la base o baja la altura segura.
- La pinza llega a su tope abajo (cerca de 0°) (5 veces): revisa en Modo avanzado los ángulos de pinza abierta y cerrada.
- Última calibración: orden de cables: Base en D9, Hombro en D8, Codo en D7, Muñeca en D5, Giro de la pinza en D6, Pinza en D4. La web ya aplica esas velocidades sola.

### En el Arduino Nano (firmware)

- Hubo 8 reinicios: en `RobotArm_Pro.ino` bajar `ACCEL_FACTOR` de 3.0 a 2.0 (arranques más suaves, menos pico de corriente) y subir `SMOOTH_TAU` de 0.08 a 0.12. Volver a grabar.
- El Bluetooth se cortó varias veces: si coincide con reinicios es la fuente; si no, acerca el PC y revisa que el HC-06 tenga los 5 V bien conectados.
- B Hombro llega a menudo a su tope abajo (cerca de 0°) (7 veces): seguramente el brazo del servo quedó montado girado un diente. Con el Nano en 90° (botón «Poner recto»), suelta el tornillo del brazo del servo y colócalo recto; así recupera recorrido útil por los dos lados.
- 6 movimientos sin confirmar: comprueba que el Nano tenga el firmware v2.3 o superior (responde DONE) y la alimentación del HC-06.
- El autoajuste tuvo que dejar B Hombro en 54 ms/°, E Giro pinza en 60 ms/°: la fuente no da la corriente que piden esos servos. Una fuente de 5–6 V y 8–10 A solo para los servos (con masa común con el Nano) les devolvería la velocidad.
- El Nano (ATmega168) está al 99 % de memoria: las funciones nuevas deben ir en la web; en el firmware solo conviene cambiar constantes.

## Últimos 25 eventos

| Fecha | Evento | Servo | Valor | Detalle |
| :-- | :-- | :-- | --: | :-- |
| 15/12/2026 18:35 | Resumen de uso de una sesión | — | — | sin brazo |
| 15/12/2026 18:34 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.52 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.54 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.52 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.50 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.50 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.50 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Diagnóstico de un motor que no responde | C Codo | 435 % | Codo: posible bloqueo (cae 435 mV a cualquier velocidad) |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.50 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Caída de voltaje durante un movimiento | — | 4.50 V | caída de voltaje al moverse |
| 15/12/2026 18:33 | Autoajuste de velocidad de un motor | C Codo | 43 % | Codo: 32 → 43 ms/° (el voltaje cayó 435 mV) |
| 15/12/2026 18:33 | Autoajuste de velocidad de un motor | B Hombro | 54 % | Hombro: 60 → 54 ms/° (6 movimientos seguidos sin forzarse) |
| 15/12/2026 18:32 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:30 | Resumen de uso de una sesión | — | — | sin brazo |
| 15/12/2026 18:29 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:29 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:28 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:27 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:27 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:26 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:26 | El Nano se reinició (caída de voltaje) | — | 4.49 V | el Nano se reinició por caída de voltaje |
| 15/12/2026 18:26 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 15/12/2026 18:25 | El brazo no confirmó un movimiento | — | 4833 % | sin DONE tras 12667 ms (Bluetooth) |
| 15/12/2026 18:25 | Autoajuste de velocidad de un motor | E Giro pinza | 60 % | Giro de la pinza: 50 → 60 ms/° (el Nano se reinició o dejó de responder) |
