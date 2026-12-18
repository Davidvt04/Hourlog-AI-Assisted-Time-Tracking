import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Config } from '../core/config.ts';
import { listCsvFiles, readEntries, type Entry } from '../core/entries.ts';
import { formatShort } from '../core/report.ts';
import { buildStats, buildTeamStats, type Stats, type TeamStats } from '../core/stats.ts';

export class Node extends vscode.TreeItem {
  entry?: Entry;
  index?: number; // posición de la entrada en el CSV (entre las válidas), para editarla o borrarla
  children?: Node[];
}

const pad = (n: number) => String(n).padStart(2, '0');

interface NodeOpts {
  description?: string;
  tooltip?: string;
  contextValue?: string;
  children?: Node[];
  entry?: Entry;
  index?: number;
  collapsibleState?: vscode.TreeItemCollapsibleState;
  icon?: string;
  command?: string;
}

function node(label: string, opts: NodeOpts = {}): Node {
  const n = new Node(label, opts.collapsibleState ?? vscode.TreeItemCollapsibleState.None);
  n.description = opts.description;
  n.tooltip = opts.tooltip;
  n.contextValue = opts.contextValue;
  n.children = opts.children;
  n.entry = opts.entry;
  n.index = opts.index;
  if (opts.icon) n.iconPath = new vscode.ThemeIcon(opts.icon);
  if (opts.command) n.command = { command: opts.command, title: label };
  return n;
}

export type Section = 'actions' | 'recent' | 'stats';
export type StatsScope = 'mine' | 'team';

const RECENT_LIMIT = 15;
const TOP_REFERENCES = 5;
const placeholder = (text: string) => [node(text, { icon: 'info' })];

