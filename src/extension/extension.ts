import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadConfig, updateLocalConfig, updateStoredConfig, type Config } from '../core/config.ts';
import { ensureGitignore } from '../core/gitignore.ts';
import {
  appendEntry,
  isValidDate,
  normalizeCategory,
  listCsvFiles,
  readEntries,
  reassignCategory,
  updateEntries,
  updateEntryAt,
  type Entry,
} from '../core/entries.ts';
import { buildReport } from '../core/report.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';
import { HourlogPanel, type Node, type StatsScope } from './panel.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function getConfig(quiet = false): Config | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    if (!quiet) vscode.window.showErrorMessage('Hourlog necesita una carpeta abierta para guardar el CSV de horas.');
    return undefined;
  }
  const s = vscode.workspace.getConfiguration('hourlog');
  try {
    // El nombre no se lee de los ajustes de VS Code: la CLI de los agentes no los ve. Va en .hourlog.local.json.
    return loadConfig(folder.uri.fsPath, {
      file: s.get<string>('file'),
      categories: s.get<string[]>('categories'),
    });
  } catch (e) {
    if (!quiet) vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
}

const SCOPE_KEY = 'hourlog.statsScope';
const NEW_CATEGORY = '$(add) Nueva categoría…';

const MAX_CATEGORY = 40;

/** Guarda la lista de categorías donde se leen: .hourlog.json (lo lee el CLI), el ajuste de VS Code si está en uso y los archivos de instrucciones. */
async function saveCategories(config: Config, categories: string[]): Promise<void> {
  updateStoredConfig(config.root, { categories });
  // El ajuste de VS Code, si está en uso, tiene prioridad en la extensión.
  const setting = vscode.workspace.getConfiguration('hourlog');
  if (setting.get<string[]>('categories')?.length) {
    await setting.update('categories', categories, vscode.ConfigurationTarget.Workspace);
  }
  // Mantiene al día la lista en los archivos de instrucciones que ya tengan el bloque.
  // Si uno falla, las categorías ya están guardadas: se avisa pero no se cancela.
  for (const f of INSTRUCTION_FILES) {
    try {
      writeAgentsSnippet({ ...config, categories }, f, false);
    } catch (e) {
      vscode.window.showWarningMessage(`Hourlog: ${(e as Error).message}`);
    }
  }
}

/** Todos los CSV de horas (los de cada persona), que comparten la misma lista de categorías. */
function csvFiles(config: Config): string[] {
  return listCsvFiles(path.dirname(config.file));
}

/** Cuántas entradas válidas usan la categoría, en todos los CSV. */
function countCategory(config: Config, name: string): number {
  return csvFiles(config).reduce(
    (n, f) => n + readEntries(f, config.categories).entries.filter((e) => e.categoria === name).length,
    0,
  );
}

/** Mueve las entradas de una categoría a otra en todos los CSV. Devuelve los archivos que no se pudieron tocar. */
function moveEntries(config: Config, from: string, to: string): { moved: number; failed: string[] } {
  let moved = 0;
  const failed: string[] = [];
  for (const f of csvFiles(config)) {
    try {
      moved += reassignCategory(f, config.categories, from, to);
    } catch (e) {
      failed.push(`${path.basename(f)}: ${(e as Error).message.replace(/\s*\n\s*/g, ' ')}`);
    }
  }
  return { moved, failed };
}

const categoryNameCheck = (config: Config, current?: string) => (v: string) => {
  const name = v.trim();
  if (!name) return 'El nombre no puede estar vacío';
  if (name.length > MAX_CATEGORY) return `Máximo ${MAX_CATEGORY} caracteres`;
  const same = normalizeCategory(name, config.categories);
  if (same && same !== current) return 'Esa categoría ya existe';
  return undefined;
};

/** Pide el nombre de una categoría nueva y la guarda. Devuelve el nombre, o undefined si se cancela o falla. */
async function addCategory(config: Config): Promise<string | undefined> {
  const raw = await vscode.window.showInputBox({
    title: 'Hourlog: nueva categoría',
    prompt: 'Nombre de la categoría',
    ignoreFocusOut: true,
    validateInput: categoryNameCheck(config),
  });
  if (raw === undefined) return undefined;
  const name = raw.trim();
  try {
    await saveCategories(config, [...config.categories, name]);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return undefined;
  }
  vscode.window.showInformationMessage(`Hourlog: categoría «${name}» añadida.`);
  return name;
}

