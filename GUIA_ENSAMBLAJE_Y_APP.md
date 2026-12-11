# Guía Completa de Ensamblaje, Cableado y Uso de la App — Brazo Robótico de 6 Ejes (24G6 / E-Robot)

Esta guía reúne, traduce y corrige las indicaciones de las 30 imágenes de montaje (`0.jpg` – `29.jpg`) y el funcionamiento real extraído de la aplicación **`Robot_Arm.apk`** (*AS Controller*).

---

## ⚠️ Advertencias Críticas antes de Empezar

1. **Alimentación (Peligro de dañar la placa):**
   - **NUNCA** conectes la fuente de alimentación al **conector barril negro (DC Jack) de la placa de expansión del Arduino Nano**. Hacerlo quemará los componentes reguladores de voltaje de la placa base.
   - La alimentación (**DC 6–12 V**) debe entrar únicamente por el **conector hembra instalado en el chasis** (Paso 1), pasar por el **módulo reductor DC-DC LM2596S** (que la convierte a **5 V** estables), y desde ahí alimentar los pines **`V` (+)** y **`G` (-)** de la placa de expansión.
2. **Regula el LM2596S ANTES de conectar servos y Nano:**
   - Su salida se ajusta con el tornillo del potenciómetro azul y puede venir de fábrica con casi el mismo voltaje de la entrada (hasta 12 V), lo que quema servos y Nano.
   - Con la fuente conectada y **nada conectado a la salida**, mide `OUT+` / `OUT-` con un multímetro y gira el tornillo hasta **5,0–5,2 V**. No pases de 5,5 V: ese mismo riel `V` alimenta al Nano.
3. **USB del Nano (Programación y control desde el PC):**
   - El manual prohíbe alimentar por el conector barril de la placa **y por el USB del Nano** cuando está montado. Para cargar el código, **retira el Nano de la placa de expansión** (Paso 28).
   - Para controlar el brazo desde el PC lo más seguro es **Bluetooth** (emparejado en Windows como puerto COM). Si usas USB con el Nano montado, enciende primero la fuente de 12 V y usa un cable USB sin la línea de 5 V (o un aislador USB); si no, los servos pueden tirar corriente del puerto del PC.
4. **Puesta a cero de los servos (Paso 6):**
   - Antes de atornillar los discos metálicos o brazos a los servos, conecta los 6 servos a los pines **4 al 9**, energiza con **5 V** (desde la salida del LM2596S) y asegúrate de que todos los ejes estén en su **posición cero / ángulo inicial**.
5. **Errata corregida en la Imagen `04.jpg`:**
   - En la foto inferior derecha de `04.jpg`, las flechas están intercambiadas: los **3 tornillos grandes `M5×25`** van en las 3 columnas de acero `M5×25`, y los **2 tornillos pequeños `M3×6`** van en los 2 postes de cobre `M3×11`.

---

## 1. Lista de Materiales y Tornillería (`0.jpg`)

### Electrónica y cables
| Componente | Cantidad | Notas |
| :--- | :---: | :--- |
| Placa Arduino Nano (`NANO主板`) | 1 | Clon con **ATmega168** y USB CH340. En Arduino IDE: Procesador **ATmega168**. Retirar de la expansión antes de programar por USB |
| Placa de expansión Nano (`NANO扩展板`) | 1 | Con regletas `S / V / G` |
| Módulo Bluetooth (`蓝牙模块`) | 1 | 4 pines: `VCC`, `GND`, `TXD`, `RXD` (SPP). Lógica a 3,3 V |
| Servomotores digitales 25 kg 180° (`舵机`) | 6 | PWM 0.5–2.5 ms, DC 4.8–6.2 V (etiquetados A–F) |
| Módulo reductor DC-DC 5V LM2596S (`5V降压模块`) | 1 | Entrada DC 6–12 V → Salida ajustable: **regúlala a 5,0–5,2 V**. Unos 2 A continuos (3 A máx.) |
| Conector hembra de alimentación DC (`圆口电源母头`) | 1 | Se monta en la base metálica |
| Cables Dupont (`杜邦线`) | 4 | Para conectar el módulo Bluetooth |
| Cable doble (`2导线`) | 10 cm | Blanco/gris (conector DC → entrada LM2596S) |
| Cable 2P con conector blanco (`2P线`) | 1 | Rojo/negro (salida 5V LM2596S → placa expansión) |
| Tubo termorretráctil (`热缩管`) | 2 cm | Se corta en 2 tramos para aislar soldaduras |

