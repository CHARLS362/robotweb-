# RobotArm Pro v2 — Firmware y Estación de Control Web para el brazo 24G6

Firmware para el Arduino Nano y aplicación web para PC, adaptados a la geometría real del kit
24G6 / E-Robot (6 servos de 25 kg, placa de expansión Nano, HC-05/HC-06 y LM2596S).
La app Android original (`Robot_Arm.apk`) sigue funcionando con este firmware.

---

## 1. Cómo es este brazo (y por qué importa)

El manual (paso 6) pide **poner los 6 servos en 0°** antes de montar los brazos. En esa pose el
brazo queda **plegado en "C"** sobre la base (fotos 14, 16, 19 y 28):

```
          muñeca D ──────► pinza        ← muñeca apuntando hacia delante
             │
   antebrazo │  (servos C y D espalda con espalda)
             │
          codo C ◄────── hombro B       ← brazo grande horizontal hacia atrás
                          [ base A ]
```

- Al **subir** el ángulo, cada articulación se **despliega**.
- Con **B = C = D = 90°** el brazo queda **recto y vertical**: es la posición *Home*.
- Con **B = C = D = 0°** vuelve a la pose de montaje: es la posición *Plegar* (para guardarlo o apagarlo).

| Servo | Pin | Articulación | Notas |
| :---: | :---: | :--- | :--- |
| A | 4 | Base (giro) | 90° = frente |
| B | 5 | Hombro (brazo grande) | 0° horizontal atrás · 90° vertical · 180° horizontal delante |
| C | 6 | Codo | 0° antebrazo plegado · 90° recto |
| D | 7 | Muñeca (cabeceo) | 0° muñeca plegada · 90° recta |
| E | 8 | Giro de la pinza | |
| F | 9 | Pinza | límites 10°–130° por defecto |

Las medidas de los eslabones (L0–L3) son estimaciones a partir de las fotos. **Mídelas en tu brazo**
y guárdalas en *Calibración → Geometría*. Si al montar algún servo quedó en otro ángulo, ahí mismo
puedes indicar su ángulo de montaje o invertir su sentido. Usa **Probar: brazo vertical** para
comprobarlo: el brazo real debe quedar recto hacia arriba.

---

## 2. Cargar el firmware

1. **Retira el Nano de la placa de expansión** antes de conectarlo por USB (paso 28).
2. En Arduino IDE: *Herramientas → Gestionar bibliotecas* → instala **Servo** (de Arduino).
   Sin ella aparece el error `Servo.h: No such file or directory`.
3. Abre `firmware/RobotArm_Pro/RobotArm_Pro.ino`, elige **Placa: Arduino Nano** y el **Procesador**
   de tu Nano. **El Nano de este kit lleva un ATmega168** (comprobado: firma `1E 94 06`), así que elige
   **ATmega168**. Su bootloader va a 19200 baudios; con *ATmega328P* u *Old Bootloader* la carga falla
   con `not in sync: resp=0x00`. Si tienes otro Nano con ATmega328P, el mismo firmware también sirve.
   Elige el puerto (CH340, por ejemplo COM18) y pulsa **Subir**.
4. Vuelve a colocar el Nano en la placa de expansión.
5. En la web, al conectar, el monitor serie debe mostrar `READY,RobotArm24G6_v2.3`. Si dice `v2.0`,
   el Nano tiene la versión con los pines del Bluetooth al revés: vuelve a cargarlo.

> **Memoria del ATmega168:** tiene 14 KB de programa y 1 KB de RAM, la mitad que un 328P. El firmware
> ocupa el 95 % y deja unos 340 bytes de RAM libres; en las pruebas con el Nano real la pila nunca bajó
> de 93 bytes libres (comando `MEM`). Por eso no usa `atof()` ni `print(float)` y la app Android graba
> hasta **10 posiciones** (20 en un 328P). Si añades funciones al firmware, vigila `MEM`.

> **Primer arranque:** si la EEPROM no tiene una postura guardada, el firmware arranca en la
> **pose de montaje (0°)**, igual que el firmware de fábrica. Después recuerda la última postura en
> reposo y arranca en ella, sin el salto brusco a 90° de la versión anterior.