async function renameCategory(config: Config) {
  const old = await vscode.window.showQuickPick(config.categories, {
    title: 'Hourlog: renombrar categoría',
    placeHolder: '¿Qué categoría quieres renombrar?',
    ignoreFocusOut: true,
  });
  if (old === undefined) return;
  const raw = await vscode.window.showInputBox({
    title: `Hourlog: renombrar «${old}»`,
    prompt: 'Nuevo nombre. Las entradas que ya la usan se actualizan.',
    value: old,
    ignoreFocusOut: true,
    validateInput: categoryNameCheck(config, old),
  });
  const name = raw?.trim();
  if (!name || name === old) return;
  try {
    await saveCategories(config, config.categories.map((c) => (c === old ? name : c)));
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  const { moved, failed } = moveEntries(config, old, name);
  if (failed.length) {
    vscode.window.showWarningMessage(
      `Hourlog: «${old}» ahora se llama «${name}», pero estos archivos no se pudieron actualizar y sus filas conservan el nombre antiguo: ${failed.join(' | ')}`,
    );
  } else {
    vscode.window.showInformationMessage(`Hourlog: «${old}» ahora es «${name}» (${moved} entrada(s) actualizadas).`);
  }
}

async function deleteCategory(config: Config) {
  if (config.categories.length <= 1) {
    vscode.window.showInformationMessage('Hourlog: debe quedar al menos una categoría.');
    return;
  }
  const old = await vscode.window.showQuickPick(config.categories, {
    title: 'Hourlog: eliminar categoría',
    placeHolder: '¿Qué categoría quieres eliminar?',
    ignoreFocusOut: true,
  });
  if (old === undefined) return;
  const others = config.categories.filter((c) => c !== old);
  const used = countCategory(config, old);
  let target: string | undefined;
  if (used > 0) {
    // Si no se movieran, esas filas quedarían inválidas y se ignorarían en el informe.
    target = await vscode.window.showQuickPick(others, {
      title: `Hourlog: «${old}» la usan ${used} entrada(s)`,
      placeHolder: '¿A qué categoría las muevo?',
      ignoreFocusOut: true,
    });
    if (target === undefined) return;
  }
  const detail = target ? `Las ${used} entrada(s) que la usan pasarán a «${target}».` : 'No la usa ninguna entrada.';
  const ok = await vscode.window.showWarningMessage(`¿Eliminar la categoría «${old}»?`, { modal: true, detail }, 'Eliminar');
  if (!ok) return;
  if (target) {
    const { failed } = moveEntries(config, old, target);
    if (failed.length) {
      // Aún hay filas con la categoría: no se elimina para no dejarlas inválidas.
      vscode.window.showErrorMessage(
        `Hourlog: no se eliminó «${old}» porque no se pudieron actualizar: ${failed.join(' | ')}`,
      );
      return;
    }
  }
  try {
    await saveCategories(config, others);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  vscode.window.showInformationMessage(`Hourlog: categoría «${old}» eliminada.`);
}

async function manageCategories(config: Config) {
  const action = await vscode.window.showQuickPick(
    [
      { label: '$(add) Añadir categoría', run: addCategory },
      { label: '$(edit) Renombrar categoría', run: renameCategory },
      { label: '$(trash) Eliminar categoría', run: deleteCategory },
    ],
    { title: 'Hourlog: categorías', placeHolder: config.categories.join(', '), ignoreFocusOut: true },
  );
  if (action) await action.run(config);
}

/** Pide al usuario los campos de una entrada. Devuelve undefined si cancela. */
async function askEntry(
  config: Config,
  base: { fecha: string; minutos: number; inicio: string; fin: string },
  opts: { askDate?: boolean; initial?: Entry } = {},
): Promise<Entry | undefined> {
  const initial = opts.initial; // al editar, cada paso parte del valor actual
  const total = opts.askDate ? 7 : 6;
  let step = 0;
  const prefix = initial ? 'Hourlog · editar' : 'Hourlog';
  const title = (name: string) => `${prefix} (${++step}/${total}): ${name}`;
  const first = (current: string | undefined, all: string[]) =>
    current === undefined ? all : [current, ...all.filter((c) => c !== current)]; // el actual, el primero de la lista

  let fecha = base.fecha;
  if (opts.askDate) {
    const input = await vscode.window.showInputBox({
      title: title('fecha'),
      prompt: 'Día en que trabajaste (AAAA-MM-DD)',
      value: base.fecha,
      ignoreFocusOut: true,
      validateInput: (v) => (isValidDate(v.trim()) ? undefined : 'Usa el formato AAAA-MM-DD con una fecha real'),
    });
    if (input === undefined) return undefined;
    fecha = input.trim();
  }
  const titulo = await vscode.window.showInputBox({
    title: title('título'),
    prompt: 'Resumen corto de lo que hiciste',
    value: initial?.titulo,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'El título es obligatorio'),
  });
  if (titulo === undefined) return undefined;
  const descripcion = await vscode.window.showInputBox({
    title: title('descripción'),
    prompt: 'Qué se hizo',
    value: initial?.descripcion,
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'La descripción es obligatoria'),
  });
  if (descripcion === undefined) return undefined;
  const referencia = await vscode.window.showInputBox({
    title: title('referencia (opcional)'),
    prompt: 'Issue, ticket, URL... Sirve para agrupar en el informe',
    value: initial?.referencia,
    ignoreFocusOut: true,
  });
  if (referencia === undefined) return undefined;
  let categoria = await vscode.window.showQuickPick([...first(initial?.categoria, config.categories), NEW_CATEGORY], {
    title: title('categoría'),
    ignoreFocusOut: true,
  });
  if (categoria === undefined) return undefined;
  if (categoria === NEW_CATEGORY) {
    categoria = await addCategory(config);
    if (categoria === undefined) return undefined;
  }
  const agente = await vscode.window.showQuickPick(first(initial && (initial.con_agente === 'si' ? 'Sí' : 'No'), ['No', 'Sí']), {
    title: title('¿has trabajado con un agente de IA?'),
    ignoreFocusOut: true,
  });
  if (agente === undefined) return undefined;
  const minutos = await vscode.window.showInputBox({
    title: title('minutos'),
    value: String(base.minutos),
    ignoreFocusOut: true,
    validateInput: (v) => (/^\d+$/.test(v) && +v >= 1 && +v <= 1440 ? undefined : 'Entero entre 1 y 1440'),
  });
  if (minutos === undefined) return undefined;
  return {
    fecha,
    minutos: Number(minutos),
    inicio: base.inicio,
    fin: base.fin,
    titulo,
    descripcion,
    referencia,
    categoria,
    con_agente: agente === 'Sí' ? 'si' : 'no',
    estado: 'confirmada',
  };
}

