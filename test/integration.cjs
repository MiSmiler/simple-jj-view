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

exports.run = async () => {
    const run = vscode.commands.executeCommand;
    await run('simple-jj-view.changes.focus');
    await run('simple-jj-view.refresh');
    const extension = vscode.extensions.getExtension('mismiler.simple-jj-view');
    assert.ok(extension.isActive);
    const tree = extension.exports;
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
    require('node:fs').writeFileSync(require('node:path').join(cwd, 'added.txt'), 'squashed\n');
    execFileSync('jj', ['squash', '-u'], { cwd, stdio: 'pipe' });
    const rewritten = () => tree.rows.find(row => row.change === review.change && row.id !== review.id);
    await until(rewritten, 'No automatic refresh after jj squash');
    await tree.receive({ type: 'diff', id: rewritten().id, index: files.findIndex(file => file.status === 'A') });
    const updated = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.equal((await vscode.workspace.openTextDocument(updated.modified)).getText(), 'squashed\n');
    console.log('PASS: automatic refresh and new document after jj squash');
};
