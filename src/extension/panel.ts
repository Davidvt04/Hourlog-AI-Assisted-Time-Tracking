import * as vscode from 'vscode';
import type { Config } from '../core/config.ts';
import { readEntries, type Entry } from '../core/entries.ts';
import { formatMinutes } from '../core/report.ts';

export class Node extends vscode.TreeItem {
  entry?: Entry;
  children?: Node[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface NodeOpts {
  description?: string;
  tooltip?: string;
  contextValue?: string;
  children?: Node[];
  entry?: Entry;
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
  if (opts.icon) n.iconPath = new vscode.ThemeIcon(opts.icon);
  if (opts.command) n.command = { command: opts.command, title: label };
  return n;
}

/** Panel lateral: cronómetro, resumen de hoy, propuestas de agentes y últimas entradas. */
export class HourlogPanel implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  private readonly getConfig: () => Config | undefined;
  private readonly timerStart: () => number | undefined;

  constructor(getConfig: () => Config | undefined, timerStart: () => number | undefined) {
    this.getConfig = getConfig;
    this.timerStart = timerStart;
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
    if (!config) return [node('Abre una carpeta para usar Hourlog', { icon: 'info' })];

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
      );
    } else {
      items.push(node('Iniciar cronómetro', { icon: 'play', command: 'hourlog.start' }));
    }
    items.push(node('Añadir entrada manual', { icon: 'add', command: 'hourlog.addManual' }));

    const { entries, errors } = readEntries(config.file, config.categories);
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

    const confirmed = entries.filter((e) => e.estado === 'confirmada');
    const todayMin = confirmed.filter((e) => e.fecha === today()).reduce((a, e) => a + e.minutos, 0);
    items.push(node('Hoy', { icon: 'calendar', description: formatMinutes(todayMin) }));

    const proposals = entries.filter((e) => e.estado === 'propuesta');
    items.push(
      node('Propuestas de agentes', {
        icon: 'inbox',
        description: String(proposals.length),
        collapsibleState: proposals.length
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None,
        children: proposals.map((e) =>
          node(e.titulo, {
            icon: 'sparkle',
            description: `${e.minutos} min · ${e.fecha}`,
            tooltip: `${e.descripcion}\n\n${e.categoria}${e.referencia ? ' · ' + e.referencia : ''}`,
            contextValue: 'proposal',
            entry: e,
          }),
        ),
      }),
    );

    const recent = confirmed.slice(-8).reverse();
    items.push(
      node('Últimas entradas', {
        icon: 'history',
        collapsibleState: recent.length
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None,
        children: recent.map((e) =>
          node(e.titulo, {
            icon: e.con_agente === 'si' ? 'sparkle' : 'account',
            description: `${e.minutos} min · ${e.fecha}`,
            tooltip: e.descripcion,
          }),
        ),
      }),
    );
    return items;
  }
}