---

## 3. Usar la aplicación web

Haz **doble clic en `web/INICIAR_WEB.bat`** (o ejecuta `python servidor.py` en la carpeta `web`).
Se abre `http://localhost:8000` en el navegador; usa **Chrome o Edge**, que tienen *Web Serial*.
Abrir `index.html` directamente también funciona para mover el brazo, pero así la cámara DroidCam
no puede detectar colores (ver *Cámara del celular*).

- **Bluetooth (recomendado):** empareja el HC-05/06 en Windows (crea un puerto COM, PIN habitual
  `1234` o `0000`) y conéctalo a 9600 bps. Por Bluetooth no se envía telemetría continua, porque haría
  temblar los servos (ver §5). El gemelo simula el mismo movimiento que el firmware.
- **USB:** pulsa *Conectar* y elige el puerto del Nano. La web recibe la postura real 10 veces por
  segundo. **Cuidado:** el manual prohíbe alimentar por el USB del Nano cuando está montado en la
  placa. Enciende primero la fuente de 12 V y usa un cable USB sin la línea de 5 V (o un aislador
  USB); si no, los servos pueden tirar corriente del puerto del PC.
- **Sin brazo:** *Modo Simulación*. La simulación usa el mismo perfil de movimiento que el firmware,
  así que los tiempos coinciden con el brazo real.

Botones principales: **Home** (vertical) · **Plegar** (pose de montaje) · **STOP** (tecla Espacio).

Pestañas:
- **Articular:** un deslizador por eje y teclado (`Q/A`, `W/S`, `E/D`, `R/F`, `T/G`, `Y/H`).
- **Cartesiano:** mueve la punta de la pinza en mm. Si la inclinación pedida no es alcanzable, la
  ajusta unos grados y lo indica.
- **Calibración:** offsets (−20° a +20°, se aplican al soltar el deslizador), límites por eje y
  geometría. Todo se guarda en la EEPROM del Nano.
- **Secuencias:** cada paso espera a que el brazo **llegue de verdad** (aviso `DONE` del firmware)
  antes de contar la pausa.
- **Apilar:** genera rutinas de apilado. La altura segura por defecto es 80 mm, porque con la pinza
  hacia abajo este brazo no alcanza 120 mm a 15 cm de la base.
- **Cámara:** conexión con el celular, calibración de la mesa, color de la pieza y acciones (medir, ir
  encima, seguir, recoger y apilar).
- **Automático:** el brazo ordena la mesa solo (ver más abajo).

### Cámara del celular: los ojos del brazo

1. Abre la app **DroidCam** en el celular y **deja la pantalla encendida** (si se bloquea, DroidCam deja de enviar vídeo).
2. El celular y el PC tienen que estar en la **misma red Wi-Fi**.
3. Abre la web con `INICIAR_WEB.bat`. La cámara se conecta sola con la última IP usada
   (por defecto `192.168.100.56:4747`) y se ve en vivo arriba de la columna central, **Lo que ve el brazo**.
   El indicador muestra *En vivo, N fps*, *Reconectando…* o el motivo del fallo.
4. Si cambias de celular o de IP: pestaña **Cámara** → escribe IP y puerto → **Conectar**.

**Siempre conectada.** `servidor.py` mantiene una única conexión con DroidCam (la app solo admite una) y,
si se corta el Wi-Fi o el celular deja de responder, vuelve a conectar solo cada 1–5 s. Si recargas la
página, la conexión se reutiliza al instante. **Apagar** suelta la cámara para otros programas, y si no hay
ninguna página mirando durante 15 s también se suelta sola. Cierra DroidCam Client u OBS si los usas.

**Coloca el celular encima de la mesa, mirando hacia abajo.** Con la cámara inclinada, la cara lateral
de las piezas desplaza la medida.

### Qué ve y qué calcula

- **Varias piezas a la vez**, por color (rojo, verde, azul, amarillo y un color que le enseñes haciendo
  clic sobre una pieza). Cada pieza se separa como mancha propia.