/** Una sección del panel lateral. Hay tres: acciones y propuestas, últimas entradas y estadísticas. */
export class HourlogPanel implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private readonly section: Section;
  private readonly getConfig: () => Config | undefined;
  private readonly timerStart: () => number | undefined;
  private readonly statsScope: () => StatsScope;

  constructor(
    section: Section,
    getConfig: () => Config | undefined,
    timerStart: () => number | undefined,
    statsScope: () => StatsScope,
  ) {
    this.section = section;
    this.getConfig = getConfig;
    this.timerStart = timerStart;
    this.statsScope = statsScope;
  }

  refresh() {
    this.emitter.fire(undefined);
  }

  getTreeItem(n: Node) {
    return n;
  }

  getChildren(parent?: Node): Node[] {
    if (parent) return parent.children ?? [];
    const config = this.getConfig();
    if (!config) return placeholder('Abre una carpeta para usar Hourlog');
    const { entries, errors } = readEntries(config.file, config.categories);
    if (this.section === 'actions') return this.actions(config, entries, errors);
    if (this.section === 'recent') return this.recent(entries, errors.length > 0);
    return this.stats(config, entries);
  }

  private actions(config: Config, entries: Entry[], errors: string[]): Node[] {
    const start = this.timerStart();
    const items: Node[] = [];
    if (start) {
      const mins = Math.floor((Date.now() - start) / 60000);
      items.push(
        node('Parar y registrar', {
          icon: 'debug-stop',
          description: `en marcha: ${Math.floor(mins / 60)}:${pad(mins % 60)}`,
          command: 'hourlog.stop',
        }),
        node('Descartar cronómetro', { icon: 'trash', description: 'sin registrar', command: 'hourlog.cancel' }),
      );
    } else {
      items.push(node('Iniciar cronómetro', { icon: 'play', command: 'hourlog.start' }));
    }
    items.push(node('Añadir entrada manual', { icon: 'add', command: 'hourlog.addManual' }));
    items.push(node('Gestionar categorías', { icon: 'tag', command: 'hourlog.manageCategories' }));
    const unset = config.personSource === 'git' || config.personSource === 'system';
    items.push(
      node(`Persona: ${config.person}`, {
        icon: 'account',
        description:
          config.personSource === 'local'
            ? 'clic para cambiar'
            : config.personSource === 'shared'
              ? 'fijado en .hourlog.json · clic para fijar el tuyo'
              : `${config.personSource === 'git' ? 'tomado de Git' : 'del sistema'} · clic para fijarlo`,
        tooltip: `Tu CSV: ${path.relative(config.root, config.file)}${unset ? '\nEl nombre no está fijado: puede cambiar si cambia tu configuración de Git.' : ''}`,
        command: 'hourlog.setPerson',
      }),
    );

    if (errors.length) {
      items.push(
        node('El CSV tiene filas con errores', {
          icon: 'warning',
          description: 'clic para abrirlo',
          tooltip: errors.slice(0, 5).join('\n'),
          command: 'hourlog.openCsv',
        }),
      );
    }

    const proposals = entries.map((e, index) => ({ e, index })).filter(({ e }) => e.estado === 'propuesta');
    items.push(
      node('Propuestas de agentes', {
        icon: 'inbox',
        description: String(proposals.length),
        collapsibleState: proposals.length
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None,
        children: proposals.map(({ e, index }) =>
          node(e.titulo, {
            icon: 'sparkle',
            description: `${e.minutos} min · ${e.fecha}`,
            tooltip: `${e.descripcion}\n\n${e.categoria}${e.referencia ? ' · ' + e.referencia : ''}`,
            contextValue: 'proposal',
            entry: e,
            index,
          }),
        ),
      }),
    );
    return items;
  }

  private recent(entries: Entry[], hasErrors: boolean): Node[] {
    // Más reciente primero por fecha; a igual fecha, la última escrita en el archivo. Las entradas manuales pueden tener cualquier fecha.
    const list = entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.estado === 'confirmada')
      .sort((a, b) => (a.e.fecha === b.e.fecha ? b.i - a.i : a.e.fecha < b.e.fecha ? 1 : -1))
      .slice(0, RECENT_LIMIT);
    if (!list.length) return placeholder(hasErrors ? 'Hay filas con errores en el CSV' : 'Todavía no hay entradas confirmadas');
    return list.map(({ e, i }) =>
      node(e.titulo, {
        icon: e.con_agente === 'si' ? 'sparkle' : 'account',
        contextValue: 'entry',
        entry: e,
        index: i,
        description: `${formatShort(e.minutos)} · ${e.fecha}`,
        tooltip: `${e.descripcion}\n\n${e.categoria}${e.referencia ? ' · ' + e.referencia : ''}${e.inicio ? `\n${e.inicio}-${e.fin}` : ''}`,
      }),
    );
  }

  private stats(config: Config, ownEntries: Entry[]): Node[] {
    const team = this.statsScope() === 'team';
    // El interruptor va siempre el primero, también sin datos, para poder volver.
    const toggle = node(team ? 'Equipo (todas las personas)' : 'Solo yo', {
      icon: team ? 'organization' : 'account',
      description: 'clic para cambiar',
      tooltip: team ? 'Suma los CSV de todas las personas de la carpeta' : 'Solo tu CSV',
      command: 'hourlog.toggleStatsScope',
    });

    let st: Stats | TeamStats;
    let errorFiles: string[] = [];
    if (team) {
      const byPerson: Record<string, Entry[]> = {};
      for (const f of listCsvFiles(path.dirname(config.file))) {
        const { entries, errors } = readEntries(f, config.categories);
        byPerson[path.basename(f, '.csv')] = entries;
        if (errors.length) errorFiles.push(path.basename(f));
      }
      st = buildTeamStats(byPerson);
    } else {
      st = buildStats(ownEntries);
    }
    if (!st.total && !st.pending) return [toggle, ...placeholder('Sin datos todavía')];

    const pct = st.total ? Math.round((st.withAgent / st.total) * 100) : 0;
    const group = (label: string, icon: string, rows: [string, number][]) =>
      node(label, {
        icon,
        description: String(rows.length),
        collapsibleState: rows.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
        children: rows.map(([k, v]) =>
          node(k, { description: `${formatShort(v)} · ${st.total ? Math.round((v / st.total) * 100) : 0} %` }),
        ),
      });
    const items = [
      toggle,
      node('Hoy', { icon: 'calendar', description: formatShort(st.today) }),
      node('Esta semana', { icon: 'calendar', description: formatShort(st.week), tooltip: 'De lunes a domingo' }),
      node('Este mes', { icon: 'calendar', description: formatShort(st.month) }),
      node('Total', { icon: 'graph', description: formatShort(st.total) }),
      node('Con agente de IA', { icon: 'sparkle', description: `${formatShort(st.withAgent)} · ${pct} %` }),
    ];
    if ('byPerson' in st) {
      const people = group('Por persona', 'organization', st.byPerson);
      people.collapsibleState = st.byPerson.length ? vscode.TreeItemCollapsibleState.Expanded : people.collapsibleState;
      items.push(people);
    }
    items.push(
      group('Por categoría', 'tag', st.byCategory),
      group('Por referencia', 'link', st.byReference.slice(0, TOP_REFERENCES)),
    );
    if (st.pending) {
      items.push(
        node('Sin confirmar', {
          icon: 'inbox',
          description: `${st.pending} propuesta(s)`,
          tooltip: 'No cuentan en las estadísticas hasta que se confirmen',
        }),
      );
    }
    if (errorFiles.length) {
      items.push(
        node('Hay archivos con filas con errores', {
          icon: 'warning',
          description: errorFiles.join(', '),
          tooltip: 'Esas filas no se cuentan. Ábrelos y corrígelos.',
        }),
      );
    }
    return items;
  }
}
