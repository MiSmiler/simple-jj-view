import * as vscode from 'vscode';
import { watch } from 'node:fs';
import * as path from 'node:path';
import { Change, FileDelta, findRoot, Outgoing, ranges, Repository } from './jj';
import { changeInfo, layout } from './graph';
import { Refresh } from './refresh';
import { loadIcons } from './icons';

const scheme = 'simple-jj-view';

function documentUri(id: string | undefined, file: string) {
    return vscode.Uri.from({ scheme, path: '/' + file, query: id ?? 'empty' });
}

async function openRangeDiff(baseId: string | undefined, headId: string | undefined, file: FileDelta, label: string) {
    const left = documentUri(file.status === 'A' ? undefined : baseId, file.before);
    const right = documentUri(file.status === 'D' ? undefined : headId, file.after);
    const title = `${path.posix.basename(file.after)} (${label})`;
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true });
}

async function openDiff(change: Change, file: FileDelta) {
    if (change.parents.length > 1 && file.status !== 'A') {
        void vscode.window.showWarningMessage('Cannot compare against a merged parent tree.');
        return;
    }
    await openRangeDiff(change.parents[0], change.id, file, change.change.slice(0, 8));
}

class GraphView implements vscode.WebviewViewProvider {
    private view?: vscode.WebviewView;
    private range: typeof ranges[number];
    readonly refresh = new Refresh(signal => this.load(signal));
    private message = 'Loading changes...';
    private files = new Map<string, Promise<FileDelta[]>>();
    rows: Change[] = [];
    outgoing?: Outgoing;

    constructor(private resources: vscode.Uri, private state: vscode.Memento, private repo?: Repository,
        private showDiff = openDiff) {
        const saved = state.get<string>('revisionRange');
        this.range = ranges.find(range => range.id === saved) ?? ranges[0];
    }

    private icons?: NonNullable<Awaited<ReturnType<typeof loadIcons>>>['lookup'];
    private iconVersion = 0;

    async resolveWebviewView(view: vscode.WebviewView) {
        this.view = view;
        const visibility = view.onDidChangeVisibility(() => this.refresh.setVisible(view.visible));
        void this.refresh.setVisible(view.visible);
        const web = view.webview;
        web.options = { enableScripts: true, localResourceRoots: [this.resources] };
        const uri = (name: string) => web.asWebviewUri(vscode.Uri.joinPath(this.resources, name));
        const listener = web.onDidReceiveMessage(message => this.receive(message));
        const updateIcons = async () => {
            const version = ++this.iconVersion;
            const icons = await loadIcons(web).catch(error => {
                console.warn('Unable to load file icon theme:', error);
                return undefined;
            });
            if (version !== this.iconVersion || this.view !== view) return;
            const localResourceRoots = icons ? [this.resources, icons.root] : [this.resources];
            web.options = { enableScripts: true, localResourceRoots };
            this.icons = icons?.lookup;
            void web.postMessage({
                type: 'icons',
                outgoingFiles: this.outgoing ? this.withIcons(this.outgoing.files) : undefined
            });
        };
        const configuration = vscode.workspace.onDidChangeConfiguration(event => {
            if (event.affectsConfiguration('workbench.iconTheme')) void updateIcons();
        });
        const colors = vscode.window.onDidChangeActiveColorTheme(updateIcons);
        view.onDidDispose(() => {
            listener.dispose();
            configuration.dispose();
            colors.dispose();
            visibility.dispose();
            if (this.view === view) {
                this.refresh.setVisible(false);
                this.view = undefined;
            }
        });
        await updateIcons();
        if (this.view !== view) return;
        web.html = `<!doctype html><html><head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource}; script-src ${web.cspSource}; img-src ${web.cspSource}; font-src ${web.cspSource};">
            <link rel="stylesheet" href="${uri('graph.css')}">
            </head><body data-vscode-context='{"preventDefaultContextMenuItems":true}'><main></main><script src="${uri('graph.js')}"></script></body></html>`;
    }

    private withIcons(files: FileDelta[]) {
        const lookup = this.icons;
        if (!lookup) return files;
        try {
            return files.map(file => ({ ...file, icon: lookup(file.after) }));
        } catch (error) {
            console.warn('Disabling invalid file icon theme:', error);
            this.icons = undefined;
            if (this.view) {
                this.view.webview.options = { enableScripts: true, localResourceRoots: [this.resources] };
            }
            return files;
        }
    }