- **Posición en mm** sobre la mesa mediante homografía (calibración con 4 esquinas de una hoja de 16 × 10 cm).
- **Tamaño y giro** de cada pieza con el rectángulo de área mínima que la contiene (funciona también con
  piezas cuadradas).
- **Medición precisa**: antes de actuar promedia 12 fotogramas, descarta valores sueltos y da la
  repetibilidad (±mm). Si la pieza se mueve o la imagen no es estable, no actúa.
- Sobre la imagen dibuja la rejilla de la mesa, la base, la punta de la pinza, la **zona de alcance** (anillo
  verde) y, durante el modo automático, dónde cerrarán las mordazas y el destino.

En la cámara simulada (con piezas de tamaño y giro conocidos) el error medido fue de menos de 0,5 mm en
posición y tamaño, y de menos de 2° en giro. Con la cámara real depende de la luz, del enfoque y de lo bien
que marques las esquinas.

### Modo automático (pestaña Automático)

Ciclo por pieza: **observar → analizar la mesa → medir → planificar el agarre → aproximar → agarrar →
trasladar → depositar → verificar**.

- **Clasificar por color** (cada color a su zona) o **apilar en una torre**.
- **Análisis del entorno**: solo cuenta piezas que aparecen en la mayoría de los fotogramas; ignora las
  que ya están en las zonas de destino; elige la más cercana a la pinza; busca un hueco libre en el destino.
- **Agarre de la pinza**: gira la muñeca (servo E) para cerrar a lo ancho de la pieza, abre lo justo
  (ancho + holgura) y cierra un poco por debajo del ancho (presión). Comprueba que las mordazas abiertas
  no golpean otra pieza; si estorba, prueba a agarrarla girada 90° o deja esa pieza para después.
- **Verificación**: después de dejar cada pieza vuelve a mirar. Si sigue en su sitio, mide otra vez y
  reintenta (2 veces por defecto). Si no la consigue, la salta y lo indica.
- **Parar** (o la barra espaciadora) detiene el modo automático en el acto.

Ajustes de la pinza (pestaña Automático → Pinza): ángulo de F con las mordazas cerradas y abiertas,
apertura máxima en mm, presión y holgura. Usa **Abrir a esa medida** y comprueba con una regla que la
separación real coincide. Si la pinza gira al revés de lo esperado, cambia *Sentido del giro E*.

### Protección de servos y eslabones

El modo automático no manda ninguna postura que pase estos límites (pestaña Automático → Protección):

| Límite | Por defecto | Por qué |
| :--- | :--- | :--- |
| Par sostenido de B, C y D | 55 % de 20 kg·cm | Calcula el par por el peso de eslabones, servos, pinza y pieza en cada postura |
| Margen con los topes | 3° | Un servo empujando contra su tope se calienta y consume la corriente máxima |
| Codo y muñeca sobre la mesa | ≥ 15 mm | Evita chocar con la mesa |
| Velocidad con pieza | ≥ 14 ms/° | Menos inercia en los eslabones y menos picos de corriente |
| Presión de la pinza | ≤ 6 mm bajo el ancho | El servo F no se queda bloqueado apretando |
| Descanso | 20 s cada 8 piezas | Con el brazo vertical, que es la postura de menor esfuerzo |

Si una postura no cumple, el planificador inclina la pinza unos grados y, si aun así no cumple, no
coge esa pieza y explica el motivo. Toda la trayectoria vertical se comprueba antes de empezar.

Debajo de la vista del brazo hay un medidor del **esfuerzo de los servos** B, C y D en vivo. Los pesos
son estimaciones del kit: si pesas los eslabones, escríbelos en la pestaña Automático.

**Zona de trabajo real.** Con las medidas por defecto y la pinza casi vertical, el brazo solo puede coger
piezas entre unos **13 y 18 cm de la base**. El anillo verde de la imagen la muestra. Fuera de ella, la
web dice "fuera de alcance". Si mides el brazo y corriges las medidas en *Calibración → Geometría*, la zona
se recalcula.

### Lo que no puede garantizar

- La exactitud final depende del hardware: los servos de hobby tienen holgura de 1–2° y no informan de
  su posición real; a 15 cm de la base, 1° de error en el hombro son unos 3 mm en la punta.
