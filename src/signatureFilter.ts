// Pylance 시그니처 숨김 (sourceHover.showSignature = false).
// Pylance 확장이 내보내는 API(exports.client.getClient())로 Pylance 언어 클라이언트를 얻고,
// 그 클라이언트의 Hover 미들웨어를 감싼다. Source Hover 가 원본 소스를 보여줄 위치에서는 Pylance 의 Hover 요청을
// 보내지 않고(undefined), 그 밖의 위치에서는 원래대로 Pylance Hover 를 돌려준다.
// API 나 미들웨어가 없으면 아무것도 하지 않으므로 기존과 같이 시그니처가 함께 표시된다.

import * as vscode from 'vscode';
import { isSupported } from './hoverRegistration';

const PYLANCE = 'ms-python.vscode-pylance';
const WRAPPED = Symbol.for('bjhm-labs.source-hover.signatureFilter');

type ProvideHover = (document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken, next: ProvideHover) => vscode.ProviderResult<vscode.Hover>;
interface HoverMiddleware { provideHover?: ProvideHover; [WRAPPED]?: { original?: ProvideHover, own: boolean } }
interface PylanceApi { client?: { getClient?(): Promise<{ middleware?: HoverMiddleware } | undefined> } }

export type SourceLookup = (document: vscode.TextDocument, position: vscode.Position) => Promise<vscode.Hover | undefined>;

export class SignatureFilter implements vscode.Disposable {
    private middleware: HoverMiddleware | undefined;
    private installing: Promise<void> | undefined;
    // 테스트와 진단용: 마지막 설치 결과
    status: 'not-installed' | 'installed' | 'no-pylance' | 'no-client' | 'no-middleware' = 'not-installed';

    private retry: NodeJS.Timeout | undefined;
    private disposed = false;

    constructor(private readonly lookup: SourceLookup, private readonly log: vscode.LogOutputChannel) {}

    // 시작 직후: Pylance 언어 클라이언트가 만들어질 때까지 0.5초 간격으로 짧게(최대 2분) 시도하고, 감싸면 멈춘다.
    installWhenReady(): void {
        let attempts = 0;
        const attempt = async () => {
            this.retry = undefined;
            await this.ensure();
            if (!this.disposed && this.status !== 'installed' && ++attempts < 240) {
                this.retry = setTimeout(attempt, 500);
            }
        };
        void attempt();
    }

    // 여러 번 불러도 한 번만 감싼다. Pylance 언어 서버가 재시작되어 클라이언트가 바뀌면 새 클라이언트를 감싼다.
    ensure(): Promise<void> {
        this.installing ??= this.install().catch(error => {
            this.log.warn(`signature filter not installed: ${error}`);
        }).finally(() => {
            this.installing = undefined;
        });
        return this.installing;
    }

    private async install(): Promise<void> {
        const pylance = vscode.extensions.getExtension<PylanceApi>(PYLANCE);
        if (!pylance || !pylance.isActive) {
            this.status = 'no-pylance';
            return;
        }
        const client = await pylance.exports?.client?.getClient?.();
        if (!client) {
            this.status = 'no-client';
            return;
        }
        if (this.disposed) {
            return;
        }
        const middleware = client.middleware;
        if (!middleware || typeof middleware !== 'object') {
            this.status = 'no-middleware';
            return;
        }
        if (!middleware[WRAPPED]) {
            const original = middleware.provideHover;
            const lookup = this.lookup;
            middleware[WRAPPED] = { original, own: Object.prototype.hasOwnProperty.call(middleware, 'provideHover') };
            middleware.provideHover = async function (document, position, token, next) {
                const callOriginal = () => original ? original.call(this, document, position, token, next) : next(document, position, token, next);
                if (!hideSignature() || !isSupported(document)) {
                    return callOriginal();
                }
                const source = await lookup(document, position);
                if (source && !token.isCancellationRequested) {
                    return undefined;   // Source Hover 가 원본 소스를 보여주므로 시그니처는 생략
                }
                return callOriginal();
            };
            this.log.trace('Pylance hover middleware wrapped');
        }
        this.middleware = middleware;
        this.status = 'installed';
    }

    // 확장이 꺼지거나 제거되면 Pylance 미들웨어를 원래대로 되돌린다.
    dispose(): void {
        this.disposed = true;
        if (this.retry) {
            clearTimeout(this.retry);
        }
        const middleware = this.middleware;
        const wrapped = middleware?.[WRAPPED];
        if (middleware && wrapped) {
            if (wrapped.own) {
                middleware.provideHover = wrapped.original;
            } else {
                delete middleware.provideHover;   // 클래스 메서드였으면 원래 메서드가 다시 보인다
            }
            delete middleware[WRAPPED];
        }
        this.middleware = undefined;
    }
}

function hideSignature(): boolean {
    const config = vscode.workspace.getConfiguration('sourceHover');
    return config.get<boolean>('enabled', true) && !config.get<boolean>('showSignature', false);
}
