import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

export interface Change {
    id: string;
    change: string;
    parents: string[];
    bookmarks: string[];
    title: string;
    authorName: string;
    authorEmail: string;
    timestamp: string;
    current: boolean;
    immutable: boolean;
    conflict: boolean;
    divergent: boolean;
    empty: boolean;
}

export interface FileDelta {
    status: 'A' | 'M' | 'D' | 'R' | 'C';
    before: string;
    after: string;
}

export interface Outgoing {
    baseId: string;
    headId: string;
    baseLabel: string;
    count: number;
    files: FileDelta[];
}

function preset(id: string, detail: string, revset?: string, limit?: number) {
    const args = revset ? ['-r', revset] : [];
    if (limit) args.push('-n', String(limit));
    const suffix = limit ? ` -n ${limit}` : '';
    return {
        id, detail, args,
        label: revset ? `jj log -r '${revset}'${suffix}` : 'jj log'
    };
}

export const ranges = [
    preset('default', 'Use the default revision range configured in jj.'),
    preset('stack', 'Show mutable ancestors of @ and their immediate parents.', 'ancestors(::@ & mutable(), 2)'),
    preset('recent', 'Show up to 30 revisions from @ and its ancestors.', '::@', 30),
    preset('all', 'Show all visible revisions, including immutable history.', 'all()')
];

// A record separator distinguishes changes from graph-only lines and is escaped inside JSON.
const changeTemplate = String.raw`"\x1e" ++ json({
    "id" => commit_id, "change" => change_id,
    "parents" => parents.map(|p| p.commit_id()),
    "bookmarks" => bookmarks.map(|b| stringify(b)),
    "title" => description.first_line(),
    "authorName" => author.name(), "authorEmail" => author.email(),
    "timestamp" => committer.timestamp().local().format("%Y-%m-%d %H:%M:%S"),
    "current" => current_working_copy,
    "immutable" => immutable, "conflict" => conflict,
    "divergent" => divergent, "empty" => empty
}) ++ "\n"`;

const fileTemplate = String.raw`self.diff().files().map(|f| json({
    "status" => f.status_char(), "before" => f.source().path(), "after" => f.target().path()
}) ++ "\n").join("")`;

const diffTemplate = String.raw`json({
    "status" => status_char, "before" => source.path(), "after" => target.path()
}) ++ "\n"`;

const remoteHeadTemplate = String.raw`json({
    "id" => commit_id,
    "bookmarks" => remote_bookmarks.filter(|b| b.remote() != "git").map(|b| stringify(b))
}) ++ "\n"`;

const outgoingRevisionTemplate = String.raw`json({
    "id" => commit_id, "current" => current_working_copy
}) ++ "\n"`;

const nonGitRemoteBookmarks = 'remote_bookmarks(remote=~exact:"git")';

export function findRoot(folder: string): string | undefined {
    let dir = folder;
    while (!existsSync(path.join(dir, '.jj'))) {
        const parent = path.dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
    }
    return dir;
}

const execute = promisify(execFile);

export class Repository {
    constructor(readonly root: string) {}

    snapshot() {
        return this.execute(['status', '--quiet']);
    }

    private run(args: string[], signal?: AbortSignal) {
        return this.execute(['--ignore-working-copy', ...args], signal);
    }

    private async execute(args: string[], signal?: AbortSignal): Promise<string> {
        try {
            const result = await execute('jj', ['--no-pager', '--color', 'never', ...args], {
                cwd: this.root, signal, windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024
            });
            return result.stdout;
        } catch (error) {
            const failure = error as NodeJS.ErrnoException & { stderr?: string };
            if (failure.code === 'ENOENT') throw new Error('Cannot find jj on PATH or the workspace is missing.');
            throw new Error(failure.stderr?.trim() || failure.message);
        }
    }

    async changes(range = ranges[0], signal?: AbortSignal): Promise<Change[]> {
        // Only graph mode honors jj's workspace-specific revsets.log-graph-prioritize.
        const output = await this.run([
            '--config', 'ui.log-word-wrap=false', 'log', ...range.args, '-T', changeTemplate
        ], signal);
        return output.split('\x1e').slice(1).map(record => JSON.parse(record.split('\n', 1)[0]));
    }

    async files(id: string): Promise<FileDelta[]> {
        const output = await this.run(['log', '--no-graph', '-r', id, '-T', fileTemplate]);
        return output.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
    }

    async outgoing(signal?: AbortSignal): Promise<Outgoing | undefined> {
        const parseLines = <T>(output: string): T[] =>
            output.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));

        const candidates = parseLines<{ id: string; bookmarks: string[] }>(await this.run([
            'log', '--no-graph', '-r', `heads(::@ & ${nonGitRemoteBookmarks})`, '-T', remoteHeadTemplate
        ], signal));

        let base = candidates.length === 1 ? candidates[0] : undefined;
        if (candidates.length > 1) {
            const trunk = parseLines<{ id: string; bookmarks: string[] }>(await this.run([
                'log', '--no-graph', '-r', `trunk() & ::@ & ${nonGitRemoteBookmarks}`, '-T', remoteHeadTemplate
            ], signal));
            if (trunk.length === 1) base = trunk[0];
        }
        if (!base) return undefined;

        const revisions = parseLines<{ id: string; current: boolean }>(await this.run([
            'log', '--no-graph', '-r', `${base.id}..@`, '-T', outgoingRevisionTemplate
        ], signal));
        const head = revisions.find(item => item.current);
        if (!revisions.length || !head) return undefined;

        const files = parseLines<FileDelta>(await this.run([
            'diff', '--from', base.id, '--to', head.id, '-T', diffTemplate
        ], signal));
        if (!files.length) return undefined;

        return {
            baseId: base.id,
            headId: head.id,
            baseLabel: base.bookmarks.join(', ') || base.id.slice(0, 8),
            count: revisions.length,
            files
        };
    }

    async text(id: string, file: string): Promise<string> {
        if (!/^[a-f0-9]{40,64}$/.test(id)) throw new Error('Invalid revision.');
        const text = await this.run(['file', 'show', '-r', id, '--', `root-file:${JSON.stringify(file)}`]);
        if (text.includes('\0')) throw new Error('Binary files are not supported.');
        return text;
    }
}
