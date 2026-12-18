# Hourlog: AI-Assisted Time Tracking

Registra tus horas, y las de tus agentes de IA, en un CSV por persona dentro de tu proyecto. Sin cuentas ni servicios externos.

- **Cronómetro** en la barra de estado. Sobrevive a cerrar y reabrir el editor (se guarda en `.hourlog/timer.json`).
- **Entrada manual** con los campos: fecha, título, descripción, referencia, categoría, con agente y minutos. La fecha se pregunta, así que puedes registrar días anteriores.
- **Panel lateral** con tres secciones: *Horas* (acciones y propuestas pendientes), *Últimas entradas* (las 15 más recientes) y *Estadísticas* (hoy, semana, mes, total, % con agente, por categoría y por referencia). Un interruptor en esa sección cambia entre **solo yo** y **equipo** (suma los CSV de todas las personas de la carpeta y añade el desglose por persona).
- **Agentes de IA**: registran con un pequeño CLI y sus entradas quedan como `propuesta`. Tú las confirmas o rechazas desde el editor; solo las confirmadas cuentan en el informe.
- **Informe en Markdown** por persona, categoría y referencia.

## Uso

Comandos (paleta `Ctrl+Shift+P`, escribe «Hourlog»):

| Comando | Qué hace |
| --- | --- |
| Iniciar / parar cronómetro | También con un clic en la barra de estado |
| Iniciar cronómetro con retraso | «Empecé hace X minutos» |
| Añadir entrada manual | Sin cronómetro; pregunta la fecha |
| Añadir categoría | También desde el selector de categoría («Nueva categoría…»). Se guarda en `.hourlog.json` y se actualiza el bloque de `AGENTS.md` y `CLAUDE.md` si ya lo tienen |
| Gestionar categorías | Menú para añadir, renombrar o eliminar (también como comandos sueltos). Renombrar actualiza las entradas existentes en todos los CSV. Eliminar obliga a mover las entradas que la usan a otra categoría, para que no queden filas inválidas; siempre debe quedar al menos una |
| Confirmar / Rechazar propuestas de agentes | Revisa lo que han registrado los agentes |
| Editar / Eliminar entrada | Iconos en *Últimas entradas* y clic derecho en las propuestas. Editar repite el formulario con los valores actuales (incluida la fecha); una propuesta sigue siendo propuesta. Solo se pueden tocar desde el panel las 15 más recientes; para las demás, abre el CSV |
| Generar informe | Suma todos los CSV de `hourlog/entries/` y lo guarda en `hourlog/reports/informe-AAAA-MM-DD-HHMMSS.md` (nombre único, no sobrescribe informes anteriores) |
| Fijar mi nombre | Guarda tu nombre en `.hourlog.local.json` (no se sube a Git); con él se llama tu CSV. También está en el panel, en «Persona: …». Si cambia, ofrece renombrar tu CSV actual |
| Configurar para agentes de IA | Crea `.hourlog.json` (solo categorías), `.hourlog/hourlog.js` y pregunta dónde escribir el bloque de instrucciones: `AGENTS.md` (Codex, Copilot, Cursor…), `CLAUDE.md` (Claude Code, que no lee `AGENTS.md`) o ambos. Si el archivo existe, solo añade o actualiza el bloque y no toca el resto |
| Descartar cronómetro | Sin registrar nada, con confirmación. También en el panel y al pulsar «Parar» |

## El CSV

Un archivo por persona (por defecto `hourlog/entries/<persona>.csv`), separado por comas, UTF-8, formato RFC 4180.

`fecha, minutos, inicio, fin, titulo, descripcion, referencia, categoria, con_agente, estado`

- `fecha` AAAA-MM-DD; `inicio`/`fin` HH:MM (opcionales); `con_agente` `si`/`no`; `estado` `propuesta`/`confirmada`.
- La extensión solo añade filas al final; únicamente reescribe el archivo al confirmar o rechazar.

**Excel en español** espera `;` y con doble clic mete todo en una columna. Ábrelo con *Datos → Desde texto/CSV*. Google Sheets, LibreOffice y GitHub lo leen directamente.

## Configuración

Hay dos archivos en la raíz del proyecto:

- **`.hourlog.json`** es compartido y se sube a Git. Solo lleva las `categories`, para que todo el equipo use la misma lista. Lo crea «Configurar para agentes de IA».
- **`.hourlog.local.json`** es personal y **no se sube** (se añade solo al `.gitignore`). Lleva tu `person`, que da nombre a tu CSV, y opcionalmente `file`. Lo crea «Fijar mi nombre» y lo leen tanto la extensión como la CLI de los agentes, así que ambas escriben siempre en el mismo CSV. Sin él, el nombre sale de `git config user.name` o del usuario del sistema, y el panel avisa.

Los ajustes `hourlog.file` y `hourlog.categories` también existen, pero la CLI de los agentes no los lee. Categorías por defecto: código, documentación, reunión, revisión, presentación, otra.

**Qué subir a Git:** los CSV de `hourlog/entries/`, `.hourlog.json`, `.hourlog/hourlog.js` y `AGENTS.md` o `CLAUDE.md`. **No** `.hourlog/timer.json` (el cronómetro en marcha) ni `.hourlog.local.json`; la extensión los añade al `.gitignore`. En GitLab o cualquier otro alojamiento es igual, porque `.gitignore` es de Git.

## CLI para agentes

```
node .hourlog/hourlog.js stop --titulo "..." --descripcion "..." --categoria código --referencia B6
node .hourlog/hourlog.js add --titulo "..." --descripcion "..." --minutos 45 --categoria código
node .hourlog/hourlog.js validate
```

**Flujo recomendado**: inicias el cronómetro en VS Code; al terminar le pides al agente «cierra la sesión» y él ejecuta `stop`. Los minutos, la fecha y las horas de inicio y fin salen del cronómetro, y el agente solo aporta título, descripción y categoría. Si no hay cronómetro en marcha, `stop` falla con un error claro y no escribe nada; si los datos no son válidos, el cronómetro sigue en marcha para repetir el comando. También puedes pulsar «Parar» en VS Code y elegir «Que lo rellene el agente»: copia la instrucción al portapapeles.

`add` registra una estimación sin cronómetro. Añade `.hourlog/timer.json` a tu `.gitignore`, porque es un estado local.

El CLI siempre crea `con_agente=si` y `estado=propuesta`, y valida los datos antes de escribir.

## Desarrollo

```
npm install
npm run typecheck && npm test
npm run build      # genera dist/
npm run package    # genera el .vsix
```

Requiere Node 22.18 o superior (los tests ejecutan TypeScript directamente).
Antes de publicar: cambiar `publisher` en `package.json` y decidir la licencia.
