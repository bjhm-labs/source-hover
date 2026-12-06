import * as vscode from 'vscode';
import { SourceHoverProvider } from './sourceHoverProvider';

export function activate(context: vscode.ExtensionContext): void {
    // 측정 로그는 출력 창 'Source Hover' 의 로그 수준을 Trace 로 바꿨을 때만 보인다.
    const log = vscode.window.createOutputChannel('Source Hover', { log: true });
    context.subscriptions.push(
        log,
        vscode.languages.registerHoverProvider({ language: 'python', scheme: 'file' }, new SourceHoverProvider(log)),
    );
}

export function deactivate(): void {}
