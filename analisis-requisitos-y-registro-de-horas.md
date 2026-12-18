# Análisis de requisitos de la asignatura y registro de horas

Fecha del análisis: 2026-12-18. Proyecto: SBOM Radar · Proyectos e ingesta (entrega 13/01/2027).
Fuente de los requisitos: `docs/proyecto/Proyecto-2027.pdf`. Se contrastó con el repo, `openspec/config.yaml`,
el análisis funcional y los issues del tablero.

No se ha revisado la configuración de GitHub (protección de ramas, GitHub Flow) ni el wiki.

## 1. Requisitos de la asignatura que no se están cumpliendo

El enunciado pide, en el documento por pareja del repo o del wiki, un «análisis de los esfuerzos (en horas)
dedicadas por cada uno», con Clockify o Toggl como herramienta recomendada. En el repo no hay nada de esto.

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

Calendario recomendado por el enunciado: el 16 de diciembre la API al 100% y el frontend al 50-75%.
A 18 de diciembre solo están cerrados B1, B3, B5 y B12.

## 2. Registro de horas: por qué no basta con Clockify o Toggl

Ambas herramientas son cronómetros manuales (con ayudas como aviso de inactividad). Con un flujo SDD en el que
gran parte del trabajo ocurre en sesiones con agentes, es fácil olvidar el start/stop y el registro queda con huecos.

Toggl Track, en resumen (de memoria, verificar límites y precios actuales): cronómetro o entrada manual,
proyectos, tags, workspace de equipo e informes exportables. Plan gratuito más limitado que el de Clockify;
interfaz más sencilla.

Enfoques valorados:

- **A. Registro manual con Clockify:** es lo que recomienda el enunciado y cubre también lo que no deja rastro
  (reuniones, lectura, revisiones), pero tiene la fricción descrita.
- **B. Reconstruir desde commits, `tasks.md` y sesiones de agente:** sin esfuerzo diario, pero mide actividad y no
  dedicación, y no ve reuniones ni lectura.
- **C. Híbrido.**

**Decisión del equipo:** un registro propio en CSV, escrito por las personas (con una extensión de VS Code) y por
los agentes. El enunciado recomienda una herramienta pero no la impone; conviene confirmar con el profesor que un
método propio bien justificado es válido.

Riesgos a tener presentes:

- El agente no mide bien el tiempo humano (no sabe cuándo te fuiste). Su tiempo es una estimación.
- Un registro escrito por el agente puede ser menos creíble, por eso el agente solo propone y la persona confirma.
- Un CSV compartido da conflictos de fusión en Git: un archivo por persona.
- Mientras se construye la herramienta las horas se siguen acumulando. Recomendación: empezar ya un CSV a mano
  con las mismas columnas para poder importarlo después.

## 3. Diseño acordado del registro de horas

La herramienta se desarrolla en un proyecto aparte, en paralelo a la asignatura. Debe ser reutilizable, así que no
usa vocabulario propio de este proyecto (issue, tarea…).

- **Formato:** un CSV por persona (por ejemplo `horas/david.csv`).
- **Quién escribe:** las personas con la extensión y los agentes directamente sobre el CSV.
- **Flujo del agente:** el agente propone la entrada (`estado = propuesta`) y la persona la confirma
  (`estado = confirmada`). Solo las confirmadas cuentan en el informe.
- **Atribución:** la columna `con_agente` es aceptable en el archivo versionado.

Columnas:

| Columna | Obligatoria | Para qué |
| --- | --- | --- |
| `fecha` | sí | Cuándo se trabajó |
| `minutos` | sí | Duración; es el dato que importa |
| `inicio`, `fin` | no | Se rellenan solas si se usa el cronómetro de la extensión |
| `titulo` | sí | Resumen corto |
| `descripcion` | sí | Qué se hizo |
| `referencia` | no | Texto libre genérico: issue, ticket, URL. Permite agrupar en el informe sin acoplarse a ninguna metodología |
| `categoria` | sí | De una lista por defecto configurable |
| `con_agente` | sí | Sí o no; sirve también para el apartado «uso de la IA» del documento |
| `estado` | sí | `propuesta` o `confirmada` |

Categorías iniciales (lista por defecto, configurable): código, documentación, reunión, revisión, presentación, otra.

Configurable por proyecto: ruta del CSV, nombre de la persona y lista de categorías.

Decisiones descartadas: columnas `issue` y `tarea` (demasiado específicas), columna `persona` (redundante con un
archivo por persona).

## 4. Extensión de VS Code

**¿Puede crear archivos en el proyecto?** Sí. Las extensiones se ejecutan en Node.js y pueden crear, leer,
modificar y borrar archivos (`vscode.workspace.fs` o `fs`). No hay un sistema de permisos que lo bloquee.
(De memoria; verificar en la documentación oficial.)

Para el diseño:

- Necesita una carpeta abierta; hay que decidir qué hace si no hay workspace.
- Los ajustes (ruta, persona, categorías) se leen de `settings.json` del usuario o del workspace.
- Al añadir una fila, escribir solo al final del archivo y no reescribirlo entero.
- Extensión y agente escriben en el mismo CSV: con un archivo por persona y escritura al final el riesgo es bajo.
- En entornos remotos (Dev Containers, WSL, VS Code remoto) el acceso a archivos funciona distinto.
- Separar la lectura y escritura del CSV del código de VS Code, para reutilizarla desde un script de línea de
  comandos para los agentes.

**¿Se puede publicar en el Marketplace?** Sí, es gratis (de memoria; verificar en «Publishing Extensions»):

1. Cuenta de Microsoft y organización de Azure DevOps (solo para crear el token).
2. Un publisher (identificador propio, parte del nombre de la extensión).
3. Personal Access Token con permiso de gestión del Marketplace.
4. `vsce`: `vsce package` y `vsce publish`.
5. `package.json` con los campos obligatorios, README, icono y licencia.

Alternativas: instalar el archivo `.vsix` a mano (sin cuenta ni token) y publicar también en Open VSX para forks
de VS Code. Recomendación: usar el `.vsix` local y publicar cuando esté estable; el nombre y el publisher son
difíciles de cambiar, y publicar implica mantenimiento y una decisión de licencia.

## 5. Pendiente

- Empezar ya un CSV a mano con las columnas anteriores para este proyecto.
- Decidir quién se encarga del customer agreement, el pricing, la ficha técnica de APIs externas, el vídeo y la
  presentación (trabajo de equipo).
- Abrir issues para el frontend, el despliegue en la nube, la construcción de la imagen en CI y las pruebas
  out-of-process.
- Elaborar el documento por pareja del repo.
- Confirmar con el profesor la validez de un método propio de registro de horas.
