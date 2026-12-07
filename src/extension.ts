import * as vscode from 'vscode';
import { HoverRegistration } from './hoverRegistration';
import { SignatureFilter } from './signatureFilter';
import { SourceHoverProvider } from './sourceHoverProvider';

export function activate(context: vscode.ExtensionContext): void {
    // 측정 로그는 출력 창 'Source Hover' 의 로그 수준을 Trace 로 바꿨을 때만 보인다.
    const log = vscode.window.createOutputChannel('Source Hover', { log: true });
    let registration: HoverRegistration | undefined;
    let filter: SignatureFilter | undefined;
    let lastEnsure = 0;
    const provider = new SourceHoverProvider(log, () => {
        registration?.onDefinitionFound();
        // Pylance 언어 서버가 재시작되면 클라이언트가 바뀔 수 있으므로 가끔 다시 확인한다 (이미 감쌌으면 아무것도 하지 않음).
        if (Date.now() - lastEnsure > 2000) {
            lastEnsure = Date.now();
            void filter?.ensure();
        }
    });
    registration = new HoverRegistration(provider, log);
    registration.waitForLanguageServer();
    filter = new SignatureFilter((document, position) => provider.lookup(document, position), log);
    context.subscriptions.push(log, registration, filter, provider);

    filter.installWhenReady();
}

export function deactivate(): void {}