    private publish() {
        if (!this.view) return;
        const outgoing = this.outgoing ? {
            ...this.outgoing,
            files: this.withIcons(this.outgoing.files)
        } : undefined;
        void this.view.webview.postMessage({
            type: 'graph',
            rows: layout(this.rows),
            outgoing,
            message: this.message
        });
    }

    async receive(message: { type: string; id?: string; baseId?: string; headId?: string; index?: number }) {
        if (message.type === 'ready') return this.publish();
        if (message.type === 'outgoingDiff' || message.type === 'outgoingOpenFile') {
            const outgoing = this.outgoing;
            if (!outgoing || !this.repo || typeof message.index !== 'number') return;
            if (outgoing.baseId !== message.baseId || outgoing.headId !== message.headId) return;
            const file = outgoing.files[message.index];
            if (!file) return;
            try {
                if (message.type === 'outgoingDiff') {
                    await openRangeDiff(outgoing.baseId, outgoing.headId, file, 'Outgoing');
                } else if (file.status !== 'D') {
                    const uri = vscode.Uri.joinPath(vscode.Uri.file(this.repo.root), file.after);
                    await vscode.commands.executeCommand('vscode.open', uri);
                }
            } catch (error) {
                const action = message.type === 'outgoingDiff' ? 'open diff for' : 'open';
                void vscode.window.showErrorMessage(`Cannot ${action} ${file.after}: ${error}`);
            }
            return;
        }
        const change = this.rows.find(row => row.id === message.id);
        if (!change || !this.repo || change.empty) return;
        let pending = this.files.get(change.id);
        if (!pending) {
            pending = this.repo.files(change.id);
            this.files.set(change.id, pending);
        }
        let files: FileDelta[];
        try {
            files = await pending;
        } catch (error) {
            if (this.files.get(change.id) !== pending) return;
            this.files.delete(change.id);
            void this.view?.webview.postMessage({ type: 'error', id: change.id, message: String(error) });
            return;
        }
        if (this.files.get(change.id) !== pending) return;
        if (message.type === 'files') {
            void this.view?.webview.postMessage({ type: 'files', id: change.id, files: this.withIcons(files) });
        } else if (typeof message.index === 'number') {
            const file = files[message.index];
            if (!file) return;
            try {
                if (message.type === 'diff') {
                    await this.showDiff(change, file);
                } else if (message.type === 'openFile' && file.status !== 'D') {
                    const uri = vscode.Uri.joinPath(vscode.Uri.file(this.repo.root), file.after);
                    await vscode.commands.executeCommand('vscode.open', uri);
                }
            } catch (error) {
                const action = message.type === 'diff' ? 'open diff for' : 'open';
                void vscode.window.showErrorMessage(`Cannot ${action} ${file.after}: ${error}`);
            }
        }
    }

    private snapshotNeeded = false;
    private snapshot?: Promise<string>;

    workingCopyChanged() {
        this.snapshotNeeded = true;
        this.refresh.invalidate();
    }

    refreshNow() {
        this.snapshotNeeded = true;
        return this.refresh.run();
    }

    private async load(signal: AbortSignal) {
        try {
            // Superseded reads can be cancelled, but let an active jj snapshot finish.
            if (this.snapshot) await this.snapshot;
            if (signal.aborted) return;
            if (this.repo && this.snapshotNeeded) {
                this.snapshotNeeded = false;
                this.snapshot = this.repo.snapshot().finally(() => { this.snapshot = undefined; });
                await this.snapshot;
                if (signal.aborted) return;
            }
            const [rows, outgoing] = this.repo
                ? await Promise.all([
                    this.repo.changes(this.range, signal),
                    this.repo.outgoing ? this.repo.outgoing(signal).catch(error => {
                        if (signal.aborted) throw error;
                        console.warn('Unable to compute outgoing changes:', error);
                        return undefined;
                    }) : Promise.resolve(undefined)
                ])
                : [[], undefined];
            if (signal.aborted) return;
            this.rows = rows;
            this.outgoing = outgoing;
            this.message = this.repo ? 'No changes in this range.' : 'Open a single local jj workspace.';
        } catch (error) {
            if (signal.aborted) return;
            this.rows = [];
            this.outgoing = undefined;
            this.message = String(error);
        }
        const ids = new Set(this.rows.map(row => row.id));
        for (const id of this.files.keys()) if (!ids.has(id)) this.files.delete(id);
        this.publish();
    }