- Una sola cámara no mide alturas: la altura de las piezas se toma de *Altura pieza* (pestaña Apilar).
- La detección es por color: piezas del mismo color que la mesa o muy brillantes no se ven bien.

---

## 4. Protocolo serie (9600 bps, líneas terminadas en `\n`)

| Comando | Efecto / respuesta |
| :--- | :--- |
| `PING` · `STATUS` | `OK,a0,a1,a2,a3,a4,a5,ms_por_grado` |
| `VER` | `VER,RobotArm24G6_v2.3` |
| `A,a0,…,a5[,ms]` | Mueve los 6 ejes coordinados: todos llegan a la vez |
| `M,i,ang` | Mueve un eje |
| `SPD,ms` | Velocidad en ms por grado (2–80) |
| `HOME` · `PARK` · `STOP` | Vertical · plegar B/C/D a 0° · parada inmediata |
| `CAL,i,off` · `GETCAL` | Offset del servo i (EEPROM) → `CAL,o0,…,o5` |
| `LIM,i,min,max` · `GETLIM` · `LIMRESET` | Límites (EEPROM) → `LIM,min0,max0,…` |
| `REPORT,1` | Telemetría `P,a0,…,a5` cada 100 ms mientras se mueve |
| `MEM` | `MEM,n`: bytes de RAM que la pila nunca usó desde el arranque (diagnóstico) |
| Eventos | `READY,…` al arrancar · `DONE` al terminar un movimiento · `ERR,…` (`ERR,LARGO` si una línea pasa de 47 caracteres) |

La app Android usa bytes sueltos (16–27 mueven ejes, 0 detiene, 12/14/15/10 graban, reproducen,
pausan y reinician). El firmware los distingue del texto automáticamente.

---

## 5. Qué se corrigió respecto a la versión de Gemini

| Problema en la versión anterior | Solución |
| :--- | :--- |
| Al encender, saltaba a 90°/45° a toda velocidad desde la pose plegada: golpe mecánico y pico de corriente (reinicios del Nano por caída de tensión) | Arranca en la última postura guardada o en la pose de montaje, con los servos conectados uno a uno |
| Límites de B, C y D en 10°–170°: impedían volver a la pose de montaje (0°) | Límites 0°–180°, configurables y guardados en EEPROM |
| Cada eje se movía a velocidad fija por su cuenta: llegaban en momentos distintos y con arranques bruscos | Movimiento coordinado con aceleración y frenado suaves; cambiar el objetivo a mitad de camino no da tirones |
| Las secuencias calculaban mal el tiempo de llegada (la mitad del real): el siguiente paso empezaba antes de llegar | La web espera el `DONE` del firmware |
| La web no leía nada del Arduino (postura, offsets, límites) | Al conectar sincroniza postura, límites y offsets, y dibuja la postura real por USB |
| Respuestas enviadas siempre también por Bluetooth: SoftwareSerial bloquea interrupciones y hace temblar los servos | Responde solo por el canal que preguntó; nada de telemetría por Bluetooth |
| El deslizador de velocidad de la app Android metía basura en el lector de comandos | Se reconoce y ajusta la velocidad |
| `\r\n` del Monitor Serie borraba las posiciones grabadas (lo interpretaba como RESET) | Ignorado |
| Uso de `String`: fragmenta los 2 KB de RAM del Nano | Búferes fijos |
| La cinemática inversa solo probaba una solución y solo por delante | Prueba codo arriba/abajo y alcance por detrás de la base; elige la más cercana a la postura actual |
| Medidas del brazo fijas en el código | Editables desde la web |
| La cámara IP no funcionaba con DroidCam: el navegador bloqueaba la imagen o la lectura de colores | Conexión con DroidCam a través de `servidor.py`, con reconexión automática y vista en vivo |
| Detectaba una sola mancha de color, sin tamaño ni giro | Varias piezas a la vez con posición, tamaño y giro; medición promediada |
| No había modo automático ni cuidado del hardware | Modo automático con verificación y reintentos, agarre calculado y protección de servos |
| Bluetooth en RX=D3 / TX=D2: al revés del cableado del manual (TXD del módulo al pin 2), así que el Bluetooth no respondía | v2.1: RX=D2 / TX=D3, como en la foto 28 |
| El firmware no cabía en el Nano del kit, que lleva un **ATmega168** (14 KB / 1 KB RAM); la carga fallaba con `not in sync` | v2.2: cabe en el 168 con margen de RAM medido, sin `atof`/`print(float)`; las líneas demasiado largas se rechazan enteras (`ERR,LARGO`) en vez de ejecutar un trozo |
| Por Bluetooth las respuestas llegaban cortadas y el HC-06 se desconectaba (medido en el brazo real). `SoftwareSerial` apaga las interrupciones ~1 ms por carácter: los pulsos de los servos salían tarde, los servos de 25 kg pedían un pico de corriente y el riel de 5 V caía | v2.3: puerto Bluetooth propio (`BtUart.h`) en los mismos pines D2/D3: lee los flancos con la interrupción de D2 y envía cada bit con el Timer2, sin bloquear las interrupciones. Los pulsos de los servos quedan exactos |
| Interfaz oscura genérica | Modo claro basado en los materiales del kit (aluminio, servos rojos, placa azul), con la vista del brazo dibujada como un plano técnico |

