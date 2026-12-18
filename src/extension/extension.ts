import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadConfig, writeConfig, type Config } from '../core/config.ts';
import { appendEntry, readEntries, updateEntries, type Entry } from '../core/entries.ts';
import { buildReport } from '../core/report.ts';
import { clearTimer, elapsedFields, readTimer, writeTimer } from '../core/timer.ts';
import { HourlogPanel, type Node } from './panel.ts';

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
    return loadConfig(folder.uri.fsPath, {
      person: s.get<string>('person'),
      file: s.get<string>('file'),
      categories: s.get<string[]>('categories'),
    });
  } catch (e) {
    if (!quiet) vscode.window.showErrorMessage((e as Error).message);
    return undefined;
  }
}

/** Pide al usuario los campos de una entrada. Devuelve undefined si cancela. */
async function askEntry(
  config: Config,
  base: { fecha: string; minutos: number; inicio: string; fin: string },
): Promise<Entry | undefined> {
  const titulo = await vscode.window.showInputBox({
    title: 'Hourlog (1/6): título',
    prompt: 'Resumen corto de lo que hiciste',
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'El título es obligatorio'),
  });
  if (titulo === undefined) return undefined;
  const descripcion = await vscode.window.showInputBox({
    title: 'Hourlog (2/6): descripción',
    prompt: 'Qué se hizo',
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim() ? undefined : 'La descripción es obligatoria'),
  });
  if (descripcion === undefined) return undefined;
  const referencia = await vscode.window.showInputBox({
    title: 'Hourlog (3/6): referencia (opcional)',
    prompt: 'Issue, ticket, URL... Sirve para agrupar en el informe',
    ignoreFocusOut: true,
  });
  if (referencia === undefined) return undefined;
  const categoria = await vscode.window.showQuickPick(config.categories, {
    title: 'Hourlog (4/6): categoría',
    ignoreFocusOut: true,
  });
  if (categoria === undefined) return undefined;
  const agente = await vscode.window.showQuickPick(['No', 'Sí'], {
    title: 'Hourlog (5/6): ¿has trabajado con un agente de IA?',
    ignoreFocusOut: true,
  });
  if (agente === undefined) return undefined;
  const minutos = await vscode.window.showInputBox({
    title: 'Hourlog (6/6): minutos',
    value: String(base.minutos),
    ignoreFocusOut: true,
    validateInput: (v) => (/^\d+$/.test(v) && +v >= 1 && +v <= 1440 ? undefined : 'Entero entre 1 y 1440'),
  });
  if (minutos === undefined) return undefined;
  return {
    fecha: base.fecha,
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
    appendEntry(config.file, entry, config.categories);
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

async function setupAgents(ctx: vscode.ExtensionContext) {
  const config = getConfig();
  if (!config) return;
  const hourlogDir = path.join(config.root, '.hourlog');
  fs.mkdirSync(hourlogDir, { recursive: true });
  fs.copyFileSync(ctx.asAbsolutePath(path.join('dist', 'hourlog.js')), path.join(hourlogDir, 'hourlog.js'));
  writeConfig(config.root, config);

  const agents = path.join(config.root, 'AGENTS.md');
  const snippet = agentSnippet(config);
  let text = fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : '';
  const start = text.indexOf(SNIPPET_START);
  const end = text.indexOf(SNIPPET_END);
  if (start !== -1 && end > start) {
    text = text.slice(0, start) + snippet.trimEnd() + text.slice(end + SNIPPET_END.length);
  } else {
    text = text ? text.replace(/\s*$/, '\n\n') + snippet : snippet;
  }
  fs.writeFileSync(agents, text, 'utf8');
  vscode.window.showInformationMessage(
    'Hourlog: creados .hourlog.json y .hourlog/hourlog.js, e instrucciones en AGENTS.md. Si usas CLAUDE.md, haz que lo importe o copia el bloque.',
  );
}

export function activate(ctx: vscode.ExtensionContext) {
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.command = 'hourlog.toggle';
  // El cronómetro vive en .hourlog/timer.json para que el CLI de los agentes también lo vea.
  const state = () => {
    const config = getConfig(true);
    return config ? readTimer(config.root) : undefined;
  };

  const panel = new HourlogPanel(() => getConfig(true), () => state()?.start);
  ctx.subscriptions.push(vscode.window.registerTreeDataProvider('hourlog.panel', panel));

  // Refresca el panel cuando cambia cualquier CSV (también cuando escribe un agente) o los ajustes.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.csv');
  watcher.onDidChange(() => panel.refresh());
  watcher.onDidCreate(() => panel.refresh());
  watcher.onDidDelete(() => panel.refresh());
  // Cuando un agente cierra el cronómetro con `hourlog stop`, el archivo desaparece: refresca la barra de estado.
  const timerWatcher = vscode.workspace.createFileSystemWatcher('**/.hourlog/timer.json');
  timerWatcher.onDidChange(() => render());
  timerWatcher.onDidCreate(() => render());
  timerWatcher.onDidDelete(() => render());
  ctx.subscriptions.push(
    watcher,
    timerWatcher,
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('hourlog') && panel.refresh()),
  );

  const render = () => {
    panel.refresh();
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

  const reg = (id: string, fn: () => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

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
          { label: 'Rellenarlo yo', agent: false },
          { label: 'Que lo rellene el agente', description: 'copia al portapapeles la instrucción para tu agente', agent: true },
        ],
        { title: 'Hourlog: parar cronómetro', ignoreFocusOut: true },
      );
      if (!who) return; // cancelado: el cronómetro sigue en marcha
      if (who.agent) {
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
    const entry = await askEntry(config, { fecha: dateOf(new Date()), minutos: 30, inicio: '', fin: '' });
    if (entry) save(config, entry);
  });
  reg('hourlog.confirm', () => reviewProposals('confirmar'));
  reg('hourlog.reject', () => reviewProposals('rechazar'));
  reg('hourlog.refresh', () => panel.refresh());
  const one = (action: 'confirmar' | 'rechazar') => (n?: Node) => {
    const config = getConfig();
    if (config && n?.entry) applyProposals(config, [n.entry], action);
  };
  reg('hourlog.confirmOne', one('confirmar'));
  reg('hourlog.rejectOne', one('rechazar'));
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