### Piezas mecánicas, rodamientos y tornillería
- **Discos de servo metálicos (`金属舵盘`):** 4
- **Rodamientos `M4×12` (`M4X12轴承`):** 3
- **Separadores plásticos negros:** `M3×2` (12), `M3×4` (4), `M3×8` (4), `M5×15` (3)
- **Columnas / Postes:** Acero `M5×25` (3), Cobre/latón `M3×11` (6)
- **Tuercas:** `M3` estándar (22), `M3` autoblocante / antideslizante (`防滑螺母`, 2)
- **Arandelas (`垫片`):** `M3×8` (8), `M4×8` (3)
- **Tornillos:**
  - `M2.5×5` autorroscantes: 8
  - `M3×5` cabeza plana: 8
  - `M3×6`: 23 | `M3×8`: 12 | `M3×10`: 4 | `M3×12`: 8 | `M3×16`: 4
  - `M4×6`: 20 | `M4×8`: 3
  - `M5×8`: 3 | `M5×25`: 3

---

## 2. Montaje Paso a Paso (`01.jpg` – `29.jpg`)

### Fase A: Base, Alimentación y Electrónica (`01.jpg` – `06.jpg`)
1. **Paso 1 (`01.jpg`):** Inserta el **conector hembra DC** en el orificio lateral de la base de aluminio y fíjalo con su tuerca hexagonal.
2. **Paso 2 (`02.jpg`):** Soldadura de alimentación en el módulo **LM2596S**:
   - En el conector DC hembra: **patilla larga = Negativo (-)**, **patilla corta = Positivo (+)**.
   - Coloca los **2 tramos de tubo termorretráctil** en el cable doble de 10 cm, suelda al conector DC y luego a la entrada **`IN+` / `IN-`** del módulo LM2596S (DC 6–12 V).
   - Suelda el **cable 2P** (conector blanco) a la salida **`OUT+` (rojo)** y **`OUT-` (negro)** del LM2596S (5 V).
3. **Paso 3 (`03.jpg`):** Fija el módulo **LM2596S** al lateral de la base de aluminio usando **2 tornillos `M3×16`**, **2 separadores `M3×8`** (entre la pared metálica y la placa), **2 separadores `M3×2`** (detrás de la placa) y **2 tuercas `M3`**.
4. **Paso 4 (`04.jpg`):** Instala los pilares bajo la base de aluminio:
   - Coloca **3 separadores `M5×15`** + **3 columnas de acero `M5×25`** fijándolos desde arriba con **3 tornillos `M5×25`**. *(Corrección: en la imagen original las flechas de `M5×25` y `M3×6` están intercambiadas).*
   - Coloca **2 postes de cobre `M3×11`** fijándolos desde arriba con **2 tornillos `M3×6`**.
5. **Paso 5 (`05.jpg`):** Inserta el **Arduino Nano** sobre la **placa de expansión** y fíjala a la base inferior negra usando **4 tornillos `M3×8`**, **4 separadores `M3×2`** y **4 tuercas `M3`** por debajo.
6. **Paso 6 (`06.jpg` — Calibración inicial):**
   - Conecta la salida 5V del LM2596S (cable 2P) a los pines `V` (+) y `G` (-) de la placa de expansión.
   - Conecta los **6 servos (A–F)** en los pines digitales **4, 5, 6, 7, 8 y 9** respectivamente (marrón/negro a `G`, rojo a `V`, naranja a `S`).
   - Alimenta con **DC 6–12 V** por el conector del chasis (que entrega **5 V** tras el LM2596S) para que los **6 servos regresen a su ángulo cero**.
   - **Cero significa 0°** (el extremo del recorrido del servo), no 90°. Lo hace el firmware de fábrica del Nano y también el firmware v2 (`firmware/RobotArm_Pro`) en su primer arranque. Todo lo que sigue (pasos 14, 16 y 19) monta los brazos en esa posición, y el brazo queda **plegado en "C"**: brazo grande horizontal hacia atrás, antebrazo hacia arriba y muñeca hacia delante (foto de `28.jpg`).
   - Si al montar tenías cargado otro firmware que pone los servos a 90°, tu brazo tiene otra referencia. Desmonta los discos y repite este paso con el firmware v2, o indica el ángulo de montaje en la web (*Calibración → Geometría*).