---

## 6. Alimentación: recomendación importante

Cada servo de 25 kg puede consumir **2–3 A al arrancar o bloquearse**. El LM2596S del kit da
**unos 2 A sin disipador (3 A como máximo)**, así que con varios ejes moviéndose a la vez el
voltaje cae y el Nano se reinicia (en la web verás aparecer `READY` sin haberlo pedido).

- **Antes de conectar nada a su salida, regula el LM2596S a 5,0–5,2 V** con el multímetro (tornillo del
  potenciómetro azul). Puede venir de fábrica dando casi los 12 V de entrada. No pases de 5,5 V: ese
  riel también alimenta al Nano.
- Pon un **condensador de 1000–2200 µF y 10 V o más** entre `V` y `G` de la placa de expansión
  (respetando la polaridad): absorbe los picos de arranque de los servos.
- El movimiento suave del firmware v2 reduce mucho los picos, pero si notas reinicios o temblores:
  baja la velocidad o usa un regulador de **5–6 V y 8–10 A** (por ejemplo, XL4016 o un BEC de 10 A)
  para alimentar los servos.
- La fuente de entrada debe dar **12 V y al menos 3 A**.
- No dejes la pinza apretando un objeto durante mucho tiempo: un servo bloqueado consume la
  corriente máxima y se calienta.

## Modo simple (guiado por la cámara)

Es la vista por defecto. "Modo avanzado" (arriba a la derecha) vuelve a la interfaz completa.

1. **Cámara**: abre DroidCam en el celular; se conecta sola. Sin celular: "Probar sin celular (simulación)".
2. **Ubicar el brazo**: pon una pieza en la pinza y pulsa "Listo". El brazo la deja en 6 puntos libres de la mesa
   (antes de bajar comprueba con la cámara que no haya otra pieza debajo) y calcula dónde está respecto a la cámara.
   Se guarda; repítelo solo si mueves el celular. Para más precisión, deja libre la zona delante del brazo.
0. **Brazo**: se conecta solo a un puerto que ya autorizaste (USB primero, luego Bluetooth) y se
   reconecta si se corta el cable o el Bluetooth. Con el firmware v2.3 los servos arrancan **dormidos**:
   elige en qué postura está el brazo (la última guardada, la pose de montaje o tus ángulos) y se
   activan sin saltar. "Soltar servos" los deja sin fuerza.
3. **Tarea**: muestra cuántas piezas ve y de qué color.
   - **Apilar**: toca en la imagen dónde quieres la torre y pulsa "Empezar a apilar".
   - **Desapilar**: toca la torre, indica cuántas piezas tiene (desde arriba solo se ve la de encima),
     toca dónde dejarlas y pulsa "Empezar a desapilar".

"Parar" (o la tecla Espacio) detiene el brazo en cualquier momento. El código está en `operar.js`.

