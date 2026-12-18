// A minimal stand-in for the `vscode` module, enough to test the side panel without VS Code.
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 } as const;
type CollapsibleState = (typeof TreeItemCollapsibleState)[keyof typeof TreeItemCollapsibleState];

export class TreeItem {
  label: string;
  collapsibleState: CollapsibleState;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  command?: { command: string; title: string };
  constructor(label: string, collapsibleState: CollapsibleState = TreeItemCollapsibleState.None) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

export class ThemeIcon {
  id: string;
  constructor(id: string) {
    this.id = id;
  }
}

export class EventEmitter<T> {
  private listeners: ((e: T) => void)[] = [];
  event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return { dispose: () => undefined };
  };
  fire(e: T) {
    this.listeners.forEach((l) => l(e));
  }
}
