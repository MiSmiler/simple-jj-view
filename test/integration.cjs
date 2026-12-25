const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');
const { special } = require('./fixture.cjs');

async function until(predicate, message) {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await delay(100);
    }
    assert.fail(message);
}

async function checkFailures(GraphView, review) {
    const messages = [];
    const opened = [];
    let calls = 0;
    let rejectSlow;
    const repo = {
        changes: () => new Promise((_, reject) => { rejectSlow = reject; }),
        async files() {
            if (++calls === 1) throw Error('List unavailable');
            return [{ after: 'broken.txt' }, { after: 'ok.txt' }];
        }
    };
    const resources = vscode.Uri.file('/resources');
    const graph = new GraphView(resources, { get: () => undefined }, repo, async (_, file) => {
        if (file.after === 'broken.txt') throw Error('Simulated rejection');
        opened.push(file.after);
    });
    graph.view = { webview: { postMessage: message => messages.push(message) } };
    const failed = graph.refresh.run();
    rejectSlow(Error('Initial failure'));
    await failed;
    assert.match(messages.pop().message, /Initial failure/);
    const slow = graph.refresh.run();
    repo.changes = async () => [review];
    await graph.refresh.run();
    rejectSlow(Error('Cancelled'));
    await slow;
    assert.deepEqual(graph.rows, [review]);
    const id = review.id;
    await graph.receive({ type: 'files', id });
    assert.ok(!graph.files.has(id));
    graph.view.webview.options = { enableScripts: true, localResourceRoots: [resources, vscode.Uri.file('/theme')] };
    graph.icons = file => {
        if (file === 'ok.txt') throw Error('Invalid theme entry');
        return { image: 'first.svg' };
    };
    await graph.receive({ type: 'files', id });
    assert.equal(graph.icons, undefined);
    assert.deepEqual(graph.view.webview.options, { enableScripts: true, localResourceRoots: [resources] });
    assert.deepEqual(messages.at(-1).files, [{ after: 'broken.txt' }, { after: 'ok.txt' }]);
    console.log('PASS: invalid theme drops partial icons and revokes theme access');
    await graph.receive({ type: 'diff', id, index: 0 });
    await graph.receive({ type: 'diff', id, index: 1 });
    assert.deepEqual(messages.map(message => message.type), ['graph', 'error', 'files']);
    assert.deepEqual(opened, ['ok.txt']);
    assert.equal(calls, 2);
    graph.refresh.dispose();
    console.log('PASS: stale refresh, file list retry and diff failure isolation');
}

