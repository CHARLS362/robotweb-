# Retroalimentación de los servos — Brazo 24G6

Generado automáticamente por la web el 11/12/2026 16:08, a partir de `registros/eventos.jsonl`.
La web usa estos mismos datos como base para frenar: reduce la velocidad o rechaza los
movimientos que llevan a un servo a una zona donde ya falló.

> **Orden de los cables:** Base en D9, Hombro en D8, Codo en D7, Muñeca en D5, Giro de la pinza en D6, Pinza en D4 (desde 11/12/2026 11:06).
> Los 114 eventos anteriores se registraron con los cables en otro orden: cada botón movía otra pieza,
> así que se dejan fuera de este informe y del freno de la web (no dicen qué pieza sufrió de verdad).

**Periodo:** 11/12/2026 11:06 a 11/12/2026 16:08 · **14 eventos**

## Resumen por tipo

| Evento | Veces |
| :-- | --: |
| Autoajuste de velocidad de un motor | 5 |
| Un motor llegó a su tope | 4 |
| Se perdió la conexión | 2 |
| Calibración de velocidad y fuerza | 1 |
| Resumen de uso de una sesión | 1 |
| Diagnóstico de un motor que no responde | 1 |

## Servos que más sufren

| Servo | Eventos | Carga máx. | Zona con más problemas |
| :-- | --: | --: | :-- |
| B Hombro | 3 | — | 0–15° (2), 30–45° (1) |
| C Codo | 2 | — | 105–120° (1), 60–75° (1) |
| E Giro pinza | 2 | — | 75–90° (2) |
| F Pinza | 2 | — | 15–30° (1), 0–15° (1) |
| A Base | 1 | — | 180–195° (1) |

## Recomendaciones

1. El servo **B Hombro** carga el peso del brazo: evita tener el brazo estirado en horizontal mucho tiempo y deja el brazo en reposo (vertical o plegado) entre tareas.
2. Se cortó el Bluetooth: si coincide con caídas de voltaje, es la misma causa (la fuente).

## Diagnósticos de motores

| Fecha | Motor | Resultado |
| :-- | :-- | :-- |
| 11/12/2026 16:05 | E Giro pinza | Giro de la pinza: posible bloqueo (cae 326 mV a cualquier velocidad) |

## Autoajuste (lo que el brazo aprendió solo)

Con cada movimiento el Nano informa el voltaje mínimo (`DONE,<mV>`). Si cae mucho, ese motor pasa a ir más despacio; si varios movimientos seguidos salen limpios, recupera velocidad poco a poco.

| Motor | Velocidad segura | Movimientos | Más despacio | Más rápido |
| :-- | :-- | --: | --: | --: |
| A Base | normal (8 ms/°) | 74 | 5 | 0 |
| B Hombro | despacio (16 ms/°) | 31 | 2 | 3 |
| C Codo | despacio (17 ms/°) | 41 | 6 | 1 |
| D Muñeca | normal (10 ms/°) | 26 | 2 | 0 |
| E Giro pinza | rápido (7 ms/°) | 43 | 1 | 0 |
| F Pinza | normal (10 ms/°) | 48 | 4 | 1 |

Voltaje de referencia en reposo: **4.91 V**.

Últimos ajustes:

- 11/12/2026 16:07: B Hombro 18 → 16 ms/° (6 movimientos seguidos sin forzarse)
- 11/12/2026 16:07: C Codo 19 → 17 ms/° (6 movimientos seguidos sin forzarse)
- 11/12/2026 16:05: C Codo 14 → 19 ms/° (el voltaje cayó 307 mV)
- 11/12/2026 16:05: E Giro pinza 10 → 7 ms/° (el voltaje cae igual aunque vaya despacio)
- 11/12/2026 16:05: E Giro pinza 7 → 10 ms/° (el voltaje cayó 345 mV)
- 11/12/2026 16:04: F Pinza 7 → 10 ms/° (el voltaje cayó 348 mV)
- 11/12/2026 11:06: A Base 0 → 0 ms/° (nuevo orden de cables: aprendizaje reiniciado)
- 11/12/2026 11:01: F Pinza 33 → 30 ms/° (6 movimientos seguidos sin forzarse)

