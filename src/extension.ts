import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext) {
    const helloWorld = vscode.commands.registerCommand('simple-jj-view.helloWorld', () => {
        void vscode.window.showInformationMessage('Hello from Simple JJ View!');
    });

    context.subscriptions.push(helloWorld);
}
