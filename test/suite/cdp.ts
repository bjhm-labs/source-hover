// 테스트 전용: 격리된 테스트 창(--remote-debugging-port)의 화면 DOM 을 읽고 가상 마우스 입력을 보낸다.
// 실제 마우스 커서와 사용자 입력 포커스는 건드리지 않는다. 확장 프로그램 본체는 이 코드를 쓰지 않는다.

export class Workbench {
    private nextId = 1;
    private readonly pending = new Map<number, (value: any) => void>();

    private constructor(private readonly socket: WebSocket) {
        socket.addEventListener('message', event => {
            const message = JSON.parse(String(event.data));
            const resolve = this.pending.get(message.id);
            if (resolve) {
                this.pending.delete(message.id);
                resolve(message.error ? Promise.reject(new Error(message.error.message)) : message.result);
            }
        });
    }

    static async connect(port: number): Promise<Workbench> {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string, url: string, webSocketDebuggerUrl: string }[];
        const page = targets.find(t => t.type === 'page' && /workbench\.html/.test(t.url));
        if (!page) {
            throw new Error('workbench page not found');
        }
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            socket.addEventListener('open', resolve, { once: true });
            socket.addEventListener('error', reject, { once: true });
        });
        return new Workbench(socket);
    }

    send(method: string, params: Record<string, unknown> = {}): Promise<any> {
        const id = this.nextId++;
        return new Promise(resolve => {
            this.pending.set(id, resolve);
            this.socket.send(JSON.stringify({ id, method, params }));
        });
    }

    async evaluate<T>(expression: string): Promise<T> {
        const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) {
            throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
        }
        return result.result.value as T;
    }

    // 가상 마우스로 끌어 놓는다. 놓기 직전 상태를 beforeRelease 로 측정할 수 있다.
    async drag<T>(from: { x: number, y: number }, to: { x: number, y: number }, beforeRelease: () => Promise<T>): Promise<T> {
        const mouse = (type: string, x: number, y: number, buttons: number) =>
            this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
        await mouse('mouseMoved', from.x, from.y, 0);
        await mouse('mousePressed', from.x, from.y, 1);
        const steps = 10;
        for (let i = 1; i <= steps; i++) {
            await mouse('mouseMoved', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps, 1);
        }
        const measured = await beforeRelease();
        await mouse('mouseReleased', to.x, to.y, 0);
        return measured;
    }

    // 사용자가 Ctrl+C 를 누른 것처럼 테스트 창에 복사 키 입력을 보낸다.
    async pressCopy(): Promise<void> {
        const key = { modifiers: 2, key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, nativeVirtualKeyCode: 67 };
        await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, commands: ['copy'] });
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    }

    close(): void {
        this.socket.close();
    }
}

// 화면에 보이는 편집기 Hover 의 상태
export interface HoverState {
    visible: boolean;
    width: number;
    height: number;
    left: number;
    top: number;
    scrollWidth: number;
    clientWidth: number;
    sashes: string[];
    rows: string[];   // Hover 안 각 영역의 첫 글자들 (표시 순서 확인용)
}

// 보이는 편집기 Hover 의 크기 조절 틀(테두리 sash 를 가진 가장 가까운 상위 요소)
const WIDGET = "[...document.querySelectorAll('.monaco-hover')].filter(h => h.getBoundingClientRect().width > 0).map(h => { let e = h; while (e && !e.querySelector('.monaco-sash')) e = e.parentElement; return e; }).find(Boolean)";

export const HOVER_STATE = `(() => {
    const widget = ${WIDGET};
    if (!widget) return { visible: false };
    const contents = widget.querySelector('.monaco-hover-content');
    const r = widget.getBoundingClientRect();
    const sashes = [...widget.querySelectorAll('.monaco-sash:not(.disabled)')].map(s => s.classList.contains('vertical') ? 'vertical' : 'horizontal');
    const rows = [...contents.querySelectorAll('.hover-row .hover-contents')].map(e => e.innerText.trim().slice(0, 40)).filter(Boolean);
    const scrollWidth = [...contents.querySelectorAll('.hover-row')].reduce((a, e) => Math.max(a, e.scrollWidth), 0);
    return { visible: true, width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top),
        scrollWidth, clientWidth: Math.round(contents.clientWidth), sashes, rows };
})()`;

// 활성 sash 의 화면 좌표
export const SASHES = `(() => {
    const widget = ${WIDGET};
    return widget ? [...widget.querySelectorAll('.monaco-sash:not(.disabled)')].map(s => { const r = s.getBoundingClientRect();
        return { kind: s.classList.contains('vertical') ? 'vertical' : 'horizontal', x: r.left + r.width / 2, y: r.top + r.height / 2 }; }) : [];
})()`;

// Hover 안 원본 소스 영역 전체를 사용자가 마우스로 끌어 선택한 것과 같이 선택하고, 선택된 글자를 돌려준다.
// Pylance 시그니처('(function) def ...')는 제외한다.
// source: Source Hover 블록 중 가장 긴 것(원본), summary: 첫 블록(상수 요약이 있으면 요약)
const selectBlock = (which: 'source' | 'summary') => `(() => {
    const widget = ${WIDGET};
    // 코드가 있고 Pylance 형식((function) 등)이 아닌 블록 = Source Hover (원본, 상수 요약)
    const kinds = ['(function)', '(method)', '(variable)', '(constant)', '(class)', '(module)', '(parameter)', '(property)', '(type)'];
    const blocks = [...widget.querySelectorAll('.hover-contents')].filter(e => e.querySelector('pre, .monaco-tokenized-source')
        && !kinds.some(kind => e.innerText.trim().startsWith(kind)));
    const chosen = ${which === 'source' ? 'blocks.reduce((a, b) => b.innerText.length > a.innerText.length ? b : a)' : 'blocks[0]'};
    const target = chosen.querySelector('pre, .monaco-tokenized-source') ?? chosen;
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { selected: selection.toString(), element: target.tagName.toLowerCase() + (target.className ? '.' + target.className : ''), blocks: blocks.length };
})()`;
export const SELECT_SOURCE = selectBlock('source');
export const SELECT_SUMMARY = selectBlock('summary');