function save(config: Config, entry: Entry): boolean {
  try {
    // Se recarga la configuración: la categoría puede haberse creado mientras se rellenaba el formulario.
    const fresh = getConfig(true) ?? config;
    appendEntry(fresh.file, entry, fresh.categories);
    vscode.window.showInformationMessage(`Hourlog: ${entry.minutos} min registrados en ${path.basename(config.file)}.`);
    return true;
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return false;
  }
}

async function reviewProposals(action: 'confirmar' | 'rechazar') {
  const config = getConfig();
  if (!config) return;
  const { entries, errors } = readEntries(config.file, config.categories);
  if (errors.length) {
    vscode.window.showErrorMessage(`Hourlog: el CSV tiene errores. ${errors[0]}`);
    return;
  }
  const proposals = entries.filter((e) => e.estado === 'propuesta');
  if (!proposals.length) {
    vscode.window.showInformationMessage('Hourlog: no hay propuestas pendientes.');
    return;
  }
  const items = proposals.map((e) => ({
    label: e.titulo,
    description: `${e.minutos} min · ${e.fecha} · ${e.categoria}`,
    detail: e.descripcion,
    entry: e,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: `Hourlog: propuestas a ${action}`,
    canPickMany: true,
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  if (!picked?.length) return;
  applyProposals(config, picked.map((p) => p.entry), action);
}

function applyProposals(config: Config, targets: Entry[], action: 'confirmar' | 'rechazar') {
  // Las entradas leídas son objetos nuevos en cada lectura, así que se comparan por contenido.
  const key = (e: Entry) => JSON.stringify(e);
  const keys = new Set(targets.map(key));
  try {
    const n = updateEntries(config.file, config.categories, (e) => {
      if (e.estado !== 'propuesta' || !keys.has(key(e))) return undefined;
      return action === 'confirmar' ? { ...e, estado: 'confirmada' } : null;
    });
    vscode.window.showInformationMessage(`Hourlog: ${n} propuesta(s) ${action === 'confirmar' ? 'confirmada(s)' : 'rechazada(s)'}.`);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
  }
}

const AGENT_PROMPT =
  'Cierra la sesión de Hourlog: ejecuta `node .hourlog/hourlog.js stop --titulo "..." --descripcion "..." --categoria "..."` con un título, una descripción y una categoría de lo que hemos hecho en esta sesión. Los minutos los calcula el cronómetro.';

const SNIPPET_START = '<!-- hourlog:start -->';
const SNIPPET_END = '<!-- hourlog:end -->';

function agentSnippet(config: Config): string {
  return `${SNIPPET_START}
## Registro de horas (Hourlog)

Si la persona inició el cronómetro de Hourlog y te pide cerrar la sesión (o terminas el trabajo), ciérralo con:

\`\`\`
node .hourlog/hourlog.js stop --titulo "..." --descripcion "..." --categoria "<categoría>" [--referencia "..."]
\`\`\`

Los minutos, la fecha y las horas salen del cronómetro: no los indiques. Si el comando dice que no hay cronómetro en marcha, no lo inventes: avisa a la persona. Solo en ese caso, o si ella te lo pide, registra una estimación con:

\`\`\`
node .hourlog/hourlog.js add --titulo "..." --descripcion "..." --minutos N --categoria "<categoría>" [--referencia "..."]
\`\`\`

- Categorías válidas: ${config.categories.join(', ')}.
- No edites los CSV de horas a mano: usa siempre este comando. Si falla, lee el error y corrige los datos.
- Tus entradas quedan como \`propuesta\`; la persona las confirma desde VS Code. No las confirmes tú.
- El tiempo es una estimación honesta de tu parte de la sesión; no inventes duraciones largas.
${SNIPPET_END}
`;
}

/** Archivos de instrucciones donde puede ir el bloque. Claude Code lee CLAUDE.md; otros agentes, AGENTS.md. */
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

/**
 * Escribe el bloque de Hourlog en un archivo de instrucciones. Si `create` es false, solo actualiza un bloque
 * que ya exista. Lanza un error si el archivo tiene una marca de Hourlog sin pareja (no lo toca).
 */
function writeAgentsSnippet(config: Config, fileName: string, create: boolean) {
  const file = path.join(config.root, fileName);
  const snippet = agentSnippet(config);
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = text.indexOf(SNIPPET_START);
  const end = text.indexOf(SNIPPET_END);
  if ((start === -1) !== (end === -1) || (start !== -1 && end < start)) {
    throw new Error(`${fileName} tiene una marca de Hourlog sin su pareja; corrígela a mano y no se ha modificado.`);
  }
  const hasBlock = start !== -1;
  if (!hasBlock && !create) return;
  if (hasBlock) {
    text = text.slice(0, start) + snippet.trimEnd() + text.slice(end + SNIPPET_END.length);
  } else {
    text = text ? text.replace(/\s*$/, '\n\n') + snippet : snippet;
  }
  fs.writeFileSync(file, text, 'utf8');
}

async function setupAgents(ctx: vscode.ExtensionContext) {
  const config = getConfig();
  if (!config) return;
  const targets = await vscode.window.showQuickPick(
    [
      { label: 'AGENTS.md', description: 'Codex, Copilot, Cursor y otros agentes', picked: true },
      { label: 'CLAUDE.md', description: 'Claude Code (no lee AGENTS.md)' },
    ],
    {
      title: 'Hourlog: ¿dónde escribo las instrucciones para el agente?',
      placeHolder: 'Si ya existe el archivo, solo se añade o actualiza el bloque de Hourlog',
      canPickMany: true,
      ignoreFocusOut: true,
    },
  );
  if (!targets?.length) return; // cancelado: no se toca nada

  const hourlogDir = path.join(config.root, '.hourlog');
  fs.mkdirSync(hourlogDir, { recursive: true });
  fs.copyFileSync(ctx.asAbsolutePath(path.join('dist', 'hourlog.js')), path.join(hourlogDir, 'hourlog.js'));
  // .hourlog.json es compartido: solo lleva las categorías. El nombre y el CSV personales van en .hourlog.local.json.
  updateStoredConfig(config.root, { categories: config.categories });
  const ignored = ensureGitignore(config.root);

  const written: string[] = [];
  const failed: string[] = [];
  for (const t of targets) {
    try {
      writeAgentsSnippet(config, t.label, true);
      written.push(t.label);
    } catch (e) {
      failed.push((e as Error).message);
    }
  }
  if (written.length) {
    vscode.window.showInformationMessage(
      `Hourlog: creados .hourlog.json y .hourlog/hourlog.js, e instrucciones en ${written.join(' y ')}.${ignored.length ? ' Añadido a .gitignore: ' + ignored.join(', ') + '.' : ''}`,
    );
  }
  if (failed.length) vscode.window.showErrorMessage(`Hourlog: ${failed.join(' ')}`);
  // Sin un nombre fijado, tu CSV depende de Git o del sistema: se pide aquí, una vez.
  if (config.personSource === 'git' || config.personSource === 'system') await setPerson(config);
}

/** Fija tu nombre en .hourlog.local.json (no se sube a Git). Con él se nombra tu CSV de horas. */
async function setPerson(config: Config) {
  const raw = await vscode.window.showInputBox({
    title: 'Hourlog: tu nombre',
    prompt: 'Con este nombre se llama tu CSV de horas. Se guarda en .hourlog.local.json, que no se sube a Git.',
    value: config.person,
    ignoreFocusOut: true,
    validateInput: (v) => (!v.trim() ? 'El nombre no puede estar vacío' : v.trim().length > 60 ? 'Máximo 60 caracteres' : undefined),
  });
  const name = raw?.trim();
  if (!name || (name === config.person && config.personSource === 'local')) return;
  try {
    updateLocalConfig(config.root, { person: name });
    ensureGitignore(config.root);
  } catch (e) {
    vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    return;
  }
  // Tu CSV se llama como tú: si el nombre cambia, el panel pasaría a leer otro archivo. Se ofrece conservar lo registrado.
  const after = getConfig(true);
  if (after && after.file !== config.file && fs.existsSync(config.file) && !fs.existsSync(after.file)) {
    const ok = await vscode.window.showWarningMessage(
      `Tus horas están en ${path.basename(config.file)}`,
      {
        modal: true,
        detail: `Con el nombre «${name}», Hourlog leerá ${path.basename(after.file)}, que aún no existe. ¿Renombro tu CSV actual para conservar tus entradas?`,
      },
      'Renombrar CSV',
    );
    if (ok) {
      try {
        fs.renameSync(config.file, after.file);
      } catch (e) {
        vscode.window.showErrorMessage(`Hourlog: no se pudo renombrar el CSV: ${(e as Error).message}`);
      }
    }
  }
  vscode.window.showInformationMessage(`Hourlog: tu nombre es ahora «${name}».`);
}

export function activate(ctx: vscode.ExtensionContext) {
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.command = 'hourlog.toggle';
  // El cronómetro vive en .hourlog/timer.json para que el CLI de los agentes también lo vea.
  const state = () => {
    const config = getConfig(true);
    return config ? readTimer(config.root) : undefined;
  };

  // Ámbito de las estadísticas: solo yo o todo el equipo. Se recuerda por proyecto.
  const statsScope = () => ctx.workspaceState.get<StatsScope>(SCOPE_KEY, 'mine');
  const sections = { 'hourlog.panel': 'actions', 'hourlog.recent': 'recent', 'hourlog.stats': 'stats' } as const;
  const panels = Object.entries(sections).map(([viewId, section]) => {
    const panel = new HourlogPanel(section, () => getConfig(true), () => state()?.start, statsScope);
    ctx.subscriptions.push(vscode.window.registerTreeDataProvider(viewId, panel));
    return panel;
  });
  const refreshPanels = () => panels.forEach((p) => p.refresh());

  // Refresca el panel cuando cambia cualquier CSV (también cuando escribe un agente) o los ajustes.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.csv');
  watcher.onDidChange(() => refreshPanels());
  watcher.onDidCreate(() => refreshPanels());
  watcher.onDidDelete(() => refreshPanels());
  // Cuando un agente cierra el cronómetro con `hourlog stop`, el archivo desaparece: refresca la barra de estado.
  const timerWatcher = vscode.workspace.createFileSystemWatcher('**/.hourlog/timer.json');
  timerWatcher.onDidChange(() => render());
  timerWatcher.onDidCreate(() => render());
  timerWatcher.onDidDelete(() => render());
  ctx.subscriptions.push(
    watcher,
    timerWatcher,
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('hourlog') && refreshPanels()),
  );

  const render = () => {
    panels[0].refresh(); // solo la sección de acciones muestra el cronómetro
    const s = state();
    if (s) {
      const mins = Math.floor((Date.now() - s.start) / 60000);
      status.text = `$(watch) Hourlog ${Math.floor(mins / 60)}:${pad(mins % 60)}`;
      status.tooltip = `En marcha desde las ${timeOf(new Date(s.start))}. Clic para parar y registrar.`;
    } else {
      status.text = '$(clock) Hourlog';
      status.tooltip = 'Clic para iniciar el cronómetro';
    }
    status.show();
  };
  render();
  const timer = setInterval(render, 15000);

  const reg = (id: string, fn: (...args: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  const start = async (minutesAgo = 0) => {
    if (state()) return vscode.window.showInformationMessage('Hourlog: el cronómetro ya está en marcha.');
    const config = getConfig();
    if (!config) return;
    writeTimer(config.root, { start: Date.now() - minutesAgo * 60000 });
    render();
  };

  const stop = async () => {
    const s = state();
    if (!s) return vscode.window.showInformationMessage('Hourlog: el cronómetro no está en marcha.');
    const config = getConfig();
    if (!config) return;
    if (fs.existsSync(path.join(config.root, '.hourlog', 'hourlog.js'))) {
      const who = await vscode.window.showQuickPick(
        [
          { label: 'Rellenarlo yo', action: 'self' },
          { label: 'Que lo rellene el agente', description: 'copia al portapapeles la instrucción para tu agente', action: 'agent' },
          { label: 'Descartar cronómetro', description: 'sin registrar nada', action: 'discard' },
        ],
        { title: 'Hourlog: parar cronómetro', ignoreFocusOut: true },
      );
      if (!who) return; // cancelado: el cronómetro sigue en marcha
      if (who.action === 'discard') return vscode.commands.executeCommand('hourlog.cancel'); // pide confirmación
      if (who.action === 'agent') {
        await vscode.env.clipboard.writeText(AGENT_PROMPT);
        vscode.window.showInformationMessage(
          'Hourlog: instrucción copiada. Pégala en el chat de tu agente; el cronómetro sigue en marcha hasta que él ejecute "hourlog stop".',
        );
        return;
      }
    }
    const entry = await askEntry(config, elapsedFields(s.start));
    if (!entry) return; // cancelado: el cronómetro sigue en marcha
    if (save(config, entry)) {
      clearTimer(config.root);
      render();
    }
  };

  reg('hourlog.start', () => start());
  reg('hourlog.startAgo', async () => {
    const v = await vscode.window.showInputBox({
      prompt: '¿Hace cuántos minutos empezaste?',
      validateInput: (x) => (/^\d+$/.test(x) && +x <= 1440 ? undefined : 'Entero entre 0 y 1440'),
    });
    if (v !== undefined) await start(Number(v));
  });
  reg('hourlog.stop', stop);
  reg('hourlog.toggle', () => (state() ? stop() : start()));
  reg('hourlog.cancel', async () => {
    if (!state()) return;
    const ok = await vscode.window.showWarningMessage('¿Descartar el cronómetro sin registrar?', { modal: true }, 'Descartar');
    const config = getConfig();
    if (ok && config) {
      clearTimer(config.root);
      render();
    }
  });
  reg('hourlog.addManual', async () => {
    const config = getConfig();
    if (!config) return;
    const entry = await askEntry(config, { fecha: dateOf(new Date()), minutos: 30, inicio: '', fin: '' }, { askDate: true });
    if (entry) save(config, entry);
  });
  const withConfig = (fn: (config: Config) => unknown) => async () => {
    const config = getConfig();
    if (config) await fn(config);
  };
  reg('hourlog.addCategory', withConfig(addCategory));
  reg('hourlog.renameCategory', withConfig(renameCategory));
  reg('hourlog.deleteCategory', withConfig(deleteCategory));
  reg('hourlog.manageCategories', withConfig(manageCategories));
  reg('hourlog.setPerson', withConfig(async (config) => {
    await setPerson(config);
    refreshPanels();
  }));
  reg('hourlog.confirm', () => reviewProposals('confirmar'));
  reg('hourlog.reject', () => reviewProposals('rechazar'));
  reg('hourlog.refresh', () => refreshPanels());
  reg('hourlog.toggleStatsScope', async () => {
    await ctx.workspaceState.update(SCOPE_KEY, statsScope() === 'mine' ? 'team' : 'mine');
    refreshPanels();
  });
  const one = (action: 'confirmar' | 'rechazar') => (n?: Node) => {
    const config = getConfig();
    if (config && n?.entry) applyProposals(config, [n.entry], action);
  };
  reg('hourlog.confirmOne', one('confirmar'));
  reg('hourlog.rejectOne', one('rechazar'));

  // Aplica un cambio a una entrada del panel (editarla o, con null, borrarla).
  const changeEntry = (config: Config, n: Node, next: Entry | null, done: string) => {
    if (!n.entry || n.index === undefined) return;
    const fresh = getConfig(true) ?? config; // la categoría puede haberse creado al editar
    try {
      if (updateEntryAt(fresh.file, fresh.categories, n.index, n.entry, next)) {
        vscode.window.showInformationMessage(`Hourlog: entrada «${n.entry.titulo}» ${done}.`);
      } else {
        vscode.window.showWarningMessage('Hourlog: el archivo cambió y la entrada ya no está donde estaba. No se ha modificado nada; inténtalo de nuevo.');
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Hourlog: ${(e as Error).message}`);
    }
    refreshPanels();
  };
  reg('hourlog.editEntry', async (n?: Node) => {
    const config = getConfig();
    const old = n?.entry;
    if (!config || !n || !old) return;
    const edited = await askEntry(config, old, { askDate: true, initial: old });
    if (!edited) return;
    changeEntry(config, n, { ...edited, estado: old.estado }, 'actualizada'); // una propuesta sigue siendo propuesta
  });
  reg('hourlog.deleteEntry', async (n?: Node) => {
    const config = getConfig();
    const old = n?.entry;
    if (!config || !n || !old) return;
    const ok = await vscode.window.showWarningMessage(
      `¿Eliminar la entrada «${old.titulo}»?`,
      { modal: true, detail: `${old.minutos} min · ${old.fecha}. No se puede deshacer.` },
      'Eliminar',
    );
    if (ok) changeEntry(config, n, null, 'eliminada');
  });
  reg('hourlog.openCsv', async () => {
    const config = getConfig();
    if (!config) return;
    if (!fs.existsSync(config.file)) {
      return vscode.window.showInformationMessage('Hourlog: todavía no hay CSV; se crea al registrar la primera entrada.');
    }
    await vscode.window.showTextDocument(vscode.Uri.file(config.file));
  });
  reg('hourlog.report', async () => {
    const config = getConfig();
    if (!config) return;
    const dir = path.dirname(config.file);
    const byPerson: Record<string, Entry[]> = {};
    const problems: string[] = [];
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.csv')) : [];
    for (const f of files) {
      const { entries, errors } = readEntries(path.join(dir, f), config.categories);
      byPerson[path.basename(f, '.csv')] = entries;
      problems.push(...errors.map((e) => `${f}: ${e}`));
    }
    if (!files.length) return vscode.window.showInformationMessage('Hourlog: no hay CSV de horas todavía.');
    let content = buildReport(byPerson);
    if (problems.length) content += `\n## Filas ignoradas por errores\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`;
    // Nombre único con la hora: nunca se sobrescribe un informe anterior.
    const now = new Date();
    const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const reportFile = path.join(config.reportsDir, `informe-${dateOf(now)}-${stamp}.md`);
    fs.mkdirSync(config.reportsDir, { recursive: true });
    fs.writeFileSync(reportFile, content, 'utf8');
    await vscode.window.showTextDocument(vscode.Uri.file(reportFile));
    vscode.window.showInformationMessage(`Hourlog: informe guardado en ${path.relative(config.root, reportFile)}`);
  });
  reg('hourlog.setupAgents', () => setupAgents(ctx));

  ctx.subscriptions.push(status, { dispose: () => clearInterval(timer) });
}

export function deactivate() {}