    copyChange(target: { commitId: string } | undefined, format: (row: Change) => string) {
        const row = this.rows.find(item => item.id === target?.commitId);
        if (!row) return vscode.window.showWarningMessage('Change no longer visible. Reopen the context menu.');
        return vscode.env.clipboard.writeText(format(row));
    }

    syncRangeLabel() {
        return vscode.commands.executeCommand('setContext', 'simple-jj-view.range', this.range.id);
    }

    selectRange() {
        const choices = ranges.map(range => ({
            range, label: range.label, detail: range.detail,
            description: range === this.range ? '$(check) Current' : undefined
        }));
        const picker = vscode.window.createQuickPick<typeof choices[number]>();
        picker.placeholder = 'Select revision range';
        picker.matchOnDetail = true;
        picker.items = choices;
        picker.activeItems = choices.filter(choice => choice.range === this.range);
        picker.onDidAccept(async () => {
            const selected = picker.activeItems[0];
            if (!selected) return;
            picker.hide();
            if (selected.range === this.range) return;
            this.range = selected.range;
            await Promise.all([
                this.syncRangeLabel(),
                this.state.update('revisionRange', this.range.id),
                this.refresh.run()
            ]);
        });
        picker.onDidHide(() => picker.dispose());
        picker.show();
    }
}

export async function activate(context: vscode.ExtensionContext) {
    const folders = vscode.workspace.workspaceFolders;
    const folder = folders?.length === 1 ? folders[0].uri : undefined;
    const root = folder?.scheme === 'file' ? findRoot(folder.fsPath) : undefined;
    const repo = root ? new Repository(root) : undefined;
    const graph = new GraphView(vscode.Uri.joinPath(context.extensionUri, 'resources'), context.workspaceState, repo);
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('simple-jj-view.changes', graph),
        vscode.commands.registerCommand('simple-jj-view.copyInfo', target => graph.copyChange(target, changeInfo)),
        vscode.commands.registerCommand('simple-jj-view.copyId', target => graph.copyChange(target, row => row.change)),
        graph.refresh,
        vscode.commands.registerCommand('simple-jj-view.refresh', () => graph.refreshNow()),
        vscode.commands.registerCommand('simple-jj-view.scope', () => graph.selectRange()),
        ...ranges.map(range => vscode.commands.registerCommand(`simple-jj-view.scope.${range.id}`, () => graph.selectRange())),
        vscode.workspace.registerTextDocumentContentProvider(scheme, {
            provideTextDocumentContent(uri) {
                if (!repo || uri.query === 'empty') return '';
                return repo.text(uri.query, uri.path.slice(1));
            }
        })
    );

    if (repo) {
        const files = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(repo.root, '**/*'));
        const changed = (uri: vscode.Uri) => {
            const relative = path.relative(repo.root, uri.fsPath);
            if (relative.split(path.sep).some(part => /^\.(git|jj)$/i.test(part))) return;
            graph.workingCopyChanged();
        };
        context.subscriptions.push(files, files.onDidCreate(changed), files.onDidChange(changed), files.onDidDelete(changed));
        graph.workingCopyChanged();

        let watcherFailed = false;
        graph.refresh.setFocused(vscode.window.state.focused);
        context.subscriptions.push(vscode.window.onDidChangeWindowState(state => {
            if (state.focused && watcherFailed) graph.refresh.invalidate();
            void graph.refresh.setFocused(state.focused);
        }));

        const schedule = () => graph.refresh.invalidate();
        try {
            const watcher = watch(path.join(repo.root, '.jj', 'repo', 'op_heads', 'heads'), schedule);
            let closed = false;
            const close = () => {
                if (closed) return;
                closed = true;
                watcher.close();
            };
            watcher.on('error', () => {
                if (closed) return;
                close();
                watcherFailed = true;
            });
            context.subscriptions.push(new vscode.Disposable(close));
        } catch {
            watcherFailed = true;
        }
    }
    await graph.syncRangeLabel();
    return graph;
}
