import * as vscode from 'vscode';
import { watch } from 'node:fs';
import * as path from 'node:path';
import { Change, FileDelta, findRoot, Range, ranges, Repository } from './jj';

const scheme = 'simple-jj-view';
type FileNode = { change: Change; file: FileDelta };
type Node = Change | FileNode;

function changeItem(change: Change): vscode.TreeItem {
    const title = change.title || (change.parents.length ? '(no description set)' : 'root()');
    const item = new vscode.TreeItem(`${change.current ? '@ ' : ''}${title}`,
        change.empty ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
    item.id = change.divergent ? change.id : change.change;
    item.description = [...change.bookmarks, change.change.slice(0, 8)].join('  ');
    item.tooltip = `${title}\nChange: ${change.change}\nCommit: ${change.id}`;
    if (change.conflict) item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    else if (change.current) item.iconPath = new vscode.ThemeIcon('target', new vscode.ThemeColor('focusBorder'));
    else item.iconPath = new vscode.ThemeIcon(change.immutable ? 'lock' : 'git-commit');
    return item;
}

function fileItem(node: FileNode): vscode.TreeItem {
    const { file, change } = node;
    const item = new vscode.TreeItem(path.posix.basename(file.after));
    const directory = path.posix.dirname(file.after);
    const renamed = file.before !== file.after;
    const detail = renamed ? `${file.before} → ${file.after}` : directory === '.' ? '' : directory;
    item.description = `${file.status}  ${detail}`.trimEnd();
    item.tooltip = `${file.status}  ${renamed ? detail : file.after}`;
    item.id = `${change.divergent ? change.id : change.change}:${file.after}`;
    const icons = { A: 'added', M: 'modified', D: 'removed', R: 'renamed', C: 'added' };
    const icon = icons[file.status];
    const color = icon === 'removed' ? 'deleted' : icon;
    item.iconPath = new vscode.ThemeIcon(`diff-${icon}`, new vscode.ThemeColor(`gitDecoration.${color}ResourceForeground`));
    item.command = { command: 'simple-jj-view.diff', title: 'Open Diff', arguments: [node] };
    return item;
}

class Changes implements vscode.TreeDataProvider<Node> {
    readonly updated = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.updated.event;
    rows: Change[] = [];

    constructor(readonly repo: Repository | undefined) {}

    getTreeItem(node: Node) {
        return 'file' in node ? fileItem(node) : changeItem(node);
    }

    async getChildren(node?: Node): Promise<Node[]> {
        if (!node) return this.rows;
        if (!this.repo || 'file' in node || node.empty) return [];
        const files = await this.repo.files(node.id);
        return files.map(file => ({ change: node, file }));
    }
}

function documentUri(id: string | undefined, file: string) {
    return vscode.Uri.from({ scheme, path: '/' + file, query: id ?? 'empty' });
}

async function openDiff({ change, file }: FileNode) {
    if (change.parents.length > 1 && file.status !== 'A') {
        void vscode.window.showWarningMessage('Cannot compare against a merged parent tree.');
        return;
    }
    const left = documentUri(file.status === 'A' ? undefined : change.parents[0], file.before);
    const right = documentUri(file.status === 'D' ? undefined : change.id, file.after);
    const title = `${path.posix.basename(file.after)} (${change.change.slice(0, 8)})`;
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
}

export async function activate(context: vscode.ExtensionContext) {
    const folders = vscode.workspace.workspaceFolders;
    const folder = folders?.length === 1 ? folders[0].uri : undefined;
    const root = folder?.scheme === 'file' ? findRoot(folder.fsPath) : undefined;
    const repo = root ? new Repository(root) : undefined;
    const tree = new Changes(repo);
    const view = vscode.window.createTreeView('simple-jj-view.changes', { treeDataProvider: tree });
    let range: Range = 'Default';
    let generation = 0;

    async function refresh() {
        if (!repo) {
            view.message = 'Open a single local jj workspace.';
            return;
        }
        const request = ++generation;
        try {
            const rows = await repo.changes(range);
            if (request !== generation) return;
            tree.rows = rows;
            view.message = rows.length ? undefined : 'No changes in this range.';
        } catch (error) {
            if (request !== generation) return;
            tree.rows = [];
            view.message = String(error);
        }
        tree.updated.fire();
    }

    async function selectRange() {
        const selected = await vscode.window.showQuickPick(Object.keys(ranges), { placeHolder: `Revision range: ${range}` });
        if (!selected) return;
        range = selected as Range;
        view.description = range === 'Default' ? undefined : range;
        await refresh();
    }

    context.subscriptions.push(view, tree.updated,
        vscode.commands.registerCommand('simple-jj-view.refresh', refresh),
        vscode.commands.registerCommand('simple-jj-view.scope', selectRange),
        vscode.commands.registerCommand('simple-jj-view.diff', openDiff),
        vscode.workspace.registerTextDocumentContentProvider(scheme, {
            provideTextDocumentContent(uri) {
                if (!repo || uri.query === 'empty') return '';
                return repo.text(uri.query, uri.path.slice(1));
            }
        })
    );

    if (repo) {
        let timer: NodeJS.Timeout | undefined;
        const schedule = () => {
            clearTimeout(timer);
            timer = setTimeout(refresh, 250);
        };
        const fallback = () => {
            context.subscriptions.push(vscode.window.onDidChangeWindowState(state => {
                if (state.focused) schedule();
            }));
        };
        try {
            const watcher = watch(path.join(repo.root, '.jj', 'repo', 'op_heads', 'heads'), schedule);
            watcher.once('error', fallback);
            context.subscriptions.push(new vscode.Disposable(() => watcher.close()));
        } catch {
            fallback();
        }
        context.subscriptions.push(new vscode.Disposable(() => clearTimeout(timer)));
    }
    await refresh();
    return tree;
}
