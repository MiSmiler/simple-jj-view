const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Repository, findRoot, ranges } = require('../out/jj');
const { fixture, special } = require('./fixture.cjs');
const { layout, changeInfo } = require('../out/graph');
const { Refresh } = require('../out/refresh');

test('refresh coalesces hidden changes and cancels superseded requests', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const signals = [];
    const refresh = new Refresh(async signal => signals.push(signal));
    refresh.setVisible(true);
    refresh.invalidate();
    refresh.setVisible(false);
    for (let i = 0; i < 10; i++) refresh.invalidate();
    t.mock.timers.tick(1000);
    assert.equal(signals.length, 1);
    refresh.setVisible(true);
    refresh.setVisible(false);
    refresh.setVisible(true);
    assert.equal(signals.length, 2);
    assert.ok(signals[0].aborted);
    refresh.invalidate();
    refresh.invalidate();
    t.mock.timers.tick(250);
    assert.equal(signals.length, 3);
    refresh.invalidate();
    refresh.dispose();
    t.mock.timers.tick(1000);
    assert.equal(signals.length, 3);
    assert.ok(signals[2].aborted);
});

test('separate heads, merge lanes and convergence at the shared ancestor', () => {
    const [head, merge, side, first, base] = layout([
        { id: 'head', parents: ['base'] },
        { id: 'merge', parents: ['first', 'side'] },
        { id: 'side', parents: ['base'] },
        { id: 'first', parents: ['base'] },
        { id: 'base', parents: ['outside-range'] }
    ]);
    assert.deepEqual([head.column, merge.column, side.column, first.column, base.column], [0, 1, 2, 1, 0]);
    assert.deepEqual(merge.bottom.map(edge => [edge.from, edge.to]), [[0, 0], [1, 1], [1, 2]]);
    assert.notEqual(side.color, first.color);
    assert.equal(first.color, merge.color);
    assert.deepEqual(base.top.map(edge => [edge.from, edge.to]), [[0, 0], [1, 0], [2, 0]]);
    assert.deepEqual(base.bottom, []);
});

test('graph prioritizes each workspace branch without moving @ above its children', async t => {
    const { root, temp, jj, cleanup } = fixture();
    t.after(cleanup);
    const other = path.join(temp, 'ws2');
    const tip = 'Long title with spaces '.repeat(6).trim();
    jj('workspace', 'add', other, '-r', '@');
    jj('-R', other, 'describe', '-m', 'Other');
    jj('-R', other, 'new', '-m', tip);
    jj('-R', other, 'rebase', '-s', '@-', '-o', 'fixture-base');
    jj('-R', other, 'edit', '@-');
    jj('config', 'set', '--repo', 'ui.log-word-wrap', 'true');
    jj('config', 'set', '--repo', 'revsets.log', 'all()');
    jj('config', 'set', '--repo', 'revsets.log-graph-prioritize', 'present(@)');

    const primary = await new Repository(root).changes();
    const secondary = await new Repository(other).changes();
    assert.deepEqual(primary.slice(0, 4).map(row => row.title), ['Review', tip, 'Other', 'Base']);
    assert.deepEqual(secondary.slice(0, 4).map(row => row.title), [tip, 'Other', 'Review', 'Base']);
    assert.ok(primary[0].current);
    assert.ok(secondary[1].current);
});

test('real revisions, exact paths and read-only snapshots', async t => {
    const { root, temp, jj, write, cleanup } = fixture();
    t.after(cleanup);
    assert.equal(findRoot(temp), undefined);
    assert.equal(findRoot(path.join(root, 'src')), root);
    const repo = new Repository(root);
    const op = () => jj('--ignore-working-copy', 'op', 'log', '-n', '1', '--no-graph', '-T', 'id');
    const original = op();
    write(special, 'not snapshotted');
    const [review, base] = await repo.changes();
    assert.equal(review.current, true);
    assert.equal(review.title, 'Review');
    assert.deepEqual(review.parents, [base.id]);
    assert.ok(base.bookmarks.includes('fixture-base'));
    assert.equal(changeInfo(base), `Base\nChange ID: ${base.change}\nCommit ID: ${base.id}\nBookmarks: fixture-base`);
    assert.match(changeInfo({ ...review, empty: true, title: '' }), /^@ \(empty\) \(no description set\)\n/);
    const files = await repo.files(review.id);
    assert.deepEqual(files.map(f => f.status).sort(), ['A', 'D', 'M', 'R']);
    assert.deepEqual(files.find(f => f.status === 'R'), { status: 'R', before: 'old.txt', after: 'new.txt' });
    assert.equal(await repo.text(review.id, special), 'const value = 2;\n');
    assert.equal(await repo.text(base.id, special), 'const value = 1;\n');
    await assert.rejects(repo.text('@', special), /Invalid revision/);
    assert.equal(op(), original);
    write('binary.dat', 'a\0b');
    jj('status');
    const [binary] = await repo.changes();
    await assert.rejects(repo.text(binary.id, 'binary.dat'), /Binary files/);
    jj('new', 'fixture-base', '-m', 'Other branch');
    const [, stack, recent, everything] = ranges;
    assert.deepEqual(ranges.map(range => range.label), [
        'jj log', "jj log -r 'ancestors(::@ & mutable(), 2)'", "jj log -r '::@' -n 30", "jj log -r 'all()'"
    ]);
    jj('config', 'set', '--repo', 'revset-aliases."immutable_heads()"', 'fixture-base');
    const focused = await repo.changes(stack);
    assert.deepEqual(focused.map(row => row.title), ['Other branch', 'Base']);
    assert.ok(focused[1].immutable);
    const all = await repo.changes(everything);
    assert.ok(all.some(row => row.title === 'Review'));
    assert.ok(all.some(row => row.immutable && !row.parents.length));
    const ancestors = await repo.changes(recent);
    assert.ok(!ancestors.some(row => row.title === 'Review'));
    write(special, 'conflicting edit\n');
    jj('new', '@', review.change, '-m', 'Merge');
    assert.ok((await repo.changes(everything)).some(row => row.current && row.conflict));
});