exports.run = async () => {
    const run = vscode.commands.executeCommand;
    await run('simple-jj-view.changes.focus');
    const { withinRoot } = require('../out/icons');
    assert.ok(withinRoot('/icons', '/icons/..foo'));
    assert.ok(!withinRoot('/icons', '/other'));
    if (process.platform === 'win32') assert.ok(!withinRoot('C:/icons', 'D:/other'));
    const extension = vscode.extensions.getExtension('mismiler.simple-jj-view');
    await until(() => extension.isActive, 'Graph did not activate the extension');
    const tree = extension.exports;
    await until(() => tree.rows.length, 'Initial refresh did not run');
    const [review] = tree.rows;
    assert.equal(review.title, 'Review');
    await until(() => tree.files.has(review.id), 'Graph did not request the current change');
    if (vscode.workspace.getConfiguration('workbench').get('iconTheme') === 'vs-seti') {
        const source = tree.icons('src/cart.ts');
        const test = tree.icons('test/cart.test.ts');
        assert.match(source.font, /seti\.woff/);
        assert.ok(source.character);
        assert.notDeepEqual(test, source);
        console.log('PASS: Seti file icons and compound extensions');
    }
    const files = await tree.files.get(review.id);
    assert.equal(files.length, 4);
    const expected = {
        A: ['', 'added\n'], D: ['removed\n', ''], R: ['renamed\n', 'renamed\n'],
        M: ['const value = 1;\n', 'const value = 2;\n']
    };
    for (const [index, file] of files.entries()) {
        await tree.receive({ type: 'diff', id: review.id, index });
        const active = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        await until(() => active() instanceof vscode.TabInputTextDiff && active().modified.path === '/' + file.after,
            `Missing diff tab for ${file.after}`);
        const { original, modified } = active();
        assert.equal(original.path, '/' + file.before);
        const left = await vscode.workspace.openTextDocument(original);
        const right = await vscode.workspace.openTextDocument(modified);
        assert.deepEqual([left.getText(), right.getText()], expected[file.status]);
        if (file.after === special) assert.equal(right.languageId, 'typescript');
    }
    console.log('PASS: activation, graph webview request, A/M/D/R diff tabs and virtual document content');
    const cwd = vscode.workspace.workspaceFolders[0].uri.fsPath;
    assert.ok(cwd.includes('simple-jj-view-') && cwd.endsWith('test repo'));
    execFileSync('jj', ['new', '-m', 'Automatic refresh'], { cwd, stdio: 'pipe' });
    await until(() => tree.rows[0]?.title === 'Automatic refresh', 'No automatic refresh after jj new');
    const history = tree.rows.find(row => row.id === review.id);
    await tree.receive({ type: 'diff', id: history.id, index: files.findIndex(file => file.status === 'M') });
    const input = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.equal(input.modified.query, review.id);
    assert.equal(input.original.query, review.parents[0]);
    console.log('PASS: automatic refresh after jj new and historical diff');
    for (const [index, file] of files.entries()) {
        const previous = vscode.window.tabGroups.activeTabGroup.activeTab;
        await tree.receive({ type: 'openFile', id: history.id, index });
        if (file.status === 'D') {
            assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, previous);
            continue;
        }
        const uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, file.after);
        await until(() => {
            const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
            return tab instanceof vscode.TabInputText && tab.uri.toString() === uri.toString();
        }, `Missing workspace editor for ${file.after}`);
    }
    console.log('PASS: historical file actions open workspace files and skip deletions');
    const write = (name, text) => require('node:fs').writeFileSync(require('node:path').join(cwd, name), text);
    write('added.txt', 'squashed\n');
    write('000-first.txt', 'inserted\n');
    execFileSync('jj', ['squash', '-u'], { cwd, stdio: 'pipe' });
    const rewritten = () => tree.rows.find(row => row.change === review.change && row.id !== review.id);
    await until(rewritten, 'No automatic refresh after jj squash');
    const id = rewritten().id;
    await until(() => tree.files.has(id), 'Graph did not reload the expanded change after jj squash');
    const target = file => file.after === 'added.txt';
    const index = (await tree.files.get(id)).findIndex(target);
    assert.ok(index > files.findIndex(target));
    await tree.receive({ type: 'diff', id, index });
    const updated = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.equal(updated.original.path, '/added.txt');
    assert.equal(updated.modified.path, '/added.txt');
    assert.equal(updated.original.query, 'empty');
    assert.equal(updated.modified.query, id);
    assert.equal((await vscode.workspace.openTextDocument(updated.original)).getText(), '');
    assert.equal((await vscode.workspace.openTextDocument(updated.modified)).getText(), 'squashed\n');
    console.log('PASS: automatic refresh and new document after jj squash');
    await run('workbench.view.explorer');
    await until(() => !tree.view?.visible, 'Graph stayed visible');
    execFileSync('jj', ['new', '-m', 'Hidden change'], { cwd, stdio: 'pipe' });
    await until(() => tree.refresh.dirty, 'Hidden change not detected');
    assert.notEqual(tree.rows[0]?.title, 'Hidden change');
    await run('simple-jj-view.changes.focus');
    await until(() => tree.rows[0]?.title === 'Hidden change', 'Graph did not catch up on reopen');
    console.log('PASS: hidden change loaded on return from Explorer');
    const current = () => tree.rows.find(row => row.current);
    const saved = current().id;
    write('added.txt', 'manual refresh\n');
    await run('simple-jj-view.refresh');
    assert.notEqual(current().id, saved);
    assert.ok(rewritten());
    const manual = current().id;
    write('added.txt', 'automatic refresh\n');
    await until(() => current().id !== manual, 'Saved edit not snapshotted');
    const edited = current().id;
    require('node:fs').unlinkSync(require('node:path').join(cwd, 'added.txt'));
    await until(() => current().id !== edited, 'Deletion not snapshotted');
    const deleted = current().id;
    assert.ok((await tree.repo.files(deleted)).some(file => file.status === 'D' && file.before === 'added.txt'));
    await run('workbench.view.explorer');
    await until(() => !tree.view?.visible, 'Graph stayed visible');
    write('created.txt', 'hidden\n');
    await until(() => tree.snapshotNeeded, 'Hidden creation not detected');
    await delay(500);
    assert.equal((await tree.repo.changes()).find(row => row.current).id, deleted);
    await run('simple-jj-view.changes.focus');
    await until(() => current().id !== deleted, 'Creation not snapshotted on return');
    console.log('PASS: manual snapshot, automatic edit and deletion, deferred hidden creation');

    tree.refresh.setFocused(false);
    execFileSync('jj', ['new', '-m', 'Unfocused change'], { cwd, stdio: 'pipe' });
    await until(() => tree.refresh.dirty, 'Unfocused change not detected');
    await delay(500);
    assert.notEqual(tree.rows[0]?.title, 'Unfocused change');
    tree.refresh.setFocused(true);
    await until(() => tree.rows[0]?.title === 'Unfocused change', 'Graph did not catch up on focus');
    console.log('PASS: unfocused change deferred until window focus');

    const bare = require('node:path').join(require('node:path').dirname(cwd), 'remote.git');
    execFileSync('git', ['init', '--bare', bare], { stdio: 'pipe' });
    execFileSync('jj', ['git', 'remote', 'add', 'origin', bare], { cwd, stdio: 'pipe' });
    execFileSync('jj', ['git', 'push', '--bookmark', 'fixture-base'], { cwd, stdio: 'pipe' });
    await until(() => tree.outgoing, 'Outgoing changes not computed');
    assert.equal(tree.outgoing.baseLabel, 'fixture-base@origin');
    const modIndex = tree.outgoing.files.findIndex(file => file.status === 'M');
    assert.ok(modIndex >= 0, 'Missing modified file in outgoing changes');
    await tree.receive({
        type: 'outgoingDiff',
        baseId: tree.outgoing.baseId,
        headId: tree.outgoing.headId,
        index: modIndex
    });
    const modFile = tree.outgoing.files[modIndex];
    await until(() => {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return tab instanceof vscode.TabInputTextDiff && tab.modified.path === '/' + modFile.after
            && tab.original.query === tree.outgoing.baseId && tab.modified.query === tree.outgoing.headId;
    }, 'Missing outgoing diff tab');
    await tree.receive({
        type: 'outgoingOpenFile',
        baseId: tree.outgoing.baseId,
        headId: tree.outgoing.headId,
        index: modIndex
    });
    const modUri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, modFile.after);
    await until(() => {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        return tab instanceof vscode.TabInputText && tab.uri.toString() === modUri.toString();
    }, 'Missing workspace editor for outgoing file');
    console.log('PASS: outgoing changes diff and openFile');

    await checkFailures(tree.constructor, review);
};
