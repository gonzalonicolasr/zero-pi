# Changelog

All notable changes to `@gonrocca/zero-pi` are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/); the package
uses [semantic versioning](https://semver.org/).

## [0.1.96] - 2026-12-12

### Added — `zero-rail` con animación continua y 7 pestañas NERV en vivo

- **Animación continua en espera y operando:** las cintas de neón y la tríada
  MAGI (MELCHIOR·1, BALTHASAR·2, CASPER·3) ahora se animan también en espera
  (650 ms, más lento que operando a 250 ms), con un único timer que solo
  repinta el rail y se frena automáticamente con `/rail anim off`, `/rail off`
  o cuando la terminal baja de 110 columnas.
- **Fila de pestañas con atajos de teclado y comandos:** `Alt+1`..`Alt+7`,
  `Alt+[` / `Alt+]`, `/rail tab <nombre>` (o `/rail <nombre>`) y `/rail refresh`:
  - **1·MAGI:** telemetría de sesión, BATERÍA INTERNA, ENTRY PLUG · FORGE,
    TAREAS, ACTIVIDAD (cambios sin verificar y PATTERN BLUE) y resumen GIT.
  - **2·GIT:** rama, upstream (`↑ahead`/`↓behind`), cambios, mapa de calor de
    commits en ASCII/Unicode con pulso del día, últimos commits y PRs abiertas
    vía `gh` (asíncrono con caché de 3 min y timeouts).
  - **3·HW:** CPU, RAM (`/proc/meminfo`), GPU y VRAM vía `nvidia-smi` (si
    existe), y gráfico ASCII/half-block animado en vivo.
  - **4·FORGE:** fases en vivo de `/forge`, perfil activo y lista de perfiles
    de `~/.pi/zero.json`, y configuración/corridas de `.sdd/`.
  - **5·EDD:** lee `.edd/` del repo (historia activa, pacto, barra de tests,
    paso abierto, demo, perito, decisiones pendientes y `BACKLOG.md`).
  - **6·MODELOS:** catálogo del CPAM (`127.0.0.1:8317/v1/models`) agrupado por
    cuenta como en NERV (con fallback al registry de pi); `Alt+M` o
    `/rail model [id]` cambia el modelo en pi vía `pi.setModel()` o muestra el
    `/model` a usar; `Alt+PgUp`/`Alt+PgDn` scrollea el catálogo.
  - **7·ORQ:** estado vivo del orquestador (`orq estado`), workers activos con
    avance %, frentes y disco libre.
- Módulos auxiliares `extensions/zero-rail-types.ts`,
  `extensions/zero-rail-data.ts` y `extensions/zero-rail-tabs.ts` con todo lo
  lento asíncrono, con timeouts y caché para nunca trabar el input de pi.

## [0.1.95] - 2026-12-12

### Changed — `zero-rail` con la estética NERV

La barra lateral derecha pasa a verse como el NERV de Claude Code, en ASCII y
half-blocks con color de 24 bits:

- Cabecera fija: `NERV ネルフ / MAGI`, estado `◎ EN ESPERA` / `◐ OPERANDO`,
  cintas de neón y la tríada MELCHIOR·1, BALTHASAR·2 y CASPER·3.
- Tarjetas: SINCRONIZACIÓN (modelo, contexto y costo; pasa a BATERÍA INTERNA
  desde el 85 % de contexto), ENTRY PLUG · FORGE durante `/forge`, TAREAS
  (subagentes), ACTIVIDAD (tools, cambios sin verificar y PATTERN BLUE) y GIT.
- Pie fijo con el medidor EFFORT, atado al thinking level de pi.
- `/rail tema <eva01|eva00|eva02|eva08|mark06|auto>` (en `auto` sigue el tema
  del NERV de Herdr) y `/rail anim on|off`. Ancho por defecto: 38 columnas.

## [0.1.94] - 2026-12-11

### Added — barra lateral derecha nativa (`zero-rail`)

Extensión `extensions/zero-rail.ts` para `pi 1.9.1` en modo fullscreen: envuelve
el layout raíz en un `HStack` vía `tui.setLayoutRoot()`, sin interceptar
`terminal.write` ni `process.stdout` y sin titileo.

- Muestra en 34 columnas (con los colores del tema activo de pi): modelo,
  thinking level, contexto usado, costo de la sesión, rama de git del cwd,
  fases de `/forge` cuando hay una corrida activa, subagentes con estado y
  duración, y las últimas tools.
- Se oculta automáticamente en terminales de menos de 110 columnas o fuera de
  fullscreen (`!isViewportTUI`), y restaura el layout original al apagarse o en
  `session_shutdown`.
- `/rail on|off|toggle` persiste la preferencia en `zero-rail.json` (respetando
  `PI_CODING_AGENT_DIR`), y `/rail herdr on|off` permite arrancarla apagada
  cuando `HERDR_PANE_ID` está definido para no duplicar NERV.

## [0.1.93] - 2026-11-13

### Added — `/forge` recibe las reglas del orquestador

La extensión de `zero_execution` adjunta `prompts/orchestrator.md` al prompt de
`/forge` antes del primer turno, en vez de depender de que el modelo decida
leerlo. Si las reglas no llegan, `forge.md` le dice que pare.

### Changed — `zero_execution attempt` escribe el script de la fase

`attempt` recibe `brief` (y `outputMode: "inline"` en explore), escribe el
script con un solo `runs.run` y `context: "fresh"` fijos por código, y devuelve
los argumentos exactos de `subagent`. El orquestador ya no escribe scripts.

### Changed — menos turnos de trámite por fase

`attach` y `bg_wait` van en el mismo turno; `status` sólo corre después de
clarify y plan, porque `findings`, `analyze`, `round`, `batch-close` y
`wave-close` ya verifican la entrega. `analyze` (continue), `batch-close`
(complete) y `wave-close` (sin fallas) devuelven `next`, el mismo valor que
`wave`.

### Fixed — `batch-close` y `wave-close` cerraban un hijo que seguía corriendo

Grababan la sección como `unverified`/`failed` y el cierre bueno ya no entraba.
Ahora rechazan antes de escribir, como `round`, `findings` y `analyze`.

### Fixed — bordes del protocolo rápido de `/forge` (dos revisiones)

- Los cierres sólo rechazan a un hijo que **sigue corriendo**. Un hijo que ya
  terminó sin recibo verificable (workflow `failed` sin entradas, intento nunca
  adjuntado, ids inválidos) se cierra como entrega fallida (`unverified`), como
  antes: la oleada ya no se traba y la tarea se reintenta sola.
- `batch-close` sólo escribe `## Batch i/n` en `build-r<N>.md` cuando la entrega
  es `complete`: el reintento bueno de un lote fallido ya no queda tapado.
- Sin `tasks.md`, `analyze` (continue) y `batch-close` devuelven `next` con
  `mode: "blocked"` (re-run plan). Un error al calcular `next` ya no convierte en
  error un cierre ya escrito.
- `attempt` devuelve los argumentos de `subagent` en la forma que declara
  pi-subagents 0.79.1: `context`, `artifacts` y `outputMode` dentro de `options`.
- `orchestrator.md`: después de `corregir` hay un lote que reabre y arregla las
  tareas (antes `wave` decía `done` y se salteaba el build); si `bg_wait` no
  dijo done se vuelve a esperar, si dijo `failed` la fase se re-corre; un
  miembro de tanda que no termina se relanza; el Analyze gate ya no habla de un
  gate de entrega aparte.

### Changed — `findings` acepta `### Code roots`

Además de `## Code roots`. En 2 de 3 runs reales explore usó el nivel 3 y el
rechazo costaba un explore entero.

## [0.1.92] - 2026-11-03

### Fixed — `/forge` lanzaba las fases con un parámetro que pi-subagents ya no tiene

El orquestador lanzaba cada fase con `workflowScript`, que pi-subagents quitó en
la 0.7x (hoy se instala la 0.79.1). La primera llamada de cada fase fallaba y el
orquestador tenía que adivinar la forma nueva: Opus la encontraba, pero un
orquestador chico (`gemini-3-flash`) inventaba la carpeta del recibo, zero
rechazaba las entregas de explore y analyze, y el run seguía de largo.

Ahora el script de cada intento se escribe en
`.sdd/<slug>/workflows/<attemptId>.js` y se lanza con
`subagent({ workflow: "<ruta absoluta>", … })`, en un turno aparte del write:
lanzado en paralelo, el launch llegaba antes que el archivo y fallaba con
ENOENT.

### Fixed — el orquestador decidía con la fase todavía corriendo

Con `claude-opus-4-6-thinking` de orquestador, `analyze`, `round` y compañía se
llamaban sin esperar al hijo: zero rechazaba cada entrega como "delivery
unverified" y el orquestador terminaba copiando el veredicto a mano desde los
archivos de sesión. El prompt ahora exige `bg_wait` sobre el workflow antes de
cada decisión, y ante el rechazo esperar y reintentar. Probado de punta a punta
con ese mismo orquestador: 0 entregas rechazadas (antes 14) y el run bajó de
28 a 16 minutos.

## [0.1.91] - 2026-10-13

### Added — cada modelo muestra su cuenta del CPAM

El HUD, la statusline, el picker de modelos, los costos y autotune nombran la
cuenta del CPAM de cada modelo con su prefijo corto (`priv8`, `personal`,
`ag3`…) en vez del mail largo, y las cuentas de trabajo se marcan siempre.

### Fixed — el aviso de cabecera mal armada saltaba de más

El aviso de 0.1.90 marcaba también una línea común de checklist que nombra una
tarea (`- [ ] T1 verificado a mano`): la validación fallaba, plan volvía a
correr, y la tarea donde aparecía la línea perdía sus `files:` y `depends:`.
Ahora sólo se marcan los encabezados `##`/`###` que empiezan con un id y las
casillas con el id en negrita o seguido de una etiqueta (`- [ ] T001 [P] …`).

La corrección sugerida buscaba el primer guion en cualquier lado: con
`### T001 [US-1] — Add parser` proponía `### T001 — 1] — Add parser`. Ahora
toma las etiquetas que siguen al id y el separador con espacios a los dos
lados, y propone `### T001 — Add parser [US-1]`.

### Fixed — `isDirty` sólo ignoraba el estado de NODD y pi en la raíz

En un monorepo git lista la carpeta como `packages/zero-pi/.nodd/`, y
`/zero-branch` y `/zero-archive` volvían a decir "worktree sucio". Una entrada
sin seguimiento cuenta como estado de herramientas cuando su ruta tiene un
segmento `.nodd/` o `.pi/`, también entre comillas.

### Changed — los prompts ya no dan un motivo falso sobre NODD

Los cuatro prompts que escriben decían que NODD rechaza una ruta `.sdd/...`
relativa. Desde NODD 0.9.2 las rutas relativas se resuelven contra la carpeta
de trabajo. La instrucción de escribir la misma ruta absoluta que se declaró
sigue, porque las versiones anteriores de NODD la necesitan.

## [0.1.90] - 2026-10-11

### Fixed — NODD bloqueaba a plan aunque había declarado sus archivos

En la corrida real del 10/10 (perfil `solo-openai`), plan declaró los artefactos
de `.sdd/<slug>/` con ruta absoluta, como pide su prompt, y después los escribió
con ruta relativa (`.sdd/<slug>/spec.md`). NODD compara las rutas tal cual se
escriben: la relativa contó como un archivo no declarado y el gate `delegate`
la rechazó (seis lecturas, o dos archivos escritos, sin delegar). Plan falló
dos veces seguidas y el run quedó bloqueado antes de analyze.

- El párrafo **NODD** de clarify, analyze, plan y build ahora pide pasarle a
  `write` y `edit` la misma ruta absoluta que se declaró, y dice por qué.
  Probado en vivo: con el prompt nuevo plan escribió los cinco artefactos sin un
  solo rechazo.

### Fixed — una cabecera de tarea mal armada daba un error que no orientaba

Plan escribió `### T001 [P] [Story:S1] — Título`. El contrato pone los tags
después del título; el validador no leía esa línea como tarea, y el único
defecto que salía era "Review Workload total 130 does not match computed 0".
El reintento de plan arrancó sin saber qué arreglar.

- `/zero-validate` y la acción `validate` devuelven `malformed-task-header` por
  cada línea que parece una cabecera de tarea y no lo es, con la línea y el
  arreglo exacto (`### T001 — Título [P] [Story:S1]`).
- El prompt de plan dice dónde van `[P]` y `[Story:Sn]`: al final de la
  cabecera, nunca entre el id y el guion. El mod forge ya lo decía.

### Fixed — `/zero-archive` decía "worktree sucio" con todo commiteado

Con NODD instalado, cada proyecto termina con `.nodd/` y `.pi/` sin trackear
(los escriben NODD y pi-subagents solos). `/zero-archive`, `/zero-branch` y
`/zero-git-validate` los contaban como cambios sin commitear, así que después
de commitear el trabajo archive se negaba igual, y la única salida era
`--allow-dirty`.

- `isDirty` ignora esos dos directorios cuando están sin trackear. Cualquier
  otro archivo suelto, o un cambio a algo trackeado (también dentro de ellos),
  sigue contando. Probado en vivo: commit del run de prueba y `/zero-archive`
  archivó sin `--allow-dirty`.

## [0.1.89] - 2026-10-10

### Fixed — los gates del orquestador eran comandos que sólo puede tipear una persona

El prompt le pedía al orquestador correr `/zero-validate`, `/zero-checkpoint` y
`/zero-cost`, pero esos son comandos de usuario: el modelo sólo tiene la tool
`zero_execution`. En la corrida real del 5/10 dijo "no puedo correr
/zero-checkpoint desde acá" y la tabla de costo nunca apareció. Es el mismo bug
que 0.1.84 arregló para `/zero-rounds`, y se arregla igual: tres acciones nuevas
en `zero_execution` que reusan la lógica de los comandos, sin duplicarla.

- **`validate`** (`runId`) corre el mismo chequeo estructural que
  `/zero-validate <slug>` sobre `.sdd/<slug>/` y devuelve `ok`, `defects`
  (estructurales) y `warnings` (artefacto opcional o legacy). No escribe nada.
  La lógica pasó a `validateRunDir` en `zero-validate.ts` y el comando la usa.
- **`checkpoint`** (`runId`) escribe el mismo checkpoint por patch que
  `/zero-checkpoint <slug>` y devuelve `id`, `dir`, `dirty` y los `untracked`
  que no entran en `diff.patch`, o `ok: false` con el motivo (por ejemplo, fuera
  de un repo git). Nunca restaura. El runner de git pasó a `zero-checkpoint.ts`
  (`spawnCheckpointRunner`).
- **`cost`** (`runId`) devuelve el mismo reporte que `/zero-cost <runId>`
  (`table`, `coverage`, intentos registrados y `total`) sin reescribir el
  ledger. El armado del reporte pasó a `executionCostReport` en `zero-cost.ts`
  y el comando lo usa, así que los dos textos son idénticos por construcción.
- **`/zero-archive` sigue siendo de usuario.** No se expone como acción: frena
  con el worktree sucio salvo `--allow-dirty`, y justo después de build el
  worktree casi siempre está sucio con el cambio sin commitear, así que commitear
  o forzar es una decisión de la persona. Además el `links.json` que escribe no
  se revierte si falla el movimiento del run. El orquestador ahora le pide al
  usuario, en el resumen final de un run `pasa`, que corra
  `/zero-archive <slug>` después de commitear, y nunca dice que el store se
  actualizó.

El prompt pierde las salidas del tipo "cuando el comando esté disponible" que
dejaban saltear los gates: el `validate` corre siempre después de plan (un
error repite plan una vez), el `checkpoint` antes de la primera tanda de build de
cada ronda y la tabla de `cost` va en el resumen final, como antes.

## [0.1.88] - 2026-10-09

### Fixed — NODD frenaba al veredicto y un validador quisquilloso hacía repetir el plan

Dos desperdicios que se vieron en la corrida real de punta a punta del 5/10:

- **El veredicto no tenía cómo declararse a NODD.** No tiene herramienta de
  escritura, así que su informe y la copia temporal donde prueba mutaciones los
  escribe por bash, y NODD los frenó 4 veces con "no route has been declared".
  Ahora recibe `nodd_declare`, igual que las fases que escriben, y su prompt le
  dice cómo declararse (`change` + `inline`, nombrando su archivo de salida). La
  declaración no lo habilita a tocar código: las mutaciones van sobre una copia
  en `mktemp -d`, fuera del proyecto.
- **`/zero-validate` daba `missing-evidence` falso** cuando el plan escribía la
  evidencia en sub-viñetas debajo de `- evidence:`, porque leía sólo ese renglón.
  Eso obligó a correr el plan entero una segunda vez. Ahora junta las
  sub-viñetas, igual que ya hacía con `files:`. El mod forge de Claude Code
  recibió el mismo arreglo.

## [0.1.87] - 2026-10-05

### Fixed — `/forge` frenaba siempre después de explore con pi-subagents 0.70

pi-subagents 0.70 nombra los artefactos de un workflow de un solo hijo sin
índice (`<child>_zero-explore_meta.json`), y el ledger sólo buscaba el nombre con
`_0_`. Sin `outputPath`, la acción `findings` fallaba con "Explore output receipt
unavailable; blocked handoff" y ningún run pasaba de explore. Tampoco se
registraba el costo de ninguna fase. Ahora se buscan los dos nombres. Lo
encontró una corrida real de punta a punta, no un test.

## [0.1.86] - 2026-10-05

### Fixed — `/forge --continue` adopta el handoff de NODD

`/nodd-promote <slug>` escribe sólo `.sdd/<slug>/requirements.md` y dice que se
siga con `/forge --continue <slug>`. Ese `--continue` llamaba a `resume`, que no
encontraba `execution.json` y frenaba el run como legacy bloqueado: el handoff
nunca funcionaba. Ahora sigue el contrato compartido con el mod forge
(`docs/forge-contract.md`, "Handoff desde NODD").

- **Acción nueva `adopt` en `zero_execution`** (`slug`). Sólo acepta un handoff
  de NODD: `requirements.md` con la línea `Promoted from the NODD run`, sin
  `execution.json` ni `run.json`, sin `design.md` ni `tasks.md` y sin
  `request.md`. Hace lo mismo que `start` (ledger, puntero `execution.json`,
  modelos del momento), con `request.md` = los bytes exactos de
  `requirements.md` escritos con `wx`, y devuelve `adopted: true` y
  `resumeAt: "explore"`. Cualquier otra cosa la rechaza con un error claro y sin
  escribir nada; una segunda llamada falla porque la identidad ya existe.
- **`resume` nombra el handoff.** Sobre un handoff sin adoptar el error dice que
  se llame a `adopt`. Un directorio legacy sin identidad que no es handoff sigue
  frenando como antes.
- **El orquestador adopta en vez de frenar.** Se saltea clarify (sin línea
  `Size:` ni aviso de NODD), arranca en explore y sigue con plan, analyze, build y
  veredicto con los mismos topes. Los briefs de explore y plan nombran
  `requirements.md` y aclaran que lo de "Already resolved — do not redo" es
  contexto ya hecho, no trabajo. `--continue` sin slug lo cuenta como run sin
  terminar (`nodd-handoff`).
- **Un `requirements.md` de NODD no es una spec legacy.** El fallback legacy de
  0.1.85 lo tomaba como spec y mandaba el run a plan sin explore; ahora el
  algoritmo de reanudación lo ignora, así que un handoff adoptado que se cortó
  antes de `spec.md` vuelve a explore, no a plan.

## [0.1.85] - 2026-10-05

### Added — tandas paralelas en build y el veredicto queda en disco

Las dos cosas siguen el contrato compartido con el mod forge de Claude Code
(`docs/forge-contract.md`): mismo algoritmo de tandas, mismos archivos por ronda.

- **Tandas paralelas (`[P]`).** El plan ya marcaba tareas con `[P]`, pero nada
  las leía. `extensions/zero-waves.ts` calcula la próxima tanda por código: arranca
  con la primera tarea elegible, que tiene que tener `[P]`, y suma hasta 3 tareas
  `[P]` con las dependencias ya en `[x]` y `files:` que no se pisan (se comparan
  sin `(new)` y contra el code root). Una tanda de una sola tarea vuelve al loteo
  de siempre (4 tareas u 800 líneas), pero el lote se corta antes de una tarea
  `[P]` que, con las siguientes, podría abrir una tanda de 2 o más: si no, un
  lote secuencial se comía las `[P]` y nunca corrían en paralelo. Sin ningún
  `[P]`, nada cambia.
- **Tres acciones nuevas en `zero_execution`.** `wave` devuelve el próximo paso
  (`parallel`, `sequential`, `done` o `blocked`) y cuántos quedan. `wave-close`
  verifica cada hijo de la tanda con el mismo reconcile de siempre, tilda `[x]`
  sólo las tareas entregadas y aceptadas, pega cada `tdd-evidence/<T###>.md` en
  `tdd-evidence.md` en orden de id, y devuelve las que fallaron para reintentarlas
  solas. `batch-close` deja el sobre de cada lote secuencial en `build-r<N>.md`.
  Todo bajo el lock del ledger, con escrituras atómicas e idempotentes.
- **Cada hijo de una tanda es su propio workflow async**, con su attempt y su
  attach: la regla de un hijo por workflow del ledger se mantiene. Sin `runs.all`
  y sin worktrees: los hijos comparten el checkout, no tocan `tasks.md` ni
  `tdd-evidence.md` y corren sólo sus tests focalizados.
- **`veredicto-r<N>.md` en disco.** `round` recibe el `attemptId` del veredicto,
  escribe el archivo desde la salida confirmada del hijo y rechaza un veredicto
  que contradiga su línea final `VEREDICTO: …`. El hijo no lo escribe.
- `parseTasks` reporta `done` y `parallel` y saca `[x]` y `[P]` del título.
  Reconoce `### T001 — [x] Título`, la forma con la que build tilda de verdad.

### Added — clarify mide el pedido y recomienda NODD para lo chico

También sigue `docs/forge-contract.md` (sección "Tamaño del pedido").

- **`Size: small` o `Size: normal` en `clarifications.md`.** clarify escribe la
  línea en todos los runs. Es `small` sólo para un cambio de un paso que no
  amerita spec (typo, renombre, estilo, fix de una línea, ajuste de config) en
  uno o dos archivos y sin comportamiento nuevo. Ante la duda, `normal`; si
  falta la línea, también.
- **Con `small`, el orquestador avisa una sola vez** que con NODD
  (`npm i @gonrocca/nodd`) se hace directo y con los tests corridos de verdad.
  En interactivo va en la pausa después de clarify, antes de `¿Continuamos?`;
  en automático se dice y el run sigue. El resumen final lo repite en una
  línea. Nunca bloquea, no cambia la ruta ni saltea fases.
- El skill `sdd-routing` aclara que el trabajo chico del día a día se atiende
  normal (es terreno de NODD si está instalado), y el README suma "zero or
  NODD?": features con zero, lo chico con NODD.

### Fixed — el resume buscaba un archivo que plan ya no escribe

El algoritmo de resume esperaba `.sdd/<slug>/requirements.md`, pero plan escribe
`spec.md`: un run con el plan completo se reanudaba como `no-plan` y volvía a
explorar. Ahora busca `spec.md` y acepta `requirements.md` sólo para runs viejos.
La prueba de un `pasa` previo mira primero `rounds.json` + `veredicto-r<N>.md` y
recién después Cortex y `~/.pi/zero-runs.jsonl`.

## [0.1.84] - 2026-09-27

### Fixed — el autotune aprende de lo que pasó, no de lo que el modelo tipeó

Dos acciones nuevas en la tool `zero_execution`, y el orquestador pasa a usarlas:

- **`round`** registra el veredicto de cada ronda en `.sdd/<slug>/rounds.json` y
  devuelve `proceed` / `done` / `cap-reached`. Antes el prompt pedía correr
  `/zero-rounds record`, un comando de usuario que el modelo no puede invocar:
  sólo 1 de 119 runs de esta máquina tenía `rounds.json`. El cap sale de
  `.sdd/config.json` (default 3), igual que en `/zero-rounds`.
- **`finish`** escribe la única línea `RunRecord` v2 en `~/.pi/zero-runs.jsonl`,
  con los modelos por fase capturados de `~/.pi/zero.json` en `start` (un cambio
  de perfil a mitad del run no reescribe la historia) y los veredictos de
  `rounds.json`. Es idempotente, y si falta el modelo de una fase no escribe nada
  antes que adivinar. Antes el modelo tipeaba la línea a mano y metieron basura
  en `model`, como `"orchestrator (subagentes bloqueados por NODD)"`.

El orquestador pierde la plantilla de la línea escrita a mano (5.912 palabras,
antes 6.145). Carga de la extensión sin cambio medible (mediana 1,7 → 2,2 ms).

## [0.1.83] - 2026-09-27

### Performance — menos trabajo por token y por frame

Medido con la sesión real más grande de la máquina (14.167 entradas, 49 MB).

- **HUD: no se redibuja en cada token.** Escuchaba `message_update`, que pi
  emite por cada token streameado, y en cada uno recorría la sesión entera
  (~0,95 ms) y llamaba a `ctx.getContextUsage()`, que reconstruye la proyección
  completa de la sesión en pi. Nada de lo que muestra el HUD cambia a mitad del
  stream: ahora se actualiza en `message_end`, una vez por mensaje.
- **HUD: el uso de la sesión se suma incrementalmente.** Sólo las entradas
  nuevas; se recuenta desde cero ante otro session manager, otro session id
  (switch/fork/branch) o una lista más corta. Mismo total que el cálculo
  completo, verificado entrada por entrada. De ~0,95 ms a ~0,38 ms por render
  (lo que queda es el `getEntries()` de pi).
- **Panel `ZERO activity`: caché de render.** pi pide `render(width)` en cada
  frame; el panel sólo cambia en eventos de tool/fase. Mismas líneas mientras no
  cambien el estado ni el ancho: de ~45 µs a ~6 ns por frame.

Medido y sin cambios, porque ya están bien: carga de zero-pi ~49 ms y de NODD
~14 ms con la caché de jiti; NODD ~0,1 ms por tool call, sin crecer con la
sesión (1.500 llamadas); `working-phrases` rota la frase cada 2,4 s.

## [0.1.82] - 2026-09-27

### Fixed — el panel `ZERO activity` salía roto en `tuiMode: fullscreen`

El panel se entregaba como `string[]` armado a `stdout.columns - 2`, un margen
medido en la TUI clásica de pi 0.84. En el modo fullscreen de pi 0.87 el dock
renderiza a otro ancho, pi envolvía cada línea y la caja de 4 filas salía como
8, con las esquinas y los bordes sueltos. Ahora el panel es un componente: pi le
pide `render(width)` en cada frame con el ancho real, así que no hay nada que
adivinar y cierra en cualquier modo y tamaño. Se va el redibujo manual en
`resize` y `widgetWidth()`, que ya no hacen falta. Verificado renderizando con
`Container`/`VStack` de pi-tui: 4 filas al ancho exacto a 80, 118 y 153
columnas; el camino viejo da 8 filas con sólo 1 columna de diferencia.

## [0.1.81] - 2026-09-27

### Fixed

- **Forge con NODD.** Los subagentes que escriben (`zero-clarify`, `zero-plan`,
  `zero-analyze`, `zero-build`) reciben `nodd_declare` cuando `@gonrocca/nodd`
  está en `~/.pi/agent/settings.json`, y su prompt les pide declarar los
  archivos antes de escribir. El estado de NODD es por proceso: la declaración
  del orquestador no llegaba al hijo, y su primer write se rechazaba sin remedio
  alcanzable. Sin NODD no se agrega (pi-subagents falla si `tools:` nombra una
  tool que no existe). Verificado con `zero-build` async: declara, edita el
  archivo declarado tras 6 lecturas, y NODD rechaza uno no declarado.
- **Slugs que salían de `.sdd/`.** Los 10 comandos que reciben un slug
  (`/zero-archive`, `/zero-branch`, `/zero-checkpoint`, `/zero-diff`,
  `/zero-git-validate`, `/zero-issue`, `/zero-pr`, `/zero-rounds`,
  `/zero-sync`, `/zero-validate`) rechazan uno con `/`, `\`, `..` o que empiece
  con `.`. `/zero-archive ../x` renombraba una carpeta fuera de `.sdd/`. Se
  rechaza, no se limpia: un slug corregido en silencio actuaría sobre otro run.
  Los puntos internos siguen valiendo (`fix-v1.2`).
- **Resume en Linux/macOS.** Los bloques de restauración de
  `.pi/zero-resume.md` decían `powershell` siempre; ahora `bash` fuera de
  Windows, igual que el quoting que ya hacía `quoteShellArg`.

## [0.1.80] - 2026-09-27

### Fixed — el panel `ZERO activity` se redibuja al cambiar el tamaño de la terminal

`setWidget` guarda las líneas y no las vuelve a pedir en un resize: un panel
enmarcado a 152 columnas conservaba esas líneas al achicar la ventana y pi las
envolvía, así que la caja de 4 filas salía como 9 con las esquinas sueltas.
Ahora se redibuja en `resize` (agrupado a 60 ms, sólo con el panel en pantalla)
y el listener se saca en `session_shutdown`.

### Changed

- CI del paquete en Node 22 y 24 (Node 20 no tiene `--experimental-strip-types`).

## [0.1.79] - 2026-09-15

### Fixed — todos los bloques de zero se adaptan a la terminal

pi no tiene ventanas: `ctx.ui.custom()` da `render(width)` y `ctx.ui.setWidget()`
toma un `string[]` pelado. pi imprime esas líneas tal cual y **no las recorta**,
así que cada bloque tiene que caber solo. Varios no cabían.

- **Nuevo `extensions/zero-tui-layout.ts`**, único lugar donde vive el cálculo:
  `visibleWidth` / `truncateToWidth` por celdas reales (CJK y emoji = 2, marcas
  combinantes = 0, nunca parte un par surrogate, cierra el ANSI que cortó),
  `padToWidth`, `windowRows` (ventana centrada en el cursor), `usableRows` y
  `fitRows`. Adopta los helpers de pi-tui cuando existen (`setWidthFns`).
- **`/zero-models`**: el picker devolvía una línea por perfil — con 52 perfiles
  eran 61 líneas y la terminal le comía el techo (borde y título). Ahora la
  lista se **enventana a lo que entra**, el cursor queda siempre visible y lo
  que no entró se anuncia como `↑ N más` / `↓ N más`. El panel de menú deja de
  estar clavado en 52 columnas: se **dimensiona por su contenido** y reparte con
  la vista previa, así en una terminal ancha ya no corta los nombres al medio.
  El corte, cuando hace falta, se marca con `…` y se mide por celdas.
- **Panel `ZERO activity`**: estaba fijo en 72 columnas, con el borde de arriba
  y el de abajo de **anchos distintos** (72 vs 74) y sin borde derecho en las
  filas de contenido. Ahora cierra la caja y recorta la lista de tools en vez de
  desbordar; bajo 24 columnas cae a una sola línea de estado.
  El ancho **no es el de la terminal**: `setWidget(key, string[])` envuelve cada
  línea en `new Text(line, 1, 0)`, que renderiza a `width - paddingX * 2` y
  **envuelve** lo que sobra en vez de recortarlo (`interactive-mode.js`,
  `setExtensionWidget`; pi-coding-agent 0.84.2). Una línea del ancho exacto de la
  terminal salía como dos, y por eso la caja aparecía descuajeringada con las
  esquinas en renglones sueltos. El presupuesto real es `columnas - 2`, expuesto
  como `widgetWidth()`. `setStatus` no tiene ese margen — el footer trunca a
  `width` por su cuenta — y `ui.custom()` tampoco: el componente se agrega
  directo al container y recibe el ancho entero.
- **Fences de código**: las líneas de código salían sin recortar, así que un
  comando largo desbordaba, envolvía y rompía la caja. El fence ahora se
  **dimensiona por el código** (el tope de lectura de 96 columnas crece si hay
  lugar en la terminal) y recorta marcando con `…` solo lo que de verdad no
  entra. El módulo pasa a importar pi-tui dinámicamente, como
  `zero-pretty-tool-cards.ts`, y expone `fenceWidth` / `fenceBody` testeables.
- **HUD / status line**: no miraba el ancho nunca. Ahora **degrada de preset**
  (`full` → `compact` → `minimal`) antes de recortar, así pierde segmentos
  enteros en vez de cortar un número a la mitad.
- **Banner**: en una terminal de exactamente 64 columnas emitía una línea de
  **65** — el umbral estaba hardcodeado en 64 y el logo mide 65. El umbral ahora
  sale del arte, y `center()` nunca devuelve más ancho del que le dieron.

### Changed — primera tanda de eficiencia de Forge

- Identidad durable por cwd/UUID, intentos y receipts async explícitos mediante
  `zero_execution`; `/zero-cost` deja de atribuir por task/slug global, muestra
  cache read/write y cobertura parcial. Solo hijos registrados, no costo padre.
- Contexto fresh explícito por workflow/fase/lote y defensa en agentes; request
  verbatim y findings persistidos por runtime + tool del padre sin quitar bash
  a explore. Gates y capacidades de calidad se conservan.
- TDD acumulativo en disco, sin duplicar la tabla en envelopes; reviewer sigue
  ejecutando tests. Veredicto no escribe el log terminal de autotune.
- Cap durable separado de dos decisiones analyze/replan: stop en la segunda,
  idempotencia por intento y resume sin reset; corrupción falla cerrado.
- Sin cambios de modelos/thinking/config, sin medición de ahorro ni A/B.

## [0.1.78] - 2026-09-08

### Added — contador de rondas durable (`/zero-rounds`)

- Nuevo comando **`/zero-rounds [status|record <verdicto>|reset] [<slug>] [--cap N] [--json]`**: lleva las rondas build/veredicto en `.sdd/<slug>/rounds.json` y devuelve el estado de ruteo `proceed` / `cap-reached` / `done`. El cap sale de `.sdd/config.json` (`rounds.cap`, default 3) la primera vez que el run registra una ronda y queda fijo para ese run.
- `.sdd/config.json` acepta el bloque `rounds: { cap }`; `loadSddConfig` lo valida (ignora valores no numéricos o ≤ 0).
- El orquestador registra cada veredicto y **rutea por el estado devuelto**, no por un contador propio. Al reanudar recupera lo gastado con `/zero-rounds status`: hasta ahora un run interrumpido volvía a arrancar el contador en 1 y se compraba un cap nuevo. Un run sin ledger (previo a este cambio, o con el comando ausente) degrada al comportamiento viejo y el orquestador lo dice en el anuncio del resume.
- Los loops de gate (`clarify`, `/zero-validate`, `analyze`) siguen sin contar como rondas y no se registran.

### Added — gate de resultado de fase

- Nueva sección `## Phase result gate` en el orquestador: antes de lanzar la fase siguiente se verifica que los artefactos declarados existan y estén completos, que el envelope reporte éxito y que las referencias concretas resuelvan. Ante una falla se re-corre esa misma fase una vez nombrando el defecto; si falla dos veces el run para y reporta. El re-run del gate no es una ronda y no toca el cap.

### Changed — clarify cubre la superficie de producto

- La fase `clarify` ahora recorre explícitamente problema de negocio, usuarios y situación, reglas, outcome observable, edge cases, no-goals y tradeoff aceptado: cada ítem se responde, se registra como supuesto o se declara fuera de alcance. Mantiene el sesgo a asumir en vez de preguntar; las preguntas de mecánica del harness (comando de tests, forma del PR, presupuesto de líneas) siguen prohibidas en esa fase.


## [0.1.74] - 2026-08-25

### Fixed — tool cards crashed pi in narrow panes

- `patchToolCards` pedía el render interno con `Math.max(24, width - 4)`: ese piso de 24 celdas ignoraba el ancho real, así que en un pane angosto las tarjetas se dibujaban más anchas que la terminal y pi-tui abortaba el proceso entero con `Rendered line 6236 exceeds terminal width (24 > 15)`. Ahora el render interno nunca pide más de lo que mide la terminal (`width - 4` sólo cuando entra el marco).
- `frameToolCard` recorta también las tarjetas sin marco (`width < 28`). Ese camino devolvía el render crudo sin pasar por `padAnsi`, así que era el único que no garantizaba el ancho.
- Tests de regresión: render parcheado a 8/15/24/27/28/40/80 columnas y `frameToolCard` angosto.

### Nota

- 0.1.73 (arreglo del borde del input box en terminales angostas) nunca se publicó a npm; sus cambios viajan en esta versión.

## [0.1.72] - 2026-07-13

### Added — ZERO tool cards + theme pack

- Published `extensions/zero-pretty-tool-cards.ts`: pi tool executions render as ZERO-styled cards with status glyphs, title metadata, violet borders, and padded content.
- Added `extensions/zero-theme.ts` and packaged themes `zero-sith`, `zero-saiyan`, `zero-matrix`, and `zero-cyberpunk` for quick switching with `/zero-theme <alias>`.
- Code fences hide empty HTML comment separators via the shared `extensions/markdown-cleanup.ts` helper — now included in `files` (its absence broke the published code-fences extension import in 0.1.71).
- The activity panel only tracks tools while `/forge`/SDD work is active, so ordinary tool calls no longer show SDD phases.

### Fixed — tool cards crashed pi on emoji/CJK content

- Tool cards now measure and truncate with pi-tui's real `visibleWidth`/`truncateToWidth` (injected at register time) instead of counting UTF-16 code units. Wide glyphs (✅, ❌, CJK) count 1 code unit but render 2 cells, so padded lines could exceed the terminal width and crash pi's renderer with `Rendered line N exceeds terminal width`.
- Card titles wider than the terminal are clamped for the same reason.
- Regression tests cover emoji/CJK content and oversized titles measured with a pi-tui-like double-width rule.

## [0.1.71] - 2026-07-09

### Added — GPT‑5.6 (Codex) model support

- Autotune's tier ladder is now family-aware: OpenAI's GPT‑5.6 family (GA 2026‑07‑09) classifies as `luna` < `terra` < `sol`, and `stepUp` never crosses families — a Codex phase steps up to a bigger GPT model, never onto a Claude one (and vice versa).
- `/zero-models` fallback list (used when pi's registry is unavailable) now offers `gpt-5.6-sol`, `gpt-5.6-terra`, and `gpt-5.6-luna`.

## [0.1.70] - 2026-07-08

### Changed — richer `zero-omp-neon` theme colours

- Added the packaged `themes/zero-omp-neon.json` theme and updated the active local copy.
- Rebalanced the palette so tool cards, prose, links/paths, titles, code, borders, and status glyphs no longer collapse into the same green/gold range: navy/violet panels, cyan links, gold titles, mint code/success, rose errors, and lila-grey prose.

## [0.1.69] - 2026-07-08

### Fixed — working spinner survives UI resets

- Reinstalled the themed working spinner on `before_agent_start` and `agent_start`, not only on `session_start`, so the ZERO/OMP-style symbol survives pi UI resets, reloads, and session rebinds.
- Added a regression test that verifies the working-phrase extension reinstalls the spinner before and during each agent run.

## [0.1.68] - 2026-07-08

### Added — live activity panel

- Added `extensions/zero-activity-panel.ts`, a compact widget above the prompt with `/forge` phase progress (`clarify → explore → plan → analyze → build → veredicto`) and recent tool cards.
- The panel uses pi's public `ctx.ui.setWidget()` API: it tracks `tool_execution_start` / `tool_execution_end`, highlights the active SDD phase, and summarizes recent tools with running/ok/error glyphs.
- Documented the visual chrome surfaces in README: bottom ZERO HUD vs transient activity panel vs prompt box vs code fences vs working phrases, including `/zero-hud` presets and reload instructions.

## [0.1.67] - 2026-07-08

### Changed — more working phrases

- Expanded the working-phrase ticker with Star Wars and Dragon Ball Z flavored lines: Force/saber/hyperspace/Jedi council plus ki/Super Saiyajin/Genkidama/Kamehameha/Shenlong variants.

## [0.1.66] - 2026-07-08

### Added — prettier pi chrome

- Added `extensions/zero-pretty-input-box.ts`, an OMP-inspired prompt box with rounded Unicode corners, side borders, and ZERO-themed chips (`π • ZERO • prompt`, `Enter ↵`, `ctrl+j newline`).
- Added `extensions/zero-pretty-code-fences.ts`, replacing raw markdown fences like ```txt / ```json with bordered code panels and language badges.
- Expanded `extensions/working-phrases.ts` with a larger ZERO/SDD/rioplatense phrase pool for the tiny working indicator (`Procesando… (esc)`), plus more tool-aware labels for tests, package work, git, browser, memory, and screenshots.

## [0.1.65] - 2026-07-08

### Added — ZERO HUD segmented footer

- Added `extensions/zero-hud.ts`, an OMP-inspired segmented footer for pi: `ZERO ▸ phase ▸ model ▸ tokens ▸ cost ▸ diff ▸ ctx ▸ git`.
- The HUD detects `/forge`/SDD input plus `zero-*` subagent calls and surfaces the current SDD phase in the footer.
- New `/zero-hud` command previews or switches runtime presets: `compact`, `minimal`, `full`, `ascii`, `off`, and `on`; `ZERO_HUD_PRESET` sets the startup default.
- Package loading now uses `zero-hud.ts` instead of the older one-piece `zero-statusline.ts` extension; the old file remains shipped for backwards-compatible imports/tests.

## [0.1.64] - 2026-07-07

### Fixed — `/zero-models` picker dead arrows/Esc under the kitty keyboard protocol

- The interactive `/zero-models` picker compared raw stdin bytes against the
  legacy ANSI sequences only (`\x1b[A`, `\x1b[B`, bare `\x1b`). pi-tui
  negotiates kitty keyboard protocol flags 7, and a granting terminal
  (Ghostty, kitty, …) then encodes arrows as `CSI 1;1:1 A/B` and Esc as
  `CSI 27 u` — so navigation and Esc were completely dead there while Enter
  kept working. Keystroke decoding now lives in the pure module as
  `decodeKey()`, which accepts the legacy, SS3 (application cursor mode) and
  kitty forms, navigates on kitty repeats (holding an arrow scrolls), and
  ignores key releases. Captured-from-Ghostty sequences are pinned in the
  unit tests.

## [0.1.63] - 2026-07-03

### Fixed — `/forge` final cost report and clearer `/zero-cost` misses

- The `/forge` orchestration prompt now invokes `/zero-cost <slug>`
  automatically at terminal run end and includes the best-effort cost table in
  the final summary. Users no longer need to remember a second command after a
  successful or capped SDD run.
- `/zero-cost` now also reads project-local `.pi-subagents/artifacts/` from the
  current cwd and its parents, so manually delegated zero phase runs can be
  reported when their metadata did not land under pi's native session folder.
- Missing-cost messages now explain what was searched and the common causes:
  wrong slug, run executed outside native `/forge`, missing `*_meta.json`, or
  manual artifacts living under another cwd.

## [0.1.62] - 2026-07-03

### Changed — README/docs sync for the six-phase pipeline

- Added a README quick start that reflects the current recommended path after
  install: `/zero-doctor` preflight, optional `/zero-models` tuning,
  `/forge <feature>`, then `/zero-cost [slug]` for the cost report.
- Documented the predictable `.sdd/<slug>/` paper trail for six-phase runs:
  `clarifications.md`, `findings.md`, plan artifacts, `checklist.md`, and
  `tdd-evidence.md` when Strict TDD engages.
- Corrected stale README copy: the startup banner is sunset-themed now, and the
  unpublished CI workflow claim was replaced with explicit local release checks
  (`npm test` + `npm run pack-check`).

## [0.1.61] - 2026-07-03

### Changed — token diet for phase sub-agents

- Generated `zero-*` sub-agents no longer inherit the user's global project
  context (`inheritProjectContext: false`). The global `AGENTS.md` (often
  10k+ tokens) was re-sent to every phase; project conventions now come from
  the repo's own `AGENTS.md`/`CLAUDE.md`, which the explore and build prompts
  skim once.
- Every generated agent now carries an explicit `thinking:` level. A valid
  `zero.json` entry still wins; a missing or invalid entry falls back to the
  new package defaults (`DEFAULT_THINKING`: clarify `medium`, explore `high`,
  plan `high`, analyze `high`, build `high`, veredicto `xhigh`) instead of
  silently inheriting the session-wide `defaultThinkingLevel`.
- The explore prompt's soft turn gauge is now a numeric **exploration budget**:
  20 tool calls for a localized change / 40 for a cross-cutting one, a
  mid-budget stop check, a mandatory `Budget exceeded: <reason>` line in
  `findings.md` when going over, and a `## Unknowns` section instead of
  open-ended reading.
- The build prompt points the sub-agent at the repo's own
  `AGENTS.md`/`CLAUDE.md` for project conventions.

### Security

- The user's global project context — which can contain real credentials — is
  no longer injected into any phase sub-agent (and therefore no longer persists
  in sub-agent sessions, artifacts, or third-party provider requests for a
  configured phase model).

## [0.1.60] - 2026-07-03

### Added — automatic clarify + analyze gates in `/forge`

- `/forge` now drives a six-phase automatic pipeline:
  **clarify → explore → plan → analyze → build → veredicto**. Both new gates run
  automatically — no extra slash command in the normal flow (any manual form is
  a debug override only).
- **clarify** is the pre-explore gate: the generated `zero-clarify` sub-agent
  records de-risking assumptions in `.sdd/<slug>/clarifications.md` and stops
  only on genuinely blocking ambiguity, biasing toward recorded assumptions.
- **analyze** is the post-plan readiness gate: after the structural
  `/zero-validate`, the generated `zero-analyze` sub-agent writes
  `.sdd/<slug>/checklist.md` with `Decision: continue` or `Decision: replan`.
  A `replan` re-runs plan with concrete defects, re-validates, and re-runs
  analyze before build. Neither gate counts as a build/veredicto round.
- Both gate sub-agents may write only their own `.sdd/<slug>/` artifacts and are
  forbidden from editing product code; their tool profiles are minimal and
  `completionGuard` stays `false` (build remains the only implementation phase).
- `/zero-models` now configures all six phases (direct assignment and the
  interactive picker), in pipeline order, with defaults `clarify:
  claude-haiku-4-5` and `analyze: claude-opus-4-8`.
- Diagnostics and reporting follow the expanded pipeline: `/zero-doctor` checks
  for the generated `zero-clarify.md`/`zero-analyze.md` agents and validates the
  six-phase model config, `/zero-cost` maps and orders the gate sub-agents, the
  working-phrase ticker labels `zero-clarify`/`zero-analyze`, and the startup
  banner no longer advertises the old four-phase-only flow.

### Compatibility

- Existing `~/.pi/zero.json` files that list only the original four phases stay
  valid — the gates fall back to defaults in memory until a value is saved.
- Run-metrics stay backward-compatible: `~/.pi/zero-runs.jsonl` keeps `explore`,
  `plan`, `build`, and `veredicto` as its required phases. Old v1/v2 records
  still parse, and records carrying extra `phases.clarify`/`phases.analyze`
  keys are tolerated. Autotune attribution stays limited to `build`
  (`corregir`) and `plan` (`replantear`); the gates are never adjusted.

## [0.1.59] - 2026-07-03

### Added — phase safety, dependency graph, cost-aware autotune, checkpoints

- Generated `zero-*` sub-agent definitions now include phase-specific
  `tools:` frontmatter. `zero-explore` and `zero-veredicto` get read-only
  builtin tools (`read`, `bash`), `zero-plan` can write SDD artifacts, and
  `zero-build` remains the only phase with the full code-editing tool set.
  Non-build phases also set `completionGuard: false` so bash-enabled validators
  are not treated as implementation agents by pi-subagents.
- `tasks.md` is now validated as a dependency-aware task graph. Every task must
  include `depends: []` or earlier task ids; `/zero-validate` catches missing,
  unknown, self, and forward dependencies. The plan and build prompts now use
  those edges to keep task ordering, batching, and `[P]` parallel markers honest.
- Autotune can now be cost-aware. Optional `~/.pi/zero.json` key
  `autotuneBudget.maxPhaseCostUsd` uses the `/zero-cost` meta stream to suppress
  a model step-up when the current phase/model is already above the configured
  average USD ceiling with enough samples (`minSamples`, default 3).
- New command **`/zero-checkpoint [slug] [--json]`** writes patch-based
  checkpoints to `.sdd/<slug>/checkpoints/<id>/` (`diff.patch`, `status.txt`,
  `head.txt`, `meta.json`, and a review-before-running `restore.sh`). The
  orchestrator prompt now creates a checkpoint before risky build batches when
  the command is available.

### Changed — stronger orchestration gates

- The orchestrator now runs `/zero-validate <slug>` after plan and treats
  structural defects as a plan failure before build. Build batching is now
  dependency-aware: tasks are eligible only when their `depends:` prerequisites
  are already checked or included earlier in the same contiguous batch.

## [0.1.58] - 2026-07-03

### Added — `/zero-doctor` preflight diagnostics

- New command **`/zero-doctor`** checks the local zero-pi setup before a run:
  package manifest, Node version, `~/.pi/agent/settings.json`, `pi-subagents`,
  generated zero phase agents and Strict TDD support modules, `~/.pi/zero.json`
  model config, optional `.sdd/config.json`, `~/.pi/zero-runs.jsonl`, git
  remote, and `gh auth`. It reports `ok / warn / fail` with concrete hints
  (for example `pi install npm:pi-subagents` or "restart pi" when generated
  agents are missing).

### Fixed — `/zero-models` rejects invalid direct assignments

- Direct `/zero-models <phase>=...` assignments now validate against pi's model
  registry when it is available. Unknown providers, provider/model mismatches,
  and ambiguous bare model ids (for example model ids exposed by more than one
  provider) fail fast and write nothing. If pi does not expose a registry in the
  current context, zero-pi preserves the previous permissive behavior so tests
  and headless runs remain compatible.
- README no longer advertises a non-existent "Skill auto-learning" feature; it
  now documents the real `sdd-routing` skill and the new `/zero-doctor` command.

## [0.1.57] - 2026-06-30

### Added — `/zero-cost` run cost report

- New read-only command **`/zero-cost [slug]`** that aggregates the sub-agent
  `meta.json` files a `/forge` run writes (under
  `~/.pi/agent/sessions/*/subagent-artifacts/`) into a per-phase table —
  tokens (in / out / cache), USD cost, duration, and tool-count — plus a run
  total. `/zero-cost <slug>` reports that run; `/zero-cost` with no argument
  reports the most recent run. `~/.pi/zero-runs.jsonl` records the verdict and
  per-phase model but never cost, so this fills the only-by-hand gap of
  "what did this run cost, by phase?".
- Purely additive: no schema change, no pipeline change. The pure module
  `zero-cost.ts` (phase mapping, slug extraction, selection, aggregation,
  formatting) is fully unit-tested (+12 tests, 628 total); `zero-cost-extension.ts`
  globs the meta files and renders the report. Reuses the shared `formatTokens`
  helper (now shipped in the package).

## [0.1.56] - 2026-06-29

### Added — `zero-sunset` theme

- New warm "sunset" theme (`themes/zero-sunset.json`): gold/coral/magenta
  accents over warm-dark panels, with one cool tone (`syntaxType`) kept for
  code legibility. Activate with `/theme zero-sunset`. The existing `zero-sdd`
  theme is left untouched.

### Changed — sunset startup banner & statusline

- The ZERO startup banner now renders in a sunset gradient (gold → peach →
  coral → rose → magenta → violet) via a multi-stop colour ramp, replacing the
  single-violet gradient. The violet base keeps the wordmark on-brand.
- The statusline footer adopts the sunset accents (model coral, tokens
  gold/peach, brand orchid). Diff and context-load colours stay semantic
  (mint/amber/rose), so `ctxColor` behaviour is unchanged.

## [0.1.55] - 2026-06-21

### Added — per-phase thinking (effort) level in `/zero-models`

- `/zero-models` now selects a **thinking level per SDD phase** alongside the
  model and provider. The six levels are pi's real ones —
  `off`, `minimal`, `low`, `medium`, `high`, `xhigh` — not Claude Code's
  `max`/`ultracode` (those belong to a different tool and are rejected
  everywhere).
- Interactive picker: after picking a phase's model, a new **thinking** screen
  offers the six levels. The model + provider + thinking are committed
  **atomically** — pressing Esc on the thinking screen leaves no half-committed
  model.
- Direct form: `/zero-models build=anthropic/claude-opus-4-8 thinking=high`, or
  the trailing shorthand `/zero-models build=anthropic/claude-opus-4-8 high`
  when the final token is one of the six levels. An invalid level
  (`thinking=max`) is rejected with usage help and writes nothing; an
  assignment with no thinking token preserves the phase's prior level.
- Persisted as a `thinking` map in `~/.pi/zero.json`, parallel to `models` and
  `providers`. `sdd-agents.ts` injects `thinking: <level>` into each generated
  sub-agent's frontmatter, so every phase runs at its configured effort.
- Backward-compatible: a phase with no thinking level emits **no** `thinking:`
  frontmatter (no aggressive default), and a legacy `"<model> <level>"` model
  string recovers the level only when it is one of the six valid ones. The
  picker state module stays pure (no `node:fs`, no pi-tui import). +17 tests
  (599 → 616).

## [0.1.54] - 2026-06-05

### Fixed — orchestrator: one archive command, not two half-described ones

- The `## Spec sync & archive` section mixed two commands: it told the
  orchestrator to invoke `/zero-archive` but then described every condition,
  guardrail, and success path in terms of `/zero-sync`, leaving the model unsure
  which to run after a `pasa` verdict. Both are real pi commands and overlap
  (`/zero-archive` already folds the delta itself via `mergeDelta`), so running
  `/zero-sync` *and* `/zero-archive` would merge twice.
- Rewrote the section (now `## Spec archive`) to drive a single command,
  **`/zero-archive`** — the robust successor that folds the delta, validates the
  `pasa` verdict + clean worktree, supports `--dry-run` / `--allow-dirty`, moves
  the run to `.sdd/archive/`, and rolls back on a mid-write failure. `/zero-sync`
  is noted as the older fold-only command, explicitly "never run both for the
  same run". Payload copy (claude-code / opencode) is intentionally unchanged:
  the `/zero-*` commands are pi-only extensions, so its orchestrator describes
  the fold as a manual step.

### Internal — prompt parity guard extended

- `src/payload/prompt-parity.test.ts` now also pins the spec-store discipline
  shared by both orchestrator copies — a canonical store, a fold only after a
  `pasa` verdict, and the archive trail — without pinning the command name,
  which legitimately differs by target.

## [0.1.53] - 2026-06-05

### Fixed — `/forge --continue` argument parsing

- `prompts/forge.md` now parses `--continue` the same robust way the zero
  integrator's `forge` command already did: `--continue` with no slug resumes
  the single unfinished run, `--continue <slug>` targets `.sdd/<slug>/` directly
  and reports `no such run: <slug>` (instead of silently starting a fresh run)
  when that directory is absent. Previously the pi copy only said "resume from
  `.sdd/<slug>/`" with no missing-run guard.

### Internal — prompt parity guard

- Added `src/payload/prompt-parity.test.ts` (zero integrator) pinning the shared
  **contract** invariants across both SDD prompt renderings — the pi copy
  (`packages/zero-pi/prompts/`) and the payload copy
  (`src/payload/assets/sdd/`). The two copies are intentionally not byte-equal
  (pi externalises Strict TDD to runtime `support/*.md` modules; the payload
  inlines it), so the test asserts the phase vocabulary, verdicts, artifact set,
  Review Workload budget, TDD cycle, and `--continue` affordance exist in both —
  catching future drift without forcing a single source that would break either
  target.

## [0.1.52] - 2026-06-02

### Added — Strict TDD in the SDD pipeline (ported from gentle-ai)

- Two new support modules drive a real test-first discipline through the
  build/veredicto phases:
  - `prompts/support/strict-tdd.md` — the **build** contract: RED → GREEN →
    TRIANGULATE → REFACTOR, a Safety Net for modified files, test-layer
    selection, pure-function preference, approval testing for refactors, the
    banned-assertion catalogue (tautologies, ghost loops, smoke-only tests,
    impl-detail/CSS assertions, mock-heavy tests), and a mandatory **TDD Cycle
    Evidence** table written to `.sdd/<slug>/tdd-evidence.md`.
  - `prompts/support/strict-tdd-verify.md` — the **veredicto** audit: verify the
    evidence table, cross-reference reported test files, re-run the tests, audit
    assertion quality, and map a failed audit to a `corregir` verdict.
- `extensions/sdd-config.ts`: new `tdd` block in `.sdd/config.json` —
  `{ mode: "strict" | "off", testCommand: string }`, defaulting to
  `strict` with auto-detected runner. Strict is **runtime-gated**: it only
  engages when a test runner exists and the change touches code, so docs/config
  changes and runner-less projects degrade gracefully.
- `extensions/sdd-agents.ts`: at load it now stages the two support modules to
  `~/.pi/agent/agents/zero/support/` (`SUPPORT_MODULES`, `supportModulesDir()`)
  so the `inheritSkills: false` `zero-build` / `zero-veredicto` sub-agents can
  `read` them at runtime. Best-effort: a copy failure falls back to the prompt's
  inline TDD contract.
- Phase prompts wired with a Strict TDD gate: `build.md` (resolve mode + runner
  + code-touch, then follow the module), `veredicto.md` (TDD audit → verdict),
  `plan.md` (TDD-shaped tasks pair a test file with each production file),
  `orchestrator.md` (`## Strict TDD forwarding`), and `forge.md`.
- 11 new tests (`sdd-config.test.ts` tdd defaults/overrides, `sdd-agents.test.ts`
  support-module exports).

## [0.1.49] - 2026-05-24

### Added — scan-guard: block filesystem-wide scans

- New extension `scan-guard` (`scan-guard.ts` pure logic + `scan-guard-extension.ts`
  wiring) hooks the `tool_call` event and **blocks** any shell command whose
  `find` / `grep -r` / `rg` is rooted at a filesystem root (`/`, a bare drive
  mount like `/c` or `C:\`, or `~`/`$HOME`), returning a reason that points the
  agent at the plan's code root. Scoped searches (`find /e/zero/.sdd …`, `rg foo
  src/`) are always allowed.
- Motivation: a `zero-veredicto` subagent ran `find / -maxdepth 12 …` to
  rediscover the code and wedged the whole pipeline for 6+ hours — on Windows
  that traversal hangs forever forcing OneDrive to hydrate cloud placeholders.
  The phase prompt already discouraged full-tree scans, but a prompt is not
  enforcement; this guard is. Degrades to "allow" on any internal error so it
  can never block a tool by accident or break a session.
- 23 new tests (`scan-guard.test.ts`, `scan-guard-extension.test.ts`).

### Changed — phase prompts hardened against full-tree scans

- `veredicto.md`: the "Locating the code" guidance is now a hard rule that
  forbids root-rooted `find`/`grep`/`rg`, explains the Windows/OneDrive hang,
  and adds a fallback for delta/forge runs with no `design.md` — read the code
  root from the `Code root:` line in `tasks.md` or the task input.
- `explore.md`: adds an explicit "scope every search to the project, never the
  filesystem root" rule.
- Same edits mirrored in the zero integrator assets (`src/payload/assets/sdd/phases/`).

## [0.1.48] - 2026-05-22

### Added — CI pipeline for zero-pi

- New GitHub Actions workflow `.github/workflows/zero-pi-ci.yml`: runs on push
  to `main` and PRs touching `packages/zero-pi/**`, matrix Node 20.x / 22.x,
  executes `npm test` and `npm run pack-check`.
- New `pack-check` script in `package.json` (`npm pack --dry-run`) used as the
  packaging gate before publish.
- README documents the CI gate under a new *Continuous integration* section.

SDD artifacts: `.sdd/zero-pi-improvements/`.

### autotune v2 — phase attribution (in progress)

Spec-driven work under `.sdd/autotune-phase-attribution/`. The SDD verdict
already names the culprit — a `corregir` blames `build`, a `replantear` blames
`plan` — so autotune will upgrade only the phase actually at fault instead of
every phase with tier headroom (v1's blunt behaviour). Requirements written;
design pending.

## [0.1.41] - 2026-05-19

### Changed — brand (www.ceroclawd.com) is violet

The `www.ceroclawd.com` brand in the statusline was amber; set to violet to
match the user's reference statusline. (Diff parsing unchanged — `+`/`-` from
`git diff --shortstat`, tracked-modified lines only.)

## [0.1.40] - 2026-05-19

### Fixed — statusline tokens were stuck at 0

`zero-statusline.ts` accumulated tokens from `message_update` events using
`usage.inputTokens` / `usage.outputTokens` — but pi names those fields
`usage.input` / `usage.output`, so the accumulator never added anything.
Replaced with `computeSessionTokens(sessionManager)` that sums assistant
input/output across `sessionManager.getEntries()` on every render — exactly
how pi's own footer computes the same numbers, and immune to streamed
`message_update` repeats double-counting. `readGit` also gained a
`process.cwd()` fallback so the branch shows even when `ctx.cwd` is absent.
New unit test covers the session-token sum (assistant-only, malformed
entries ignored, missing sessionManager → zeros).

## [0.1.39] - 2026-05-19

### Added — colored statusline footer (`zero-statusline.ts`)

New pi-managed footer status that shows, with the theme's colors:

  `claude-opus-4-7 · tok ↑12.3K ↓4.1K · diff +50/-12 · ctx 45% · master · www.ceroclawd.com`

Model in violet, tokens cyan/blue (cumulative for the session), git diff
mint/rose, context % mint→amber→rose by load, branch steel,
`www.ceroclawd.com` brand in amber. No timer — refreshes on `session_start`,
`model_select`, `message_update` (token usage), and `tool_execution_end`
(re-reads `git diff --shortstat`). Pure formatters (`formatTokenCount`,
`ctxColor`, `shortModel`, `composeStatusline`) exported and unit-tested.

## [0.1.38] - 2026-05-19

### Reverted — banner is a one-shot stdout write again

0.1.33–0.1.37 installed the banner as a pi-managed widget via
`ctx.ui.setWidget` so it would survive terminal resize. But pi positions
widgets **above the editor**, not at the top of the viewport — with a short
chat the banner ended up centered in the empty space between the chat and
the editor, not at the top. Reverted to a one-shot `process.stdout.write`
at extension load, so the banner sits at the top of the terminal scrollback
where a CLI startup banner belongs. Tradeoff: a terminal resize can scroll
it out of view (normal CLI behavior). pi has no `setHeader` / top-anchored
widget API, so this is the only way to put it at the top.

## [0.1.37] - 2026-05-19

### Changed — accent color is now violet

The `zero-sdd` theme's `accent` token was `cyan`. Set to `violet` (`#af8aff`)
so cursor, picker frame, highlighted rows and every other accent-tinted UI
element matches the banner — the "active typing zone" reads as violet without
having to recolor default text. `mdLink` / `toolTitle` / `syntaxFunction` etc.
still point at `cyan` directly so they keep their cyan tint.

## [0.1.36] - 2026-05-19

### Changed — your input messages are violet

The `zero-sdd` theme's `userMessageText` was `""` (default terminal white).
Set to `"violet"` (`#af8aff`) — the same brand color the banner uses — so
your typed messages stand out from the assistant's responses with a
consistent visual identity. Hot-reload picks it up automatically on a running
pi session; otherwise restart pi.

## [0.1.35] - 2026-05-19

### Note — accidental release without the theme change

Published by mistake during the 0.1.36 release flow: the version + this
changelog entry made it out, but the actual `themes/zero-sdd.json` edit did
not. Superseded by 0.1.36 — install that instead.

## [0.1.34] - 2026-05-19

### Fixed — banner widget no longer truncated

0.1.33's banner is 12 lines but pi's `setWidget` caps managed widgets at
`MAX_WIDGET_LINES = 10` — so the bottom ornament + the tagline were replaced
with `... (widget truncated)`. The wide layout is now exactly 10 lines (top
ornament + 7 logo rows + tag + bottom ornament) by dropping the two internal
blank-line paddings. Everything visible inside the cap.

## [0.1.33] - 2026-05-19

### Changed — banner survives resize (managed widget)

The ZERO banner used to be a one-shot `stdout.write` at extension load — it
sat in scrollback, so when the terminal resized (maximize/minimize) it
disappeared. It is now installed as a pi-managed widget above the editor via
`ctx.ui.setWidget`, hooked on `session_start` (fires on startup, reload, new,
resume, fork). pi owns the lines and redraws them on every resize, so the
banner stays put. Stays static (no animation timer), so the historical
re-render loop crash on pi 0.75.x cannot recur. Tradeoff: the banner is now
pinned above the editor for the whole session — it occupies ~12 rows
permanently instead of scrolling away. `ZERO_HEADER=off` still disables it.

## [0.1.32] - 2026-05-19

### Changed — the `/zero-models` picker draws a real bordered box

0.1.30's boxed picker used pi-tui's `Box`, which only pads (background +
padding) — no visible frame, so the panel rendered borderless. The picker now
draws a true 4-sided Unicode box (`┌─┐ │ └─┘`) around the panel, themed. As a
side effect `@earendil-works/pi-tui` is no longer imported at all — the
component renders its own lines — which removes the lazy dynamic-`import()`
workaround `zero-models.ts` carried for it.

## [0.1.31] - 2026-05-19

### Fixed — 0.1.30 shipped without `zero-models-picker.ts`

0.1.30 added `zero-models-picker.ts` (the picker's pure module, imported by
`zero-models.ts`) but the `package.json` `files` allowlist — which enumerates
extension files one by one — was not updated, so the file was omitted from the
published tarball. pi failed to load the `zero-models` extension with
`Cannot find module './zero-models-picker.ts'`. The file is now in `files`.

## [0.1.30] - 2026-05-19

### Changed — `/zero-models` interactive picker is now a boxed-window TUI

The no-arg `/zero-models` interactive flow was a chain of pi's flat
`ui.select`/`ui.input` prompts. It is now a single bordered panel rendered via
pi's `ctx.ui.custom()` + `@earendil-works/pi-tui` (`Box`/`Text`): a
"zero · modelos SDD" window with the four phases, the autotune entry, and
save/exit, navigated with the arrow keys, drilling phase → provider → model.
The picker's menu/navigation logic is a new pure, fully unit-tested module
(`zero-models-picker.ts`). The direct command forms
(`/zero-models <phase>=[<provider>/]<model>`, `/zero-models autotune=<mode>`)
are unchanged. Built via the SDD loop — spec/design/tasks under
`.sdd/zero-models-boxed-tui/`.

## [0.1.29] - 2026-05-19

### Added — the ZERO startup banner ships with zero-pi

The violet "ZERO SDD" ANSI-Shadow banner (`zero-banner.ts`) is now a zero-pi
package extension, so `pi install npm:@gonrocca/zero-pi` brings it — it was
previously a hand-placed standalone global extension. Static by design: drawn
once at load, no animation timer (an animated header spammed/crashed pi
0.75.x). Disable with `ZERO_HEADER=off`.

## [0.1.28] - 2026-05-19

### Removed — the startup banner

zero-pi no longer ships the `startup-banner.ts` extension (the Tetris-cell
`ZERO` banner). It collided with the standalone `zero-banner.ts` global pi
extension (`~/.pi/agent/extensions/`), rendering two banners at pi startup.
zero-pi now ships no banner of its own — `zero-banner.ts` is the single
banner — so the double banner cannot recur. The `ZERO_BANNER` environment
variable is removed with it.

## [0.1.27] - 2026-05-19

### Documentation

Condensed the README — `/forge` and the four-phase pipeline are now the clear
headline; the per-feature reference paragraphs collapse into a single
scannable table. Roughly a third of the previous length.

## [0.1.26] - 2026-05-19

### Documentation

Added a GitHub badge and a repository link to the README header, pointing at
the standalone `github.com/gonzalonicolasr/zero-pi` repo.

## [0.1.25] - 2026-05-19

### Changed — provider guard reworked for Anthropic OAuth

The provider guard no longer redirects `anthropic` → `pi-claude-cli` (that
provider is no longer used). It now keys off pi's **auth mode** rather than the
provider name: it reads `modelRegistry.isUsingOAuth` and warns only when the
`anthropic` provider runs on an **API key** (metered extra usage) instead of a
Claude Pro/Max subscription OAuth login. The redirect, the confirmation dialog,
and the `METERED_TO_SUBSCRIPTION` map are removed — the guard is now warn-only.
An unknown auth mode (older pi without `isUsingOAuth`) never warns.

## [0.1.24] - 2026-05-19

### Fixed — repository metadata

`repository`, `homepage`, and `bugs` now point at the standalone
`github.com/gonzalonicolasr/zero-pi` repo; the previous URLs referenced a
repository that does not exist, so the links on npm were broken. The README's
`zero` reference no longer links to a non-existent repo.

## [0.1.23] - 2026-05-19

### Documentation

Full README rewrite — accurate, complete, and organized. Centered header with
npm/license/node badges, a table of contents, and the sections grouped into
**The SDD workflow** and **Quality-of-life extensions**. The previously
undocumented `sdd-agents` and `win-tree-kill` extensions are now covered, along
with the Spanish Language Boundary / Output Contract, the banner sparkle pass,
and the `ZERO_RESUME` variable. Added Commands, Environment-variable, and Files
reference tables; fixed the `ZERO_BANNER` table that was under the wrong
section.

## [0.1.22] - 2026-05-19

### Added — banner sparkle pass

After the ZERO wordmark assembles and settles, a short sparkle pass runs in
shimmer mode: a few cells glint bright each frame for ~0.8s, then a clean
final settle. Controlled by the new `sparkleFrames` / `sparkleMs` render
options; `ZERO_BANNER=static` or `off` skip it as before.

### Changed — no fenced code blocks in chat output

pi's chat renders a triple-backtick fenced code block with the backticks
showing literally. The Output Contract now tells the orchestrator to avoid
fenced blocks entirely — commands and snippets go as two-space-indented plain
lines or single-backtick inline code, which pi renders cleanly.

## [0.1.21] - 2026-05-19

### Changed — Spanish, low-noise SDD output

Builds on 0.1.20's quieting. The `/forge` orchestrator prompt gains two
sections, modelled on `gentle-pi`:

- **Language Boundary** — every user-facing message of a zero SDD run is in
  Spanish (Rioplatense voseo); sub-agent briefs stay English; identifiers
  (`pasa`/`corregir`/…, slugs, paths, model ids, commands) are kept verbatim.
- **Output Contract** — the per-phase summary is a bounded envelope
  (`Estado`/`Resumen`/`Artefactos`/`Siguiente`) instead of free-form prose;
  no raw tool output, file dumps, or `subagent` listings reach the chat; the
  approval question is Spanish-only (`¿Continuamos?`); the run ends stating
  `verificado` / `no verificado`. The phase-start line now names the model and
  provider the phase runs on plus a brief gloss of what the phase does, so a
  slow phase reads as working rather than frozen.

The four phase sub-agents now carry a concise return contract (a result
envelope to the orchestrator, no chat narration). User-facing chat strings in
the `conversation-resume`, `autotune`, `zero-models`, and `spec-merge`
extensions are translated to Spanish.

## [0.1.20] - 2026-05-19

### Changed — quieter SDD runs

The `/forge` orchestrator and the four phase sub-agents are now instructed to
work quietly: one short status line per phase, no step-by-step narration, no
reasoning out loud, and no echoing tool output or `subagent` listings back into
the chat. A run shows progress and the final verdict — not a log. The terse
directive is also baked into the generated `zero-<phase>` agent files.

## [0.1.19] - 2026-05-19

### Fixed — `/zero-models` offered model names pi could not resolve

0.1.15 sourced the `/zero-models` picker from OpenCode's model catalog. That
catalog names providers and models differently from pi's own registry — e.g.
OpenCode's `openai` / `gpt-5.5-pro` versus pi's `openai-codex` / `gpt-5.5`. So a
model picked through `/zero-models` could be written to `~/.pi/zero.json` under
a name pi cannot resolve, and the SDD sub-agent for that phase failed at run
time with "No API key found for <provider>".

`/zero-models` now reads **pi's own model registry** (`ctx.modelRegistry`)
again — it lists every model from every provider the user is authenticated for,
with the exact ids pi resolves at run time. The `opencode-models` discovery
module is removed.

## [0.1.18] - 2026-05-18

### Changed — `/forge` prompt trimmed so it stops flooding the chat

`/forge` expanded to a ~40-line orchestrator block that pi echoes into the
conversation, burying the user's own command. `forge.md` is rewritten to a
compact ~13-line form that keeps the orchestrator essentials — phase order,
sub-agent delegation, the verdict-driven iteration cap, the interactive/
automatic modes — so a `/forge` invocation no longer drowns the chat.

## [0.1.17] - 2026-05-18

### Fixed — `/forge` had no sub-agents to delegate to

`/forge`'s orchestrator delegates each phase to a dedicated sub-agent
(`zero-explore`, `zero-plan`, `zero-build`, `zero-veredicto`), but pi-subagents
discovers agents from `~/.pi/agent/agents/**/*.md` and a `pi install` of zero-pi
shipped only the phase *prompts*, never the agent definitions — so `/forge`
stalled with nothing to delegate to.

- New `sdd-agents` extension generates the four `zero-<phase>` agent files
  under `~/.pi/agent/agents/zero/` at load, built from the package's own
  `prompts/phases/*.md` and the per-phase models in `~/.pi/zero.json`. They are
  regenerated every load, so they track the prompts and `/zero-models`.

New file: `extensions/sdd-agents.ts`.

## [0.1.16] - 2026-05-18

### Fixed — win-tree-kill froze pi on every turn (regression from 0.1.14)

0.1.14's `win-tree-kill` ran `taskkill` through a **synchronous** `execSync`
inside the patched `kill()`. pi kills a subprocess on most turns (pi-claude-cli
kills its `claude` child on break-early), and a synchronous `taskkill` blocks
Node's event loop for hundreds of milliseconds — or indefinitely if it stalls —
so pi appeared to hang on every message. The tree-kill is now fired
asynchronously (`child_process.exec`, fire-and-forget) and can never block the
event loop.

### Fixed — working-phrases double-load guard

`register()` now no-ops on a second call, so a double-load can never stack
event handlers or a second spinner timer.

## [0.1.15] - 2026-05-18

### Changed — `/zero-models` discovers providers from OpenCode's catalog

`/zero-models` now surfaces the same providers as the `zero` installer's model
picker. It reads OpenCode's model catalog (`~/.cache/opencode/models.json`)
cross-referenced with the user's OpenCode auth file, so every provider the user
authenticated there — `opencode-go`, `openai` (codex/gpt), `anthropic`, … — is
offered, with only tool-call-capable models. It falls back to pi's own model
registry, then to a built-in Claude list, when OpenCode is not present.

New file: `extensions/opencode-models.ts` (pure catalog discovery).

## [0.1.14] - 2026-05-18

### Fixed — Esc/abort orphaning a `claude` process on Windows

On Windows `ChildProcess.kill()` terminates only the target process, not its
descendants. The `pi-claude-cli` provider spawns `claude` (which resolves to
`claude.cmd`) through a `cmd.exe` batch wrapper, so when pi aborts a turn the
wrapper is killed but the real `claude` process is orphaned and keeps
streaming — pressing **Esc did nothing**.

- New `win-tree-kill` extension patches `child_process.spawn` once, at load,
  so every subprocess spawned afterwards gets a `kill()` that terminates the
  whole process tree via `taskkill /T /F`. It reaches `pi-claude-cli` (and the
  `cross-spawn` it depends on) without modifying them — the fix survives
  `pi update`. No-op on non-Windows platforms.

## [0.1.13] - 2026-05-18

### Fixed — skill packaging collision

The package's two skills were loose `.md` files directly in `skills/`, which pi
collapsed into a single skill named `skills` and reported as a resource
collision. Each skill is now its own `skills/<name>/SKILL.md` directory — the
structure pi expects (and that `pi-subagents` uses) — so `sdd-routing` and
`skill-loop` load as two distinct skills with no conflict.

### Changed — `/zero-models` is provider-aware

- The interactive picker no longer offers a hardcoded Claude list. It reads
  pi's model registry, so the flow is **phase → provider → model** and every
  provider you have configured (anthropic, codex, opencode, …) and its models
  are offered. An `— otro provider —` / `— otro modelo —` entry still lets you
  type anything by hand, and the picker degrades to the old flow when no
  registry is available.
- The direct form accepts an explicit provider:
  `/zero-models build=codex/gpt-5-codex`.
- `~/.pi/zero.json` now stores a parallel `providers` map alongside `models`;
  the SDD orchestrator delegates each phase to its provider + model. The new
  key is additive — older `models`-only files keep working.

## [0.1.12] - 2026-05-18

### Added - conversation resume on quit

- Added a `conversation-resume` extension that writes `.pi/zero-resume.md` when
  pi exits normally.
- The resume includes the exact restore command (`pi --session <path>`), the
  direct session-id form when available, the `pi --resume` picker command, and a
  concise conversation tail.
- Added `/zero-resume` to write the same handoff note manually.
- The extension creates `.pi/.gitignore` so local conversation context is not
  accidentally committed.

### Added - ZERO SDD terminal theme and Tetris banner

- Added the `zero-sdd` Pi theme as a package theme resource.
- Reworked the startup banner from an ANSI Shadow shimmer into an ASCII-safe
  Tetris-style ZERO assembler while preserving the `ZERO_BANNER` controls.

## [0.1.11] - 2026-05-18

### Added — provider guard (pi-provider-guard)

A new extension watches model switches and steps in when you move to a metered
provider.

- Detects switches to the metered `anthropic` provider and offers the
  equivalent model on `pi-claude-cli` — the provider backed by your
  subscription — through a confirmation dialog. Say "no" to stay on the metered
  provider.
- Skips the modal and shows a one-line warning instead on session `restore`
  and when no equivalent model exists on `pi-claude-cli`.
- Stays silent for subscription providers — no dialog, no notification.

New files: `extensions/provider-guard.ts` (pure classification logic),
`extensions/provider-guard-extension.ts` (`model_select` wiring).

### Added — hybrid working-phrase ticker and themed spinner

- New `working-phrases` extension replaces pi's static `Working...` line with a
  context-aware, rotating phrase: a tool-specific line while a tool runs
  (`Leyendo archivos…`), an SDD-phase line while a zero sub-agent runs
  (`Construyendo la implementación…`), and a rotation of playful verbs while the
  model thinks (`Maquinando…`). The thinking pool biases toward SDD vocabulary
  once a `/forge` run is detected.
- Installs a theme-tinted braille spinner that gently breathes through the
  palette's `dim`/`muted`/`accent` colours.
- Built only on pi's public extension API; every handler is defensive so the
  indicator can never break a session.

New file: `extensions/working-phrases.ts`.

## [0.1.5] - 2026-05-17

### Added — adaptive model profiles (autotune)

zero learns which model fits each SDD phase from past run outcomes and tunes
the per-phase profile in `~/.pi/zero.json`.

- Every completed SDD run appends a record to `~/.pi/zero-runs.jsonl` — the
  model each phase used, the final verdict, and the build/veredicto round count.
- On pi `session_start`, the new `autotune-extension` aggregates that log and,
  once a phase has enough samples, adjusts its model one tier.
- An `autotune` mode in `~/.pi/zero.json`: `auto` (apply the change and notify,
  the default), `ask` (record a recommendation, apply it from `/zero-models`),
  `off` (track only — never change or recommend).
- `/zero-models` gained an autotune menu entry, the `/zero-models autotune=<mode>`
  direct form, and a `★ aplicar sugerencia` entry for pending `ask` suggestions.

New files: `extensions/autotune.ts` (pure logic), `extensions/autotune-extension.ts`
(`session_start` wiring).

## [0.1.4] - 2026-05-17

### Changed — `/zero-models` is now a real command

The model configurator moved from an LLM-driven prompt (`/forge models`, which
relied on the model choosing to execute it and frequently did not) to
`/zero-models` — a real pi command with a code handler. Deterministic, with an
interactive picker and a direct `/zero-models <phase>=<model>` form. `/forge` is
pipeline-only again.

New file: `extensions/zero-models.ts`.

## [0.1.3] - 2026-05-17

### Added — run-memory loop

The SDD orchestrator now reads from and writes to Cortex (the memory MCP
server): it recalls prior `zero-run/*` traces before the explore phase and
saves a run-trace after the final verdict, so each run starts from what the
runs before it learned. Degrades silently when Cortex is unavailable.

### Added

- An ANSI-art wordmark at the top of the README files.
- `/forge models` — a first, prompt-based attempt at in-session model
  configuration. Superseded by `/zero-models` in 0.1.4.

## [0.1.2] - 2026-05-17

Intermediate run-memory release; superseded by 0.1.3.

## [0.1.1] - 2026-05-17

### Fixed

- `skills/skill-loop.md` lacked the `description` frontmatter pi requires for a
  skill, which surfaced as a "description is required" error. Added it (and to
  `prompts/orchestrator.md` for consistency).

## [0.1.0] - 2026-05-17

### Added — initial release

The first release of `@gonrocca/zero-pi` — an installable layer for pi, in the
gentle-pi style: pi itself stays untouched; zero-pi is a package pi loads.

- The zero SDD workflow as prompts — the orchestrator plus `/forge` and the
  four phase prompts (explore, plan, build, veredicto).
- Skill auto-learning (`skills/skill-loop.md`).
- An animated `ZERO` startup banner (`extensions/startup-banner.ts`): ANSI
  Shadow figlet with a purple → amber shimmer, controlled by the `ZERO_BANNER`
  environment variable.

The package was briefly named `zero-pi`; npm rejected that name as too similar
to an existing package, so it ships scoped as `@gonrocca/zero-pi`.
