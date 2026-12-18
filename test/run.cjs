const path = require('node:path');
const fs = require('node:fs');
const { runTests } = require('@vscode/test-electron');
const { fixture } = require('./fixture.cjs');

async function main() {
    const { root, temp, cleanup } = fixture();
    const local = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe');
    try {
        await runTests({
            vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || (fs.existsSync(local) ? local : undefined),
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: require.resolve('./integration.cjs'),
            launchArgs: [root, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome',
                '--skip-release-notes', '--user-data-dir', path.join(temp, 'profile'),
                '--extensions-dir', path.join(temp, 'extensions')]
        });
    } finally {
        cleanup();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