## Precisión aprendida (IA)

Cada vez que el brazo deja una pieza sobre la mesa, la cámara mide dónde quedó de verdad. Con esas medidas
`learn.js` ajusta un modelo del error en cada zona de la mesa (regresión por núcleo gaussiano) y corrige los
movimientos siguientes. En simulación, con un error mecánico fingido de 8,6 mm, el error bajó de 5–8 mm a ~1 mm
en dos rondas. El panel "Precisión aprendida" muestra cuántas medidas lleva y el error al principio y ahora;
se puede desactivar u olvidar. Al volver a ubicar el brazo, lo aprendido se borra (la cámara cambió).

## Firmware v2.3: arranque dormido y movimiento suave

- Al encender **no se manda pulso a ningún servo**: el brazo no salta aunque esté en otra postura.
  Se activan con el primer movimiento, con `ARM`, o desde la app tras confirmar la postura.
- `POSE,a0..a5`: indica la postura real del brazo con los servos dormidos (no mueve nada; responde `ERR,ACTIVO` si ya están activos).
- `ARM` / `RELAX`: activa los servos uno a uno / los suelta sin fuerza.
- `STATUS` añade un último campo: `1` servos activos, `0` dormidos. Al arrancar envía `INFO,SLEEP`.
- El perfil trapezoidal pasa por un filtro de 80 ms: arranques y frenadas en curva en S, sin tirones.
- **No conectes el USB con el Nano montado en la placa y los servos enchufados**: en esta placa el 5 V del
  Nano alimenta la línea de los servos y el USB no puede con ellos (comprobado: los servos intentan girar).

## Asistente con IA (Gemini u otro)

### Arquitectura: la web es el cerebro, el Nano ejecuta

```
 Tú (texto o voz) ──► Web (navegador) ──► servidor.py ──► Gemini / OpenAI / Groq / Ollama…
                         │   ▲                 (añade la clave; solo traduce)
                         │   └── herramientas que pide el modelo
                         │       (validadas con alcance, límites y protecciones)
                         ▼
               USB / Bluetooth ──► Arduino Nano ──► 6 servos
               (A, M, STOP, POSE, ARM…)
```

- **El modelo de IA solo propone** qué herramientas usar. La web comprueba cada una (alcance, postura segura,
  servos activos) y la ejecuta con el mismo código del modo automático. "Parar" o la tecla Espacio cortan
  también la conversación en curso.
- **El Nano no sabe nada de IA**: recibe las mismas órdenes de siempre.
- **La clave de API no llega nunca al navegador**: se guarda en `C:\Users\<tú>\.robotarm24g6\ia_config.json`,
  o se toma de la variable de entorno `GEMINI_API_KEY` (en este PC ya existe). Las rutas `/api/ia/*` solo
  aceptan peticiones de la propia web en este PC.

### Herramientas que puede usar la IA

`ver_estado`, `mover_a` (x, y, z), `mover_articulaciones`, `pinza`, `coger_y_dejar` (por color o posición,
en la mesa o encima de otra pieza), `apilar`, `desapilar`, `clasificar_por_color`, `postura` (recto,
plegado, observar), `velocidad`, `parar`, `soltar_servos`. Se definen en `ai.js` (`AI_TOOLS` y `runTool`):
para añadir una nueva, se añade en los dos sitios.

### Configurar

Panel del asistente → **Configurar IA**: proveedor (Gemini o cualquier API compatible con OpenAI), modelo
y clave. Con el modelo vacío, el servidor prueba a la vez los Gemini "flash" disponibles y se queda con el
que responde antes (en este PC: `gemini-3-flash-preview`; los 3.6–3.8 tardaban 10–60 s).

### Usar

Escribe o pulsa el micrófono y habla: «¿cuántas piezas ves?», «pon la roja encima de la verde»,
«apila todas delante», «desarma la torre y deja las piezas a la derecha», «más despacio», «para».
Probado con Gemini real en simulación: «pon la pieza roja encima de la verde» → mira la mesa, coge la
roja y la apila (unos 20 s con el movimiento).

## Salud del brazo: registro de esfuerzo y freno automático