### Fase B: Plataforma Giratoria de la Base (`07.jpg` – `12.jpg`)
7. **Paso 7 (`07.jpg`):** Une el soporte en U al disco plano con **3 tornillos `M3×8`** y **3 tuercas `M3`**.
8. **Paso 8 (`08.jpg`):** Fija el disco plástico negro (incluido en la bolsa del servo) al segundo disco metálico plano usando **4 tornillos autorroscantes `M2.5×5`**.
9. **Paso 9 (`09.jpg`):** Coloca el **rodamiento grande** entre los dos conjuntos anteriores y únelos usando **3 tornillos `M3×12`** y **3 tuercas `M3`**.
10. **Paso 10 (`10.jpg`):** Coloca el anillo metálico de retención sobre la base de aluminio y fija todo el conjunto giratorio con **4 tornillos `M3×12`** y **4 tuercas `M3`**.
11. **Paso 11 (`11.jpg`):** Fija la placa soporte lateral al **Servo A** con **4 tornillos `M4×6`** y atorníllala a los postes de cobre `M3×11` de la base con **2 tornillos `M3×6`**.
12. **Paso 12 (`12.jpg`):** Monta el **Servo B** en el soporte en U de la plataforma giratoria usando **4 tornillos `M4×6`**.

### Fase C: Brazo Grande, Antebrazo y Muñeca (`13.jpg` – `19.jpg`)
13. **Paso 13 (`13.jpg`):** Instala **2 discos de servo metálicos** en los extremos de la pieza larga del brazo usando **8 tornillos de cabeza plana `M3×5`** (4 por disco).
14. **Paso 14 (`14.jpg`):** Monta el brazo en el **Servo B** respetando el **ángulo mostrado en el diagrama**:
    - En el eje del servo: **1 tornillo `M3×6`**.
    - En el lado opuesto (pivote): conjunto de **1 tornillo `M4×8` + 1 rodamiento `M4×12` + 1 arandela `M4×8`**.
15. **Paso 15 (`15.jpg`):** Instala los **Servos C y D** espalda con espalda dentro del soporte rectangular del antebrazo usando **8 tornillos `M4×6`**.
16. **Paso 16 (`16.jpg`):** Une el antebrazo al brazo anterior respetando el **ángulo del diagrama**:
    - Lado del eje del servo: **1 tornillo `M3×6`**.
    - Lado opuesto: **1 tornillo `M4×8` + 1 rodamiento `M4×12` + 1 arandela `M4×8`**.
17. **Paso 17 (`17.jpg`):** Monta el **Servo E** en el soporte en U de la muñeca con **4 tornillos `M4×6`**.
18. **Paso 18 (`18.jpg`):** Fija **1 disco metálico de servo** en el brazo de dicho soporte con **4 tornillos `M3×6`**.
19. **Paso 19 (`19.jpg`):** Une el conjunto de la muñeca al **Servo D** respetando el **ángulo del diagrama**:
    - Lado del eje del servo: **1 tornillo `M3×6`**.
    - Lado opuesto: **1 tornillo `M4×8` + 1 rodamiento `M4×12` + 1 arandela `M4×8`**.

### Fase D: Pinza / Garra (`20.jpg` – `26.jpg`)
20. **Paso 20 (`20.jpg`):** En el soporte curvo de la pinza:
    - Fija **1 disco metálico de servo** con **4 tornillos `M3×6`**.
    - Coloca el eje pasante con **1 tornillo `M3×12`** y **1 tuerca autoblocante `M3`**.
