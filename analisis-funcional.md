# Hourlog: análisis funcional

Extensión de VS Code para registrar horas de trabajo, propias y de agentes de IA, en un CSV por persona.

- **Versión analizada:** 0.2.1 (6 commits, de `317c424` a `ab6506f`).
- **Fecha:** 2026-12-18.
- **Origen:** nace de la necesidad de registrar horas en un proyecto de la asignatura (ver el [anexo A](#anexo-a-contexto-de-la-asignatura)), pero la herramienta es independiente y reutilizable: no usa vocabulario propio de ese proyecto.

## 1. Introducción

### 1.1 Propósito

Registrar el tiempo dedicado a un proyecto desde el propio editor, incluyendo el que se trabaja con agentes de IA, sin cuentas ni servicios externos. Los datos quedan en archivos CSV dentro del repositorio, legibles con cualquier herramienta y versionables con Git.

### 1.2 Alcance

Incluye: cronómetro, entradas manuales, registro por agentes mediante una CLI, revisión de las propuestas de los agentes, edición y borrado de entradas, gestión de categorías, panel lateral con últimas entradas y estadísticas, informe en Markdown y configuración del proyecto para agentes.

No incluye: sincronización con Clockify, Toggl u otros servicios; facturación o tarifas; informes por rango de fechas; servidor MCP (ver [pendientes](#9-limitaciones-conocidas-y-pendiente)).

### 1.3 Actores

| Actor | Descripción |
| --- | --- |
| **Persona** | Usuario de VS Code que registra su tiempo y revisa lo que proponen los agentes. |
| **Agente de IA** | Programa que trabaja con la persona (Claude Code, Codex, Copilot, etc.) y registra entradas ejecutando la CLI. Solo puede **proponer**. |
| **Revisor** | Quien lee el informe. Es la persona misma o un tercero (por ejemplo, un profesor). |

### 1.4 Glosario

| Término | Significado |
| --- | --- |
| **Entrada** | Una fila del CSV: un periodo de trabajo. |
| **Propuesta** | Entrada creada por un agente (`status = proposed`). No cuenta hasta que la persona la confirma. |
| **Confirmada** | Entrada que cuenta en el informe y las estadísticas (`status = confirmed`). |
| **Cronómetro** | Temporizador cuya hora de inicio se guarda en `.hourlog/timer.json`. |
| **Bloque de instrucciones** | Texto delimitado por `<!-- hourlog:start -->` y `<!-- hourlog:end -->` que se escribe en `AGENTS.md` o `CLAUDE.md` para enseñar al agente a usar la CLI. |

## 2. Contexto y decisión

### 2.1 Por qué no basta con Clockify o Toggl

Ambas herramientas son cronómetros manuales (con ayudas como el aviso de inactividad). En un flujo de trabajo en el que gran parte del tiempo transcurre en sesiones con agentes, es fácil olvidar el inicio y la parada, y el registro queda con huecos.

Enfoques valorados:

- **A. Registro manual con Clockify:** es lo que recomienda el enunciado de la asignatura y cubre lo que no deja rastro (reuniones, lectura, revisiones), pero tiene la fricción descrita.
- **B. Reconstruir desde commits, `tasks.md` y sesiones de agente:** no exige esfuerzo diario, pero mide actividad y no dedicación, y no ve reuniones ni lectura.
- **C. Híbrido.**

**Decisión del equipo:** registro propio en CSV, escrito por las personas (con la extensión) y por los agentes. El enunciado recomienda una herramienta pero no la impone; conviene confirmar con el profesor que un método propio bien justificado es válido.

### 2.2 Riesgos y cómo los cubre el diseño

| Riesgo | Mitigación |
| --- | --- |
| El agente no mide bien el tiempo humano (no sabe cuándo te fuiste). | El cronómetro lo inicia la persona y `hourlog stop` toma de él los minutos exactos (RF-12). `add` queda para estimaciones. |
| Un registro escrito por el agente es menos creíble. | El agente solo propone; la persona confirma (RN-01, RN-02). La columna `with_agent` documenta la atribución. |
| Un CSV compartido da conflictos de fusión en Git. | Un archivo por persona (RN-06). |
| Olvidar el cronómetro. | El cronómetro sobrevive a cerrar el editor (RF-04) y se puede iniciar con retraso (RF-02). Además existe la entrada manual con fecha (RF-17). |

## 3. Modelo de datos

### 3.1 El CSV de entradas

Un archivo por persona, por defecto `hourlog/entries/<persona>.csv`. Formato RFC 4180, UTF-8, separado por comas.

| Columna | Oblig. | Descripción y validación |
| --- | --- | --- |
| `date` | sí | `AAAA-MM-DD`. Debe ser una fecha real del calendario (se rechaza `2026-02-31`). |
| `minutes` | sí | Entero de 1 a 1440. Es el dato que importa. |
| `start`, `end` | no | `HH:MM`. Se rellenan solas con el cronómetro. |
| `title` | sí | Resumen corto. No puede estar vacío. |
| `description` | sí | Qué se hizo. No puede estar vacía. |
| `reference` | no | Texto libre: issue, ticket, URL. Sirve para agrupar en el informe sin acoplarse a una metodología. |
| `category` | sí | Debe ser una de las categorías configuradas. Al leer se normaliza (ignora tildes y mayúsculas). |
| `with_agent` | sí | `yes` o `no`. |
| `status` | sí | `proposed` o `confirmed`. |

> Las columnas y los valores están en inglés (ver §8). Un CSV con las columnas o valores en español (`fecha`, `si`, `propuesta`…) no se lee: cada fila se informa como inválida hasta migrarlo.

Descartado en el diseño: columnas `issue` y `tarea` (demasiado específicas) y `persona` (redundante con un archivo por persona).

### 3.2 Otros archivos

| Archivo | Contenido | ¿Versionar? |
| --- | --- | --- |
| `.hourlog.json` | Configuración **compartida** del proyecto: solo `categories`. Si un `.hourlog.json` antiguo lleva `person` o `file`, siguen funcionando, pero todo el equipo usaría ese CSV: conviene quitarlos. | Sí |
| `.hourlog.local.json` | Configuración **personal**: `person` (tu nombre, con el que se llama tu CSV) y, opcionalmente, `file`. La leen la extensión y la CLI. | **No** (se añade al `.gitignore`) |
| `.hourlog/hourlog.js` | CLI autocontenida para los agentes, copiada por «Set up for AI agents». | Sí |
| `.hourlog/timer.json` | Estado del cronómetro en marcha: `{"start": <epoch ms>}`. | **No** (estado local; añadir a `.gitignore`) |
| `hourlog/reports/report-YYYY-MM-DD-HHMMSS.md` | Informes generados. | A criterio |
| `AGENTS.md` / `CLAUDE.md` | Contienen el bloque de instrucciones para agentes. | Sí |

## 4. Requisitos funcionales

La columna **Tests** indica si hay prueba automática (`test/core.test.ts`, que cubre el núcleo y la CLI). La interfaz de VS Code (`src/extension/`) no tiene pruebas automáticas.

### 4.1 Cronómetro

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-01 | La persona puede iniciar el cronómetro (comando `hourlog.start`, panel o clic en la barra de estado). Solo puede haber uno en marcha. | — |
| RF-02 | Puede iniciarlo con retraso indicando cuántos minutos atrás empezó (0 a 1440). | — |
| RF-03 | La barra de estado muestra el tiempo transcurrido (`h:mm`) y se refresca cada 15 s. Un clic inicia o para. | — |
| RF-04 | El cronómetro se guarda en `.hourlog/timer.json`, por lo que sobrevive a cerrar y reabrir el editor y es visible para la CLI. | sí |
| RF-05 | Al parar, la persona elige entre: rellenar ella la entrada, dejar que la rellene el agente o descartar. La elección solo se ofrece si el proyecto ya tiene `.hourlog/hourlog.js`; si no, va directo al formulario. | — |
| RF-06 | Si rellena ella, se piden título, descripción, referencia, categoría, si hubo agente y minutos (6 pasos). La fecha y las horas de inicio y fin salen del cronómetro; los minutos se proponen redondeados (mínimo 1). | parcial |
| RF-07 | Si cancela el formulario, el cronómetro sigue en marcha. | — |
| RF-08 | «Let the agent fill it in» copia al portapapeles la instrucción para el agente y deja el cronómetro en marcha hasta que este ejecute `hourlog stop`. | — |
| RF-09 | «Discard timer» lo borra sin registrar nada, tras una confirmación modal. Está en el panel (mientras corre), en el selector de «Stop» y en la paleta. | — |
| RF-10 | Cuando un agente cierra el cronómetro, la barra de estado se actualiza (vigilancia de `timer.json` y refresco periódico). | — |

### 4.2 Registro por agentes (CLI)

La CLI se ejecuta con `node .hourlog/hourlog.js <comando>`. Siempre crea `with_agent = yes` y `status = proposed`.

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-11 | `add --title --description --minutes [--date] [--start --end] [--reference] [--category]` registra una propuesta. Si no se da `--minutes` pero sí `--start` y `--end`, se calculan (con salto de medianoche). La fecha por defecto es hoy y la categoría por defecto, la primera de la lista. | parcial |
| RF-12 | `stop --title --description [--reference] [--category]` cierra el cronómetro: toma de él `date`, `start`, `end` y `minutes` y registra la propuesta. Los minutos no se pueden indicar. | sí |
| RF-50 | `start [--ago N]` inicia el cronómetro (el mismo `.hourlog/timer.json` que usa la extensión); con `--ago N` empieza N minutos atrás (entero de 0 a 1440). Si ya hay uno en marcha, falla con un error claro que indica desde cuándo y no lo modifica; un `--ago` inválido tampoco crea nada. | sí |
| RF-51 | `status` informa de si hay un cronómetro en marcha, desde qué hora y cuánto lleva. No modifica nada y sale con código 0 en ambos casos. | sí |
| RF-52 | `cancel --confirm` descarta el cronómetro en marcha **sin registrar nada**; el tiempo se pierde. Sin `--confirm` se niega: no cambia nada y avisa de cuánto tiempo se perdería, desde qué hora corría y cómo confirmarlo. Si no hay cronómetro, falla aunque se dé `--confirm`. La CLI no puede comprobar que la persona lo pidió: es una convención que fija el bloque de instrucciones (RF-40). | sí |
| RF-53 | **Categorías desde la CLI**, con los mismos efectos que en la interfaz: `category list` las muestra; `category add NAME` valida el nombre (no vacío, máx. 40, sin duplicar) y la añade; `category rename OLD NEW` la renombra en la lista (misma posición) y en las entradas de todos los CSV (acepta cambiar solo mayúsculas; durante el cambio valen ambos nombres, y si algún CSV falla deja todo como estaba); `category remove NAME [--move-to OTRA] --confirm` la elimina. Eliminar exige `--move-to` si alguna entrada la usa, mueve esas entradas **en el CSV de todas las personas**, no deja eliminar la última y, si algún CSV no se puede actualizar, no elimina nada. Sin `--confirm` se niega y explica qué cambiaría. Todos actualizan `.hourlog.json` y el bloque de `AGENTS.md` y `CLAUDE.md` que ya exista. `rename` no pide `--confirm` (es reversible), pero el bloque de instrucciones dice que solo se use si la persona lo pide. | sí |
| RF-54 | **Propuestas desde la CLI:** `proposals` lista las propuestas de tu CSV con su número de fila (no modifica nada). `approve` y `reject` actúan sobre una fila (`--row N`) o sobre todas (`--all`) y **exigen `--confirm`**; sin él se niegan y muestran qué entradas afectarían. Solo actúan sobre propuestas de tu propio CSV (una confirmada no se puede aprobar ni rechazar por aquí), rechazar elimina la fila, y si la fila cambió desde que se listó no se toca nada (RF-44). `--confirm` equivale a «la persona lo ha aprobado expresamente»: la CLI no puede comprobarlo, es una convención que fija el bloque de instrucciones (RF-40). | sí |
| RF-55 | **Consultar horas desde la CLI** (solo lectura): `list [--from] [--to] [--status proposed\|confirmed] [--team] [--json]` muestra las entradas con su número de fila (el que usan `approve` y `reject`; con `--team`, la fila es de cada CSV, precedida del nombre). Valida las fechas (reales, `--from` no posterior a `--to`) y el estado. Las filas con errores se ignoran con un aviso por la salida de error, sin fallar. | sí |
| RF-56 | `stats [--team] [--json]` da hoy, semana (lunes a domingo), mes, total, tiempo con agente (y %), propuestas sin confirmar y desglose por categoría y referencia, con el mismo código que el panel, así que las cifras coinciden. Solo cuentan las confirmadas. Con `--team` suma todas las personas y añade el desglose por persona. | sí |
| RF-57 | `report [--print]` genera el mismo informe que la extensión (RF-32 a RF-34) para todas las personas, con nombre único en `hourlog/reports/`, e imprime la ruta (con `--print`, también el contenido). Sin CSV falla con un error claro. | sí |
| RF-13 | Si no hay cronómetro en marcha, `stop` falla con un error claro (código de salida 1) y no escribe nada. | sí |
| RF-14 | Si los datos de `stop` no son válidos, falla con el motivo y el cronómetro sigue en marcha para repetir el comando. El cronómetro solo se borra tras guardar con éxito. | sí |
| RF-15 | `validate` comprueba el CSV y devuelve el número de entradas válidas o la lista de errores con su número de fila. | parcial |
| RF-16 | La CLI valida antes de escribir y acepta categorías sin tildes o con otra capitalización, guardándolas con su nombre canónico. | sí |

### 4.3 Entrada manual

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-17 | Sin cronómetro, la persona puede añadir una entrada en 7 pasos. El primero es la **fecha** (por defecto hoy), que debe ser real; así se pueden registrar días anteriores. | parcial |
| RF-18 | Las entradas hechas desde la interfaz se guardan como `confirmed`. Los minutos por defecto son 30 y el rango válido, 1 a 1440. | — |

### 4.4 Revisión de propuestas y corrección de entradas

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-19 | La persona puede confirmar o rechazar propuestas, varias a la vez (comandos `hourlog.confirm` y `hourlog.reject`) o una a una con los iconos en línea del panel. | parcial |
| RF-20 | Confirmar cambia el estado a `confirmed`; rechazar elimina la fila. | sí |
| RF-21 | La operación se niega a reescribir un archivo que tenga filas inválidas y muestra los errores. | sí |
| RF-42 | **Editar entrada:** desde *Recent entries* (icono) o desde una propuesta (clic derecho). Repite los 7 pasos del formulario con los valores actuales (el actual de cada lista, el primero). Se conservan `start`, `end` y `status`: una propuesta editada sigue siendo propuesta. | parcial |
| RF-43 | **Eliminar entrada:** mismos accesos; pide confirmación modal indicando título, minutos y fecha. | parcial |
| RF-44 | Cada fila se identifica por su **posición y su contenido**. Si el archivo cambió desde que se mostró (otra reescritura o un agente), la operación no toca nada y avisa. Dos filas idénticas no se confunden. | sí |
| RF-45 | Al editar se recortan los textos, se normaliza la categoría y se valida la entrada entera; si no es válida, no se modifica el archivo. | sí |

### 4.5 Categorías

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-22 | Categorías por defecto: code, documentation, meeting, review, presentation, other. | sí |
| RF-23 | **Añadir:** comando propio o la opción «New category…» del selector de categoría (se usa en la entrada que se está rellenando). No se admiten nombres vacíos, de más de 40 caracteres ni repetidos (ignorando tildes y mayúsculas). | parcial |
| RF-24 | **Renombrar:** cambia el nombre en la lista y actualiza las filas que la usan, confirmadas y propuestas, en todos los CSV de la carpeta. Si algún archivo no se puede actualizar, avisa y lo lista. | parcial |
| RF-25 | **Eliminar:** si la usan entradas, obliga a elegir otra categoría a la que moverlas; pide confirmación; si no logra moverlas, no elimina. Siempre debe quedar al menos una categoría. | parcial |
| RF-26 | «Manage categories» (panel y paleta) agrupa las tres acciones. | — |
| RF-27 | Los cambios se guardan en `.hourlog.json` (lo lee también la CLI, así que hay una única fuente de verdad) y en el bloque de instrucciones de `AGENTS.md` y `CLAUDE.md` si ya lo tienen. Ya no existen los ajustes de VS Code `hourlog.file` y `hourlog.categories`. | parcial |

### 4.6 Panel lateral

Contenedor «Hourlog» en la barra de actividad, con tres secciones plegables.

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-28 | **Hours:** iniciar o parar el cronómetro, descartarlo (si corre), añadir entrada manual, gestionar categorías, aviso si el CSV tiene filas con errores (abre el archivo) y la lista de propuestas pendientes con iconos de confirmar y rechazar, y editar y eliminar en el menú contextual. | — |
| RF-29 | **Recent entries:** las 15 confirmadas más recientes, ordenadas por fecha (a igual fecha, la última escrita primero). Muestra duración y fecha, con icono distinto si hubo agente; el tooltip añade descripción, categoría, referencia y horas. Cada entrada tiene iconos de editar y eliminar. | — |
| RF-30 | **Statistics** (solo confirmadas, de tu CSV salvo en modo equipo, RF-46): hoy, esta semana (lunes a domingo), este mes, total y tiempo con agente con su porcentaje; desplegables por categoría y por referencia (las 5 primeras) con su porcentaje; aviso del número de propuestas sin confirmar. | sí (cálculo) |
| RF-46 | **Estadísticas del equipo:** el primer elemento de *Statistics* es un interruptor entre «Just me» (tu CSV) y «Team (all people)», que suma todos los CSV de la carpeta de entradas. En modo equipo se añade el desglose «By person» (de mayor a menor; incluye a quien aún tiene 0 h), con su porcentaje. La opción elegida se recuerda por proyecto. | sí (cálculo) |
| RF-47 | En modo equipo, si algún CSV tiene filas con errores, se avisa con los nombres de los archivos; esas filas no se cuentan. | — |
| RF-31 | El panel se actualiza al cambiar cualquier CSV o `.hourlog.json` / `.hourlog.local.json` (también cuando escribe un agente o su CLI). | — |

### 4.7 Informe

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-32 | «Generate report» suma todos los CSV de la carpeta de entradas y produce un Markdown con total confirmado, tiempo con agente, y tablas por persona, categoría, referencia y con/sin agente. Solo cuentan las confirmadas. | sí |
| RF-33 | Si hay propuestas, el informe lo indica. Si hay filas con errores, se listan en una sección «Rows ignored because of errors». | parcial |
| RF-34 | Se guarda directamente en `hourlog/reports/report-YYYY-MM-DD-HHMMSS.md` y se abre en el editor. El nombre incluye la hora, así que nunca se sobrescribe un informe anterior. | — |

### 4.8 Configuración e integración con agentes

| ID | Requisito | Tests |
| --- | --- | --- |
| RF-35 | Prioridad del **nombre**: flag `--person` de la CLI, luego `.hourlog.local.json`, luego `.hourlog.json`, luego `git config user.name` y, por último, el usuario del sistema. Prioridad del **CSV**: flag `--file` o ajuste `hourlog.file`, luego `.hourlog.local.json`, luego `.hourlog.json`, luego `hourlog/entries/<persona>.csv`. Las **categorías** son compartidas: ajuste `hourlog.categories`, luego `.hourlog.json`, luego las de por defecto; el archivo local no las lee. Los archivos se buscan hacia arriba desde la carpeta de trabajo. | sí |
| RF-36 | Si no hay nombre fijado se usa Git o el usuario del sistema, pero el panel lo indica («taken from Git · click to set it»). El nombre no se lee de ningún ajuste de VS Code, porque la CLI de los agentes no los ve; así la extensión y los agentes siempre coinciden. | sí |
| RF-37 | «Set up for AI agents» pregunta dónde escribir las instrucciones: `AGENTS.md` (Codex, Copilot, Cursor…), `CLAUDE.md` (Claude Code, que no lee `AGENTS.md`) o ambos. Cancelar no modifica nada. | — |
| RF-38 | Además copia la CLI a `.hourlog/hourlog.js` y escribe en `.hourlog.json` solo las categorías. | — |
| RF-48 | **Set my name** (comando y elemento «Person: …» de la sección *Hours*): guarda el nombre en `.hourlog.local.json`. Si el nombre cambia y tu CSV por defecto cambia con él, ofrece renombrar el CSV actual para no perder las entradas. «Set up for AI agents» lo pregunta si el nombre no estaba fijado. | parcial |
| RF-58 | **Actualización automática del proyecto:** al activarse, si el proyecto ya tiene `.hourlog/hourlog.js` y la extensión es más nueva, sustituye esa copia y refresca el bloque de instrucciones en los archivos que ya lo tienen, y avisa de qué archivos cambió para que se puedan subir a Git. La CLI lleva su versión en una marca (`hourlog-cli-version:X.Y.Z`; una copia sin marca se considera más antigua). **Nunca baja de versión** (un compañero con una extensión más nueva puede haber subido una copia más reciente), no crea nada en un proyecto que no se configuró y no reescribe archivos que no cambian. `hourlog --version` muestra la versión. | sí |
| RF-49 | «Set up for AI agents» y «Set my name» añaden `.hourlog/timer.json` y `.hourlog.local.json` al `.gitignore` si el proyecto usa Git (hay `.git` o ya hay `.gitignore`). Solo añaden las líneas que faltan, sin duplicar ni tocar el resto, y respetan los saltos de línea del archivo. | sí |
| RF-39 | Si el archivo de instrucciones existe, solo se añade o actualiza el bloque de Hourlog y no se toca el resto; es idempotente. Si hay una marca de inicio o fin sin pareja, no modifica el archivo y avisa. | — |
| RF-40 | El bloque indica al agente: cerrar con `stop` cuando la persona inició el cronómetro; iniciar el cronómetro con `start` solo si la persona lo pide, consultar con `status`, no escribir `timer.json` a mano y no descartar nunca un cronómetro por iniciativa propia (`cancel --confirm` solo si la persona lo pide expresamente); usar `add` solo si no hay cronómetro o la persona lo pide; no inventar duraciones; no editar los CSV a mano; no aprobar ni rechazar propuestas por iniciativa propia (RF-54), ni quitar categorías por iniciativa propia (RF-53); añadir categorías solo si la persona lo pide o ninguna encaja; usar solo las categorías listadas; para consultar horas, usar `list`, `stats` y `report` en lugar de leer o sumar los CSV, y generar un informe solo si la persona lo pide. | sí |
| RF-41 | Sin carpeta abierta, la extensión avisa de que necesita una. Con varias carpetas, usa la primera. | — |

## 5. Reglas de negocio

| ID | Regla |
| --- | --- |
| RN-01 | Solo las entradas `confirmed` cuentan en el informe y en las estadísticas. |
| RN-02 | Un agente nunca puede crear entradas `confirmed` ni `with_agent = no`: la CLI lo fuerza. |
| RN-03 | Los minutos son un entero entre 1 y 1440. |
| RN-04 | La fecha debe existir en el calendario. |
| RN-05 | La categoría debe estar en la lista configurada. |
| RN-06 | Hay un CSV por persona; cada una escribe en el suyo. |
| RN-07 | Hay como máximo un cronómetro en marcha por proyecto. |
| RN-08 | Una entrada de cronómetro toma la fecha de **inicio**, aunque termine otro día. |
| RN-09 | Las operaciones que reescriben el CSV (confirmar, rechazar, editar o eliminar entrada, renombrar o eliminar categoría) se niegan si el archivo tiene filas inválidas. |
| RN-10 | Una categoría con entradas no se puede eliminar sin reasignarlas. |
| RN-11 | Una entrada se identifica por su posición y su contenido; si no coinciden con lo que hay en el archivo, no se edita ni se elimina. |

## 6. Requisitos no funcionales

| ID | Categoría | Requisito |
| --- | --- | --- |
| RNF-01 | Privacidad | Funciona sin cuentas ni red. Los datos no salen del proyecto. |
| RNF-02 | Interoperabilidad | CSV RFC 4180 en UTF-8. Al leer tolera BOM y saltos CRLF. Se abre en Google Sheets, LibreOffice y GitHub; Excel en español espera `;`, por lo que hay que importarlo con *Datos → Desde texto/CSV*. |
| RNF-03 | Integridad | Añadir escribe solo al final. Reescribir usa un archivo temporal y renombra. Nunca modifica un archivo que no tenga la cabecera de Hourlog. Valida antes de escribir. |
| RNF-04 | Concurrencia | Un archivo por persona. Toda escritura (añadir y reescribir) toma un **bloqueo exclusivo** del archivo, de modo que una fila que llega mientras otro proceso reescribe no se pierde. El bloqueo es un archivo en la carpeta temporal del sistema, identificado por la ruta (no ensucia el proyecto ni Git), reentrante dentro de un proceso, espera hasta 5 s y se descarta si tiene más de 30 s (proceso muerto). Cubre procesos de la misma máquina; no protege un CSV compartido por red o sincronización en la nube entre máquinas distintas. La comprobación de posición y contenido (RF-44) evita además editar la fila equivocada. |
| RNF-05 | Compatibilidad | VS Code 1.90 o superior. La CLI es un único archivo que se ejecuta con `node` (compilado para Node 18). Desarrollo y tests requieren Node 22.18 o superior. |
| RNF-06 | Mantenibilidad | El núcleo (`src/core/`: CSV, entradas, informe, estadísticas, configuración, cronómetro, bloqueo, actualización) no depende de VS Code y lo comparten la extensión y la CLI. |
| RNF-07 | Calidad | Comprobación de tipos con TypeScript y 87 pruebas automáticas sobre el núcleo, la CLI (también con procesos concurrentes reales) y el panel lateral, que se prueba con un `vscode` simulado (`test/support/`). Los formularios de `extension.ts` (cuadros de entrada y selectores) no tienen pruebas automáticas. |
| RNF-08 | Usabilidad | Interfaz en inglés. Los campos se validan al escribir. Cancelar un formulario nunca pierde el cronómetro. Las acciones destructivas piden confirmación. |
| RNF-09 | Fiabilidad de errores | Los errores explican el motivo y qué hacer (por ejemplo, la categoría no válida lista las válidas). La CLI sale con código 1 en error. |
| RNF-10 | Rendimiento | Cada refresco del panel lee los CSV completos. Previsto para archivos de cientos o pocos miles de filas; **no se ha medido**. |
| RNF-11 | Seguridad | Un agente no puede confirmar sus propias entradas por la CLI (RN-02). Un agente que edite el CSV a mano sí podría; el bloque de instrucciones se lo prohíbe pero no hay mecanismo técnico. |

## 7. Arquitectura

```
src/
  core/        Lógica sin dependencia de VS Code
    csv.ts       Lectura y escritura RFC 4180
    entries.ts   Modelo, validación, añadir, reescribir, reasignar categoría
    team.ts      Lectura de los CSV de todas las personas y generación del informe (extensión y CLI)
    lock.ts      Bloqueo de archivo para las escrituras
    upgrade.ts   Actualización de la CLI y del bloque de instrucciones de un proyecto
    categories.ts  Validar, contar, mover y guardar categorías (extensión y CLI)
    agents.ts    Bloque de instrucciones para agentes y su escritura en AGENTS.md / CLAUDE.md
    report.ts    Informe en Markdown y formato de tiempos
    stats.ts     Estadísticas (hoy, semana, mes, totales)
    config.ts    Carga y guardado de la configuración
    timer.ts     Cronómetro en .hourlog/timer.json
  cli/cli.ts   Comandos start, status, cancel, add, stop, validate, list, stats, report, category y proposals/approve/reject (se empaqueta como dist/hourlog.js)
  extension/
    extension.ts  Comandos, barra de estado, categorías, configuración para agentes
    panel.ts      Las tres secciones del panel lateral
test/core.test.ts
```

La extensión y la CLI se compilan con esbuild en dos archivos: `dist/extension.js` y `dist/hourlog.js`.

## 8. Cambios respecto al diseño inicial

Funcionalidad nueva y correcciones, por commit.

| Commit | Tipo | Cambio |
| --- | --- | --- |
| `523c4d7` | Corrección | Los informes se sobrescribían si se generaban dos veces el mismo día. Ahora el nombre incluye la hora. |
| `e772ee9` | Nueva | `hourlog stop`: el agente cierra el cronómetro y los minutos salen del cronómetro, no de una estimación. |
| `e772ee9` | Cambio | El cronómetro pasa del estado interno de VS Code a `.hourlog/timer.json`. Un cronómetro iniciado con la versión anterior no se migra. |
| `e772ee9` | Nueva | Al parar a mano, opción «Let the agent fill it in». |
| `5f13daf` | Nueva | Panel en tres secciones: acciones y propuestas, últimas entradas, estadísticas. |
| `5f13daf` | Nueva | Añadir categorías (comando y opción en el selector). |
| `5f13daf` | Nueva | La entrada manual pregunta la fecha. |
| `5f13daf` | Corrección | La validación de fechas usaba `Date.parse`, que dejaba pasar días inexistentes. Ahora se comprueba contra el calendario. |
| `3712ab7` | Nueva | «Set up for AI agents» pregunta entre `AGENTS.md` y `CLAUDE.md`. Claude Code no lee `AGENTS.md`. |
| `3712ab7` | Nueva | Descartar cronómetro desde el panel y desde el selector de «Stop» (antes solo en la paleta). |
| `3712ab7` | Corrección | Una marca de bloque sin pareja duplicaba el bloque; ahora se avisa y no se modifica el archivo. |
| `ab6506f` | Nueva | Renombrar y eliminar categorías, con actualización de las entradas existentes. |
| `523be89` | Nueva | Editar y eliminar entradas desde el panel, identificadas por posición y contenido. |
| `c70931d` | Nueva | Estadísticas del equipo con interruptor «Just me» / «Team» y desglose por persona. |
| `9595279` | Corrección | `.hourlog.json` guardaba `person` y `file`; al subirlo, todo el equipo habría registrado en el CSV de quien lo creó. Ahora es solo de categorías. |
| `9595279` | Nueva | Configuración personal en `.hourlog.local.json` (nombre y CSV), leída por la extensión y la CLI, y fuera de Git. Se elimina el ajuste `hourlog.person`. |
| `9595279` | Nueva | Set my name, y entradas automáticas en `.gitignore`. |
| `e383c6b` | Nueva | `hourlog start` y `hourlog status` en la CLI: el agente ya no tiene que escribir `timer.json` a mano, y `start` no reinicia un cronómetro en marcha. |
| `e383c6b` | Cambio | **Todo el plugin pasa a inglés**: interfaz, mensajes, CLI, bloque de instrucciones para agentes y README. También el formato de datos, sin compatibilidad con el anterior: columnas `date, minutes, start, end, title, description, reference, category, with_agent, status`; valores `yes`/`no` y `proposed`/`confirmed`; opciones de la CLI `--title`, `--description`, `--minutes`, `--date`, `--start`, `--end`, `--reference`, `--category`, `--ago`; categorías por defecto `code, documentation, meeting, review, presentation, other`; informes `report-…md`. Los CSV y los comandos en español dejan de funcionar y hay que migrarlos. |
| `528bfd3` | Nueva | `hourlog cancel --confirm`: el agente puede descartar un cronómetro, con condiciones: exige `--confirm`, informa del tiempo que se pierde y el bloque de instrucciones solo permite usarlo si la persona lo pide expresamente. El error de `start` ante un cronómetro en marcha ya lo menciona. |
| `e383c6b` | Corrección | Los errores de la línea de comandos (opción desconocida, valor ausente o que empieza por guion) se explican con claridad en lugar de mostrar los mensajes internos de Node. |
| (sin commit) | Nueva | Los agentes pueden **gestionar categorías** (`category list/add/remove`) y **aprobar o rechazar propuestas** (`proposals`, `approve`, `reject`), siempre con `--confirm` para lo que no se puede deshacer y con instrucciones de hacerlo solo si la persona lo pide expresamente. Cambia el principio anterior de que el agente solo propone: ahora puede cerrar el ciclo, pero la aprobación sigue siendo de la persona por convención, no por mecanismo (ver §9). |
| (sin commit) | Nueva | Los agentes pueden consultar las horas: `list`, `stats` y `report`, con `--team` para todo el equipo y `--json` en los dos primeros. Son de solo lectura (salvo que `report` crea un archivo) y reutilizan el código del panel y del informe, que pasa a `core/team.ts`. Con `--team` el agente ve títulos y horas de todos, que ya están en los CSV compartidos. |
| (sin commit) | Nueva | Actualización automática de la CLI y del bloque de instrucciones al abrir un proyecto con una extensión más nueva (RF-58), con marca de versión en la CLI. La versión pasa a 0.3.0 para poder distinguir las copias anteriores. |
| (sin commit) | Cambio | Bloqueo de archivo en todas las escrituras de CSV (RNF-04): cierra la limitación de que una propuesta añadida durante una reescritura podía perderse. |
| (sin commit) | Cambio | Se eliminan los ajustes `hourlog.file` y `hourlog.categories`, que la CLI no leía y que creaban dos fuentes de verdad; quedan `.hourlog.json` y `.hourlog.local.json`. |
| (sin commit) | Nueva | `category rename OLD NEW` en la CLI. Las pruebas pasan a cubrir el panel y la concurrencia real entre procesos. |
| (sin commit) | Cambio | El flujo de publicación pasa de un token personal a *Trusted Publishing* (OIDC), tras revisar la guía oficial de publicación; se documentan los pasos manuales y lo pendiente (§9). Se añaden `CHANGELOG.md` y el script `vscode:prepublish`. |
| (sin commit) | Nueva | Integración continua (`.github/workflows/ci.yml`): `typecheck`, pruebas, build y empaquetado en Ubuntu y Windows con Node 22 y 24, en cada push a `main`, en cada pull request y a mano. Antes las pruebas solo se habían ejecutado en Windows. |

## 9. Limitaciones conocidas y pendiente

**Para publicar**

Fuente: la guía oficial «Publishing Extensions» de VS Code (leída el 2026-12-18). No cubre las reglas de cada campo del manifiesto, que están en la referencia del manifiesto.

Ya resuelto: `publisher` (`davidvt04`), licencia MIT con `LICENSE`, `repository` público, icono PNG de 256×256, `galleryBanner`, 5 palabras clave (el límite es 30), imágenes del README que no son SVG y se resuelven por `https` a través de `repository`, `.vscodeignore` (el `.vsix` queda en 9 archivos) y nombre libre en el Marketplace (búsqueda del 2026-12-18).

Publicación automática (`.github/workflows/publish.yml`), con **publicación de confianza** (*Trusted Publishing*, OIDC) en lugar de un token personal. La guía marca el token personal como «no recomendado» y avisa de que los tokens globales de Azure DevOps se retiran el 27 de enero de 2027. El flujo se dispara al subir una etiqueta `v*`, comprueba que coincide con la versión de `package.json`, ejecuta `typecheck`, pruebas y build, empaqueta en Linux, publica con `vsce publish --oidc --packagePath` y adjunta el `.vsix` a una *release* de GitHub. Requiere `@vscode/vsce` 4.0 o superior y Node 22 o superior. Que `--oidc` y `--packagePath` se pueden combinar se comprobó en el código de vsce 4.1.1, no con una publicación real.

Pasos que hace una persona, una sola vez:

1. Crear el publicador en `marketplace.visualstudio.com/manage` (*Create publisher*) con ID `davidvt04`. **El ID no se puede cambiar después** y debe coincidir con `publisher` de `package.json`.
2. En la página del publicador, *Trusted Publishing* → *Create*: propietario `Davidvt04`, repositorio `Hourlog-AI-Assisted-Time-Tracking` (solo el nombre), archivo de flujo `publish.yml` y entorno vacío (el flujo no usa ninguno). Como el repositorio es público, no rige el plazo de 48 horas de los privados.
3. Para publicar: subir la versión en `package.json`, commit, y `git tag v<versión>` + `git push --tags`.

`CHANGELOG.md` (recomendado por la guía; se publica con la extensión) describe 0.3.0 como la primera versión pública, y `vscode:prepublish` ejecuta el build antes de empaquetar, de modo que `vsce package` o `vsce publish` nunca usan un `dist/` desfasado. Antes de la primera etiqueta conviene que pase `ci.yml` en GitHub (Actions → CI → *Run workflow*, sobre la rama), porque las pruebas solo se habían ejecutado en Windows y el flujo de publicación las ejecuta en Linux. Pendiente: `SUPPORT.md` (opcional) y, al etiquetar, añadir la fecha a la entrada de 0.3.0 del changelog y subir su contenido con cada versión nueva. Si en el futuro se usan versiones preliminares (*pre-release*), la guía recomienda minor impar para ellas y par para las estables, y no admite etiquetas semver preliminares.

**Limitaciones**

- Solo se usa la primera carpeta del espacio de trabajo.
- El bloqueo de archivos (RNF-04) solo coordina procesos de la misma máquina.
- **El «con aprobación de la persona» de la CLI es una convención.** `--confirm` no prueba que la persona haya aprobado: un agente que ignore las instrucciones puede aprobar sus propias propuestas, quitar una categoría (y mover las entradas de todo el equipo) o descartar un cronómetro. Las barreras son el `--confirm` explícito, los mensajes de rechazo que muestran qué cambiaría y el bloque de instrucciones. Si se quisiera impedirlo de verdad, la aprobación tendría que pasar por la interfaz (por ejemplo, un código de un solo uso mostrado en VS Code).
- No hay compatibilidad con el formato en español anterior: los CSV antiguos hay que migrarlos (cabecera y valores), y los proyectos configurados con la versión anterior deben ejecutar «Set up for AI agents» de nuevo, porque el bloque de instrucciones y la CLI usan las opciones antiguas.
- Un `.hourlog.json` antiguo con `file` fijado hace que cambiar el nombre no cambie el CSV: hay que quitar ese `file`.
- En las estadísticas de equipo, el nombre de cada persona es el del archivo CSV (`ana.csv` es «ana»), y solo se suman los CSV de la carpeta del tuyo.
- Un cronómetro que supera 24 h no se puede registrar tal cual: los minutos de la entrada no pueden pasar de 1440.
- Desde el panel solo se pueden editar o eliminar las 15 entradas más recientes (las que muestra *Recent entries*) y las propuestas pendientes; para las demás hay que abrir el CSV.
- Al editar los minutos se conservan `start` y `end` tal cual, por lo que pueden dejar de cuadrar con la duración.
- Entornos remotos (Dev Containers, WSL, VS Code remoto): sin verificar.
- Renombrar o eliminar categorías solo actualiza los CSV de la carpeta de entradas. Los de otra ubicación no se tocan.
- Las secciones del panel son árboles nativos de VS Code, no pestañas; unas pestañas reales exigirían un webview.

**Ideas no implementadas**

- Servidor MCP para que los agentes registren sin usar la CLI.
- Informe por rango de fechas, persona o categoría.
- Pruebas automáticas de los formularios de la extensión (hoy solo se prueba el panel).

---

## Anexo A: Contexto de la asignatura

Este anexo conserva el análisis original, de fecha 2026-12-18, del proyecto de la asignatura que originó la herramienta (SBOM Radar · Proyectos e ingesta, entrega 13/01/2027). Fuente de los requisitos: `docs/proyecto/Proyecto-2027.pdf`, contrastada con el repositorio de ese proyecto, `openspec/config.yaml`, el análisis funcional y los issues del tablero. No se revisó la configuración de GitHub (protección de ramas, GitHub Flow) ni el wiki.

### A.1 Requisitos de la asignatura que no se estaban cumpliendo

El enunciado pide, en el documento por pareja del repositorio o del wiki, un «análisis de los esfuerzos (en horas) dedicadas por cada uno», con Clockify o Toggl como herramienta recomendada. En el repositorio no había nada de esto.

Las dos primeras filas son requisitos del nivel hasta 5 puntos, que ya incluyen el nivel 10 al que se opta.

| Requisito | Estado |
| --- | --- |
| Documento por pareja: nivel, descripción de la app, descomposición, customer agreement, descripción de la API, justificación de cada requisito con evidencias de código, horas y uso de la IA | No existe |
| Customer agreement y pricing con al menos 3 planes en Sphere, y ficha técnica de las APIs externas (al menos un servicio de correo con plan múltiple, tipo SendGrid) | No hay nada en el repo. Puede ser trabajo compartido con el resto del equipo; confirmarlo |
| Vídeo de demostración y presentación de 30 minutos | No hay nada. Son del equipo entero |
| Frontend que permita todas las operaciones de la API | Ni código ni issue en el tablero |
| Desplegado en la nube y accesible | Solo existe el issue B10 (Docker). No hay un issue de despliegue real |
| Imagen Docker | Pendiente (B10) |
| CI que genere la imagen Docker | `ci.yml` hace lint, formato, tipos, tests y build, pero no construye la imagen |
| Pruebas in-process y out-of-process | Hay tests in-process (unos 120 casos según un recuento rápido con grep). Ninguno contra el servicio desplegado o en contenedor |
| Persistencia en MongoDB con validación previa | MongoDB está conectado pero aún no hay recursos de dominio (`src/domain/` vacío). La validación con zod ya está en uso |
| Mínimo de 30 pruebas de componente (nivel 9) | Cumplido sobre el papel; comprobar que cuenten como de componente |
| Características avanzadas: 6 del microservicio y 4 de la aplicación (nivel 10) | Listar cuáles se cuentan. Ya hay JWT, métricas y OpenAPI; en camino, circuit breaker (B6) y serverless (RF-17) |

Calendario recomendado por el enunciado: el 16 de diciembre la API al 100 % y el frontend al 50-75 %. A 18 de diciembre solo estaban cerrados B1, B3, B5 y B12.

Sobre Toggl Track (de memoria, verificar límites y precios actuales): cronómetro o entrada manual, proyectos, etiquetas, workspace de equipo e informes exportables. Plan gratuito más limitado que el de Clockify; interfaz más sencilla.

### A.2 Pendiente del proyecto de la asignatura

- Empezar ya un CSV a mano con las columnas del apartado 3.1 para ese proyecto, mientras la herramienta no se use.
- Decidir quién se encarga del customer agreement, el pricing, la ficha técnica de APIs externas, el vídeo y la presentación (trabajo de equipo).
- Abrir issues para el frontend, el despliegue en la nube, la construcción de la imagen en CI y las pruebas out-of-process.
- Elaborar el documento por pareja del repositorio.
- Confirmar con el profesor la validez de un método propio de registro de horas.
