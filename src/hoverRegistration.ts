// Hover 제공자 등록을 관리한다.
// VS Code 는 문서 선택자 점수가 같은 Hover 제공자들 중 나중에 등록된 것을 먼저 그린다.
// Pylance 는 언어 서버가 시작된 뒤(재시작 포함)에 Hover 를 등록하므로, 그보다 뒤에 다시 등록해야
// 원본 소스가 Pylance 시그니처보다 위에 온다. 순서는 표시 위치만 바꾸며, 실패해도 Hover 내용은 그대로다.

import * as vscode from 'vscode';

// Python 파일과 Jupyter Notebook 의 Python 코드 셀 (마크다운·다른 언어 셀은 제외된다)
export const SELECTOR: vscode.DocumentSelector = [
    { language: 'python', scheme: 'file' },
    { language: 'python', notebookType: 'jupyter-notebook' },
];

export function isSupported(document: vscode.TextDocument): boolean {
    return vscode.languages.match(SELECTOR, document) > 0;
}
const READY_POLL_MS = 500;
const READY_POLL_LIMIT = 240;          // 최대 2분
const REFRESH_INTERVAL_MS = 10_000;    // 언어 서버 재시작 대비 재등록은 10초에 한 번까지

async function languageServerResponds(uri: vscode.Uri): Promise<boolean> {
    const legend = await Promise.resolve(vscode.commands.executeCommand<vscode.SemanticTokensLegend | undefined>(
        'vscode.provideDocumentSemanticTokensLegend', uri)).catch(() => undefined);
    if (legend) {
        return true;
    }
    const symbols = await Promise.resolve(vscode.commands.executeCommand<unknown[] | undefined>(
        'vscode.executeDocumentSymbolProvider', uri)).catch(() => undefined);
    return !!symbols && symbols.length > 0;
}

export class HoverRegistration implements vscode.Disposable {
    private registration: vscode.Disposable;
    private lastRegistered = 0;
    private serverReady = false;
    private refreshScheduled = false;
    private polling: NodeJS.Timeout | undefined;
    private disposed = false;
    // 테스트와 진단용: 지금까지 다시 등록한 횟수
    reregistrations = 0;

    constructor(private readonly provider: vscode.HoverProvider, private readonly log: vscode.LogOutputChannel) {
        this.registration = this.register();
    }

    private sourceFirst(): boolean {
        return vscode.workspace.getConfiguration('sourceHover').get<boolean>('showSourceFirst', true);
    }

    private register(): vscode.Disposable {
        this.lastRegistered = Date.now();
        return vscode.languages.registerHoverProvider(SELECTOR, this.provider);
    }

    // 이전 등록을 해제하고 새로 등록한다. 등록은 항상 하나만 유지된다.
    private reregister(reason: string): void {
        if (this.disposed) {
            return;
        }
        this.registration.dispose();
        this.registration = this.register();
        this.reregistrations += 1;
        this.log.trace(`hover provider re-registered (${reason})`);
    }

    private markReady(reason: string): void {
        this.serverReady = true;
        if (this.polling) {
            clearTimeout(this.polling);
            this.polling = undefined;
        }
        this.reregister(reason);
    }

    // 시작 직후: 언어 서버(Pylance)는 초기화가 끝나면 Hover·의미 강조·기호 제공자를 한꺼번에 등록한다.
    // 열린 Python 문서에 의미 강조 범례나 기호가 생기면 Hover 도 등록된 것이므로, 그 직후 다시 등록해
    // 첫 Hover 부터 원본 소스가 위에 오게 한다. 짧게 확인하고 준비되면 즉시 멈춘다.
    waitForLanguageServer(): void {
        if (!this.sourceFirst()) {
            return;
        }
        let attempts = 0;
        const check = async () => {
            this.polling = undefined;
            if (this.disposed || this.serverReady || attempts++ >= READY_POLL_LIMIT) {
                return;
            }
            const doc = vscode.workspace.textDocuments.find(isSupported);
            if (doc && await languageServerResponds(doc.uri)) {
                if (!this.disposed && !this.serverReady) {
                    this.markReady('language server ready');
                }
                return;
            }
            if (!this.disposed && !this.serverReady) {
                this.polling = setTimeout(check, READY_POLL_MS);
            }
        };
        this.polling = setTimeout(check, 0);
    }

    // Hover 가 정의를 찾은 뒤 호출된다. 처음이면 서버 준비로 보고 다시 등록한다.
    // 이후에는 언어 서버가 재시작되어 Hover 를 다시 등록했을 수 있으므로, 마지막 등록 후 일정 시간이 지났으면
    // 현재 Hover 가 끝난 뒤 한 번 다시 등록한다 (다음 Hover 부터 적용).
    onDefinitionFound(): void {
        if (!this.sourceFirst() || this.refreshScheduled) {
            return;
        }
        if (this.serverReady && Date.now() - this.lastRegistered < REFRESH_INTERVAL_MS) {
            return;
        }
        this.refreshScheduled = true;
        setTimeout(() => {
            this.refreshScheduled = false;
            if (this.serverReady) {
                this.reregister('refresh');
            } else {
                this.markReady('first definition');
            }
        }, 0);
    }

    dispose(): void {
        this.disposed = true;
        if (this.polling) {
            clearTimeout(this.polling);
        }
        this.registration.dispose();
    }
}
