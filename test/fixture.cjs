const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const special = 'src/\u4e2d\u6587 # [1] %.ts';

function fixture() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'simple-jj-view-'));
    const root = path.join(temp, 'test repo');
    fs.mkdirSync(root);
    const jj = (...args) => execFileSync('jj', ['--no-pager', ...args], {
        cwd: root, encoding: 'utf8', stdio: 'pipe'
    });
    const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
    jj('git', 'init', '.');
    fs.mkdirSync(path.join(root, 'src'));
    write(special, 'const value = 1;\n');
    write('old.txt', 'renamed\n');
    write('deleted.txt', 'removed\n');
    jj('describe', '-m', 'Base');
    jj('bookmark', 'create', 'fixture-base');
    jj('new', '-m', 'Review');
    fs.renameSync(path.join(root, 'old.txt'), path.join(root, 'new.txt'));
    fs.unlinkSync(path.join(root, 'deleted.txt'));
    write(special, 'const value = 2;\n');
    write('added.txt', 'added\n');
    jj('status');
    return { root, temp, jj, write, cleanup: () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }) };
}

module.exports = { fixture, special };