21. **Paso 21 (`21.jpg`):** Atornilla **4 postes de cobre `M3×11`** al soporte curvo usando **4 tornillos `M3×6`**.
22. **Paso 22 (`22.jpg`):** Arma la primera mordaza (engranaje + 2 garras) usando **1 tornillo `M3×16`**, **2 separadores `M3×4`** y **1 tuerca `M3`**.
23. **Paso 23 (`23.jpg`):** Monta esta mordaza en el tornillo pasante `M3×12` del paso 20 y asegúrala con **1 tuerca autoblocante `M3`** (sin apretar en exceso para que gire libremente).
24. **Paso 24 (`24.jpg`):** Fija todo el conjunto de la pinza al eje del **Servo E** con **1 tornillo `M3×6`**.
25. **Paso 25 (`25.jpg`):** Monta el **Servo F** en los postes de cobre `M3×11` usando **4 tornillos `M3×8`** y **8 arandelas `M3×8`** (2 arandelas por tornillo, repartidas arriba y abajo de la oreja del servo según la foto).
26. **Paso 26 (`26.jpg`):** Arma la segunda mordaza:
    - Une el disco plástico negro del servo al engranaje con **4 tornillos autorroscantes `M2.5×5`**.
    - Une las 2 garras con **1 tornillo `M3×16`**, **2 separadores `M3×4`** y **1 tuerca `M3`**.
    - Encaja los engranajes de ambas mordazas y fija esta segunda mordaza al eje del **Servo F** con **1 tornillo `M3×6`**.

### Fase E: Bluetooth, Cableado Final y Cierre (`27.jpg` – `29.jpg`)
27. **Paso 27 (`27.jpg`):** Coloca el **módulo Bluetooth** en su soporte negro y fíjalo a la placa base inferior con **4 tornillos `M3×10`** y **4 tuercas `M3`**.
28. **Paso 28 (`28.jpg` — Cableado completo):**
    - **Módulo Bluetooth → Placa de expansión** (según el diagrama de `28.jpg`):
      - `VCC` → `V` (5V) — en el diagrama este cable es **negro**
      - `GND` → `G` (GND) — en el diagrama este cable es **rojo**. Guíate por la letra del pin, no por el color.
      - `TXD` → Pin **`2`** (el Nano recibe por D2)
      - `RXD` → Pin **`3`** (el Nano transmite por D3)
      - Opcional: el `RXD` del módulo trabaja a 3,3 V y el Nano envía 5 V. Suele funcionar directo, como en el kit; un divisor de 1 kΩ (en serie desde el pin 3) y 2 kΩ (a GND) lo protege.
      - El firmware v2.1 y posteriores ya usan estos pines. La v2.0 y la versión anterior los tenían al revés y el Bluetooth no respondía.
    - **Servos → Placa de expansión:**
      - **Servo A** (Base) → Pin **`4`**
      - **Servo B** (Brazo grande / Hombro) → Pin **`5`**
      - **Servo C** (Brazo medio / Codo) → Pin **`6`**
      - **Servo D** (Antebrazo) → Pin **`7`**
      - **Servo E** (Muñeca) → Pin **`8`**
      - **Servo F** (Pinza) → Pin **`9`**
29. **Paso 29 (`29.jpg`):** Une la placa base inferior (con la electrónica) a las 3 columnas de acero `M5×25` del chasis superior usando **3 tornillos `M5×8`**.

---

## 3. Guía de la Aplicación Android (`Robot_Arm.apk` — *AS Controller*)

La aplicación fue desarrollada en MIT App Inventor por **Red Sun Global (E-Robot)** para controlar brazos robóticos de 6 ejes vía **Bluetooth Clásico (SPP)**.

### Conexión Bluetooth
1. En tu teléfono Android, activa el Bluetooth y **empareja** primero el módulo Bluetooth del brazo (por ejemplo, `HC-05` o `HC-06`, PIN habitual `1234` o `0000`).
2. Abre la app **AS Controller**.
3. Pulsa **Connect** (en la sección *Bluetooth*) y selecciona tu módulo de la lista.
   - El estado cambiará de `Not Connected` a `Connected`.
   - Para desconectar, pulsa **Disconnect**.

### Controles de los 6 Ejes y Protocolo
Cada botón envía un número de **1 byte** mientras se mantiene pulsado (`TouchDown`) y envía **`0`** al soltarlo (`TouchUp`):

