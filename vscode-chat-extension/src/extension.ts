import * as vscode from 'vscode';
import { ChatHandler } from './chat/chatHandler';

export function activate(context: vscode.ExtensionContext) {
    const chatHandler = new ChatHandler();

    let disposable = vscode.commands.registerCommand('extension.startChat', async () => {
        const userMessage = await vscode.window.showInputBox({ prompt: 'Ask a question' });
        if (userMessage) {
            const answer = await chatHandler.handleMessage(userMessage);
            vscode.window.showInformationMessage(answer);
        }
    });

    context.subscriptions.push(disposable);
}

export function deactivate() {}
