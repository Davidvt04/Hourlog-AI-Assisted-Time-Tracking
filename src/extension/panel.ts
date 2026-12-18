import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Config } from '../core/config.ts';
import { listCsvFiles, readEntries, type Entry } from '../core/entries.ts';
import { formatShort } from '../core/report.ts';
import { buildStats, buildTeamStats, type Stats, type TeamStats } from '../core/stats.ts';

export class Node extends vscode.TreeItem {
  entry?: Entry;
  index?: number; // position of the entry in the CSV (among the valid ones), to edit or delete it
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

/** One section of the side panel. There are three: actions and proposals, recent entries, and statistics. */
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
    if (!config) return placeholder('Open a folder to use Hourlog');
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
        node('Stop and record', {
          icon: 'debug-stop',
          description: `running: ${Math.floor(mins / 60)}:${pad(mins % 60)}`,
          command: 'hourlog.stop',
        }),
        node('Discard timer', { icon: 'trash', description: 'without recording', command: 'hourlog.cancel' }),
      );
    } else {
      items.push(node('Start timer', { icon: 'play', command: 'hourlog.start' }));
    }
    items.push(node('Add manual entry', { icon: 'add', command: 'hourlog.addManual' }));
    items.push(node('Manage categories', { icon: 'tag', command: 'hourlog.manageCategories' }));
    const unset = config.personSource === 'git' || config.personSource === 'system';
    items.push(
      node(`Person: ${config.person}`, {
        icon: 'account',
        description:
          config.personSource === 'local'
            ? 'click to change'
            : config.personSource === 'shared'
              ? 'set in .hourlog.json · click to set yours'
              : `${config.personSource === 'git' ? 'taken from Git' : 'from the system'} · click to set it`,
        tooltip: `Your CSV: ${path.relative(config.root, config.file)}${unset ? '\nThe name is not set: it may change if your Git configuration changes.' : ''}`,
        command: 'hourlog.setPerson',
      }),
    );

    if (errors.length) {
      items.push(
        node('The CSV has rows with errors', {
          icon: 'warning',
          description: 'click to open it',
          tooltip: errors.slice(0, 5).join('\n'),
          command: 'hourlog.openCsv',
        }),
      );
    }

    const proposals = entries.map((e, index) => ({ e, index })).filter(({ e }) => e.status === 'proposed');
    items.push(
      node('Agent proposals', {
        icon: 'inbox',
        description: String(proposals.length),
        collapsibleState: proposals.length
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None,
        children: proposals.map(({ e, index }) =>
          node(e.title, {
            icon: 'sparkle',
            description: `${e.minutes} min · ${e.date}`,
            tooltip: `${e.description}\n\n${e.category}${e.reference ? ' · ' + e.reference : ''}`,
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
    // Most recent first by date; on the same date, the last one written to the file. Manual entries can have any date.
    const list = entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.status === 'confirmed')
      .sort((a, b) => (a.e.date === b.e.date ? b.i - a.i : a.e.date < b.e.date ? 1 : -1))
      .slice(0, RECENT_LIMIT);
    if (!list.length) return placeholder(hasErrors ? 'There are rows with errors in the CSV' : 'No confirmed entries yet');
    return list.map(({ e, i }) =>
      node(e.title, {
        icon: e.with_agent === 'yes' ? 'sparkle' : 'account',
        contextValue: 'entry',
        entry: e,
        index: i,
        description: `${formatShort(e.minutes)} · ${e.date}`,
        tooltip: `${e.description}\n\n${e.category}${e.reference ? ' · ' + e.reference : ''}${e.start ? `\n${e.start}-${e.end}` : ''}`,
      }),
    );
  }

  private stats(config: Config, ownEntries: Entry[]): Node[] {
    const team = this.statsScope() === 'team';
    // The toggle always goes first, even without data, so you can switch back.
    const toggle = node(team ? 'Team (all people)' : 'Just me', {
      icon: team ? 'organization' : 'account',
      description: 'click to change',
      tooltip: team ? 'Adds up the CSVs of all the people in the folder' : 'Only your CSV',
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
    if (!st.total && !st.pending) return [toggle, ...placeholder('No data yet')];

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
      node('Today', { icon: 'calendar', description: formatShort(st.today) }),
      node('This week', { icon: 'calendar', description: formatShort(st.week), tooltip: 'Monday to Sunday' }),
      node('This month', { icon: 'calendar', description: formatShort(st.month) }),
      node('Total', { icon: 'graph', description: formatShort(st.total) }),
      node('With AI agent', { icon: 'sparkle', description: `${formatShort(st.withAgent)} · ${pct} %` }),
    ];
    if ('byPerson' in st) {
      const people = group('By person', 'organization', st.byPerson);
      people.collapsibleState = st.byPerson.length ? vscode.TreeItemCollapsibleState.Expanded : people.collapsibleState;
      items.push(people);
    }
    items.push(
      group('By category', 'tag', st.byCategory),
      group('By reference', 'link', st.byReference.slice(0, TOP_REFERENCES)),
    );
    if (st.pending) {
      items.push(
        node('Unconfirmed', {
          icon: 'inbox',
          description: `${st.pending} proposal(s)`,
          tooltip: 'They do not count in the statistics until they are confirmed',
        }),
      );
    }
    if (errorFiles.length) {
      items.push(
        node('Some files have rows with errors', {
          icon: 'warning',
          description: errorFiles.join(', '),
          tooltip: 'Those rows are not counted. Open the files and fix them.',
        }),
      );
    }
    return items;
  }
}