| Articulación | Servo / Pin | Botón en App (Izq / -) | Byte | Botón en App (Der / +) | Byte |
| :--- | :---: | :--- | :---: | :--- | :---: |
| **Base (Rotación)** | Servo A (Pin 4) | `左旋` / `L` | `16` | `右旋` / `R` | `17` |
| **Brazo grande (Hombro)** | Servo B (Pin 5) | `大臂 -` / `Big Arm -` | `19` | `大臂 +` / `Big Arm +` | `18` |
| **Brazo medio (Codo)** | Servo C (Pin 6) | `中臂 -` / `Middle Arm -` | `20` | `中臂 +` / `Middle Arm +` | `21` |
| **Antebrazo** | Servo D (Pin 7) | `小臂 -` / `Forearm -` | `23` | `小臂 +` / `Forearm +` | `22` |
| **Muñeca (Giro pinza)** | Servo E (Pin 8) | `右侧` / `R side −▶` | `24` | `左侧` / `L side ◀ +` | `25` |
| **Pinza (Garra)** | Servo F (Pin 9) | `夹持器夹紧` / `Gripper clamping` | `26` | `夹持器张开` / `Gripper open` | `27` |

### Velocidad y Grabación de Movimientos
- **Control de velocidad (`Speed control`):** Deslizador con rango de `100` a `350` (valor inicial `175`). Al moverlo envía `round(350 - posición)` para ajustar la rapidez de respuesta de los servos.
- **Guardar posición (`SAVE`):** Ajusta los servos a la postura deseada y pulsa **SAVE** (envía el byte `12`) para guardar el paso. El contador `Positions saved` aumentará en 1.
- **Ejecutar / Pausar (`RUN` / `PAUSE`):** Pulsa **RUN** (envía `14`, el botón cambia a `PAUSE`) para reproducir en bucle las posiciones guardadas. Pulsa **PAUSE** (envía `15`) para detenerlo. *(Nota: el diálogo de ayuda interno de la app tiene una errata donde dice `"EUN"` en lugar de `"RUN"`).*
- **Reiniciar (`RESET`):** Envía el byte `10` y borra el contador a `0`. **Importante:** tras usar `PAUSE`, debes pulsar **`RESET`** antes de volver a mover manualmente los botones de los servos.
- **Otros botones:** `ABOUT` muestra la información de Red Sun Global / E-Robot; `ESC` cierra la aplicación.
- **Cuidado con el deslizador de velocidad al máximo:** la app envía `350 − posición`. Por encima del ~88 % del recorrido, ese valor coincide con los códigos de los botones (por ejemplo, `16` = girar la base o `10` = RESET), así que puede mover un eje o borrar lo grabado. Es un fallo de diseño de la app: deja el deslizador por debajo de ese punto.

---

## 4. Firmware v2 y alimentación

- El firmware recomendado está en `firmware/RobotArm_Pro` y su manual en `web/README_WEB_Y_FIRMWARE.md`.
- **Para cargarlo:** saca el Nano de la placa y en Arduino IDE elige **Placa: Arduino Nano**, **Procesador: ATmega168** y el puerto del CH340. El Nano de este kit lleva un ATmega168 (bootloader a 19200 baudios); con *ATmega328P* u *Old Bootloader* falla con `not in sync`. Es compatible con esta app, con la web para PC y con el Monitor Serie de Arduino.
- **Antes de apagar**, pulsa *Plegar* en la web (o envía `PARK`): el brazo vuelve a la pose de montaje y arranca suave la próxima vez.
- **Alimentación:** los 6 servos de 25 kg pueden pedir 2–3 A cada uno al arrancar o al hacer fuerza, más de lo que da el LM2596S (unos 2 A sin disipador). Si el Nano se reinicia (en la web aparece `READY` sin pedirlo) o los servos tiemblan con varios ejes en marcha:
  - usa una fuente de **12 V y al menos 3 A**;
  - pon un **condensador electrolítico de 1000–2200 µF y 10 V o más** entre `V` (+) y `G` (−) de la placa, respetando la polaridad;
  - baja la velocidad, o usa un regulador de 5–6 V y 8–10 A (XL4016 o un BEC) solo para los servos.
  Detalles en el README, §6.
- **Masa común:** fuente, LM2596S, placa, Nano y Bluetooth deben compartir GND (con el cableado del kit ya es así). Tenlo en cuenta si añades otra fuente.