En el Modo simple, la tarjeta **«Salud del brazo»** muestra un semáforo por motor: *Bien*, *Se esfuerza* o *Necesita descanso*.

- **Qué se mide.** Los servos no informan de su fuerza, así que se combina:
  - el esfuerzo estimado por el peso del brazo en cada postura (`protection.js`);
  - si la pinza está apretando;
  - un "cansancio" que sube cuando un motor sostiene carga mucho rato y baja cuando descansa.
- **Qué se registra** (`salud.js`):
  - caídas de voltaje en cada movimiento (firmware v2.4);
  - reinicios del Nano por falta de corriente;
  - cortes de Bluetooth;
  - órdenes fuera del recorrido de un servo;
  - piezas que quedan lejos de donde se ordenó (lo mide la cámara);
  - cada vez que el brazo se frenó.
- **Dónde se guarda.** `servidor.py` escribe cada evento en `web/registros/eventos.jsonl` (la base de datos). Con cada evento regenera **`web/registros/RETROALIMENTACION.md`**, que resume qué motor sufre, en qué ángulos y qué conviene cambiar. El botón «Ver informe» lo abre.
- **Cómo frena:**
  - Un motor con *Necesita descanso* no acepta movimientos que le den más trabajo; sí los que se lo quitan. «Dejar descansar» pone el brazo vertical, donde casi no hace fuerza.
  - Una postura que exige demasiado, o que choca con la mesa o los topes, no se ejecuta.
  - Si en una zona el brazo ya falló (reinicio o caída de voltaje), va más despacio la primera vez y no entra a partir de 3 fallos.
  - Si una tarea automática se frena, se cancela.
- **Firmware v2.4.** Añade el voltaje mínimo de cada movimiento (`DONE,mV`), el voltaje en `STATUS` y la causa del reinicio al arrancar (`INFO,RST,n`; el bit 4 es caída de voltaje). Además envía el arranque también por Bluetooth. Con la v2.3 todo lo demás funciona, pero sin medir el voltaje.

## Mover el brazo, calibración inteligente y la IA mirando la cámara

- **Mover el brazo** (Modo simple, debajo del paso 1). Un dibujo del brazo de lado y desde arriba sigue su postura real.
  - **Elegir una pieza:** se toca en el dibujo (A base, B hombro, C codo, D muñeca, E giro, F pinza) o con su botón.
  - **Moverla:** dos botones grandes dicen lo que hará: «Subir», «Hacia delante», «A la izquierda», «Abrir»… El sentido se deduce de la cinemática. Se elige cuánto mover cada vez: poco (1°), medio (5°) o mucho (15°).
  - **Lo que muestra en todo momento:** los grados de cada motor, y dónde está la punta de la pinza (mm delante, a un lado y de altura) con la apertura de la pinza.
- **Calibración inteligente** (`calibracion.js`, necesita el firmware v2.4):
  1. Cada motor se mueve 20° y vuelve, a velocidades cada vez mayores, y se mide el voltaje mínimo de cada prueba.
  2. Para cada motor queda la velocidad más rápida que no hace caer el voltaje, con un escalón de margen. También se mide el voltaje al sostener el brazo inclinado.
  3. La IA revisa las medidas, puede proponer ir más despacio (nunca más rápido) y lo explica en lenguaje sencillo.
  4. La web aplica esas velocidades a cualquier movimiento.
- **La IA mira la cámara.** El asistente tiene la herramienta `mirar_camara`: manda la imagen a Gemini (`/api/ia/analizar`) junto con las piezas detectadas y la posición del brazo.
  - Gemini describe obstáculos, objetos sin color, manos en la zona de trabajo y detecciones falsas.
  - Las posiciones exactas siguen saliendo de la detección por color y de la homografía de «Ubicar el brazo». Por eso la cámara puede estar aparte, a cierta distancia del brazo, y no hay que moverla después de ubicar.
- **Qué actualizar.** `RETROALIMENTACION.md` termina con la sección «Qué actualizar», que separa lo que hay que cambiar en la web y lo que hay que cambiar en el firmware del Nano según lo registrado.