**Opinión de la IA:** El brazo está reduciendo su velocidad automáticamente en el hombro y el codo para evitar que el sistema se apague por falta de energía. Actualmente, el robot prioriza la estabilidad sobre la rapidez debido a que los motores comparten alimentación con el controlador. Se recomienda encarecidamente instalar una fuente de alimentación independiente para los servos para recuperar la agilidad original.

## Topes alcanzados

| Motor | Lado | Veces |
| :-- | :-- | --: |
| B Hombro | abajo (cerca de 0°) | 2 |
| F Pinza | abajo (cerca de 0°) | 1 |
| A Base | arriba (cerca de 180°) | 1 |

## Uso de cada motor

Sumando 1 resúmenes de sesión (5 minutos de uso).

| Motor | Movimientos | Grados recorridos | Frenados | Topes |
| :-- | --: | --: | --: | --: |
| A Base | 20 | 300° | 0 | 1 |
| B Hombro | 2 | 30° | 0 | 0 |
| C Codo | 2 | 30° | 0 | 0 |
| D Muñeca | 1 | 15° | 0 | 0 |
| F Pinza | 8 | 100° | 0 | 2 |

## Qué actualizar

### En la web

- Última calibración: orden de cables: Base en D9, Hombro en D8, Codo en D7, Muñeca en D5, Giro de la pinza en D6, Pinza en D4. La web ya aplica esas velocidades sola.

### En el Arduino Nano (firmware)

- El Nano (ATmega168) está al 99 % de memoria: las funciones nuevas deben ir en la web; en el firmware solo conviene cambiar constantes.

## Últimos 25 eventos

| Fecha | Evento | Servo | Valor | Detalle |
| :-- | :-- | :-- | --: | :-- |
| 11/12/2026 16:08 | Un motor llegó a su tope | B Hombro | 3 % | Hombro en su tope (3°) |
| 11/12/2026 16:08 | Un motor llegó a su tope | B Hombro | 3 % | Hombro en su tope (3°) |
| 11/12/2026 16:07 | Autoajuste de velocidad de un motor | B Hombro | 16 % | Hombro: 18 → 16 ms/° (6 movimientos seguidos sin forzarse) |
| 11/12/2026 16:07 | Autoajuste de velocidad de un motor | C Codo | 17 % | Codo: 19 → 17 ms/° (6 movimientos seguidos sin forzarse) |
| 11/12/2026 16:05 | Autoajuste de velocidad de un motor | C Codo | 19 % | Codo: 14 → 19 ms/° (el voltaje cayó 307 mV) |
| 11/12/2026 16:05 | Diagnóstico de un motor que no responde | E Giro pinza | 326 % | Giro de la pinza: posible bloqueo (cae 326 mV a cualquier velocidad) |
| 11/12/2026 16:05 | Autoajuste de velocidad de un motor | E Giro pinza | 10 % | Giro de la pinza: 7 → 10 ms/° (el voltaje cayó 345 mV) |
| 11/12/2026 16:05 | Resumen de uso de una sesión | — | — | brazo real (Bluetooth) |
| 11/12/2026 16:05 | Un motor llegó a su tope | A Base | 180 % | Base en su tope (180°) |
| 11/12/2026 16:04 | Un motor llegó a su tope | F Pinza | 10 % | Pinza en su tope (10°) |
| 11/12/2026 16:04 | Autoajuste de velocidad de un motor | F Pinza | 10 % | Pinza: 7 → 10 ms/° (el voltaje cayó 348 mV) |
| 11/12/2026 16:03 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 11/12/2026 15:57 | Se perdió la conexión | — | — | se cortó Bluetooth |
| 11/12/2026 11:06 | Calibración de velocidad y fuerza | — | — | orden de cables: Base en D9, Hombro en D8, Codo en D7, Muñeca en D5, Giro de la pinza en D6, Pinza en D4 |
