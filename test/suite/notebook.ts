// Jupyter Notebook 지원 검증. 격리된 VS Code 창 안에서 실행되며, 셀을 실행하거나 커널을 시작하지 않는다.
// Hover 내용은 공개 명령 vscode.executeHoverProvider(모든 제공자 결과)로, 화면·복사는 테스트 전용 디버그 포트로 확인한다.

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { extractPythonFunction, previewRange } from '../../src/pythonExtractor';
import { SourceHoverProvider } from '../../src/sourceHoverProvider';
import { HOVER_STATE, HoverState, SELECT_SOURCE, SELECT_SUMMARY, Workbench } from './cdp';
import { writeNotebook } from './notebookFixture';

const ROOT = path.resolve(__dirname, '../../..');
const RESULTS = path.join(ROOT, 'test-results', 'notebook');
const WORKSPACE = process.env.SOURCE_HOVER_NOTEBOOK_WORKSPACE!;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;
const log = vscode.window.createOutputChannel('Source Hover Notebook Test', { log: true });

const checks: { name: string, pass: boolean, detail?: unknown }[] = [];
function check(name: string, pass: boolean, detail?: unknown): void {
    checks.push({ name, pass, detail });
    log.info(`${pass ? 'PASS' : 'FAIL'} ${name}`);
}

function capture(name: string): void {
    const file = path.join(RESULTS, `${name}.png`);
    const script = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public struct RECT { public int L, T, R, B; } }
"@
[W]::SetProcessDPIAware() | Out-Null
$h = (Get-Process -Id ${process.ppid}).MainWindowHandle
$r = New-Object W+RECT; [W]::GetWindowRect($h, [ref]$r) | Out-Null
$bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$dc = $g.GetHdc(); [W]::PrintWindow($h, $dc, 2) | Out-Null; $g.ReleaseHdc($dc)
$bmp.Save('${file.replace(/\\/g, '/')}')`;
    try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 20000 });
    } catch (error) {
        log.error(`capture failed: ${error}`);
    }
}

function pos(doc: vscode.TextDocument, needle: string, nth = 0, offset = 1): vscode.Position {
    const text = doc.getText();
    let at = -1;
    for (let i = 0; i <= nth; i++) {
        at = text.indexOf(needle, at + 1);
    }
    if (at < 0) {
        throw new Error(`없음: ${needle}`);
    }
    return doc.positionAt(at + offset);
}

const textOf = (hover: vscode.Hover) => hover.contents.map(c => typeof c === 'string' ? c : c.value).join('\n');
const isPylance = (hover: vscode.Hover) => /^`{3,}python\s*\n\((function|method|variable|constant|class|module|parameter)\)/m.test(textOf(hover))
    || /<!--moduleHash:/.test(textOf(hover));
const isSource = (hover: vscode.Hover) => !isPylance(hover) && (/^`{3,}python$/m.test(textOf(hover)) || /<pre><code>/.test(textOf(hover)));

async function hoverKinds(doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, position) ?? [];
    return { source: hovers.filter(isSource).length, pylance: hovers.filter(isPylance).length, total: hovers.length, ms: ms(started),
        sourceText: hovers.filter(isSource).map(textOf).join('\n') };
}

// 셀 문서에서 함수 추출기가 잘라낸 원본 / 미리보기 범위 원본
function expectedFunction(lines: string[], name: string): string {
    const defLine = lines.findIndex(l => new RegExp(`^\\s*def\\s+${name}\\b`).test(l));
    const found = extractPythonFunction(lines, defLine)!;
    return lines.slice(found.startLine, found.endLine + 1).join('\n');
}
function expectedPreview(lines: string[], name: string): string {
    const line = lines.findIndex(l => new RegExp(`^(class\\s+)?${name}\\b`).test(l));
    const range = previewRange(lines, line);
    return lines.slice(range.startLine, range.endLine + 1).join('\n');
}
const linesOf = (doc: vscode.TextDocument) => doc.getText().split(/\r?\n/);

function pythonParses(file: string): true | string {
    try {
        execFileSync('py', ['-3', '-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', file], { stdio: 'pipe' });
        return true;
    } catch (error: any) {
        return String(error.stderr ?? error).trim().split('\n').slice(-1)[0];
    }
}

// 노트북의 index 번째 셀 편집기에 커서를 두고 Hover 를 연다.
async function showCellHover(wb: Workbench, nb: vscode.NotebookDocument, index: number, position: vscode.Position): Promise<HoverState> {
    await vscode.window.showNotebookDocument(nb, { selections: [new vscode.NotebookRange(index, index + 1)], preserveFocus: false });
    await vscode.commands.executeCommand('notebook.cell.edit');
    await sleep(300);
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.toString() !== nb.cellAt(index).document.uri.toString()) {
        throw new Error(`셀 ${index} 편집기가 활성화되지 않음: ${editor?.document.uri}`);
    }
    editor.selection = new vscode.Selection(position, position);
    await sleep(200);
    await vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
    await sleep(200);
    await vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' });
    for (let i = 0; i < 40; i++) {
        await sleep(150);
        const state = await wb.evaluate<HoverState>(HOVER_STATE);
        if (state.visible && state.rows.length > 0) {
            await sleep(800);
            return wb.evaluate<HoverState>(HOVER_STATE);
        }
    }
    return wb.evaluate<HoverState>(HOVER_STATE);
}

const ACTIVE = `(() => { let e = document.activeElement, p = []; while (e && p.length < 6) { p.push(e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ').slice(0, 3).join('.') : '')); e = e.parentElement; } return p.join(' < '); })()`;

// 사용자처럼 원본 블록 위를 가상 마우스로 끌어 선택한다 (첫 글자 앞 → 마지막 글자 뒤).
const BLOCK_RECT = (summary: boolean) => `(() => {
    const widget = [...document.querySelectorAll('.monaco-hover')].filter(h => h.getBoundingClientRect().width > 0)[0];
    const kinds = ['(function)', '(method)', '(variable)', '(constant)', '(class)', '(module)'];
    const blocks = [...widget.querySelectorAll('.hover-contents')].filter(e => e.querySelector('pre, .monaco-tokenized-source') && !kinds.some(k => e.innerText.trim().startsWith(k)));
    const chosen = ${summary ? 'blocks[0]' : 'blocks.reduce((a, b) => b.innerText.length > a.innerText.length ? b : a)'};
    const target = chosen.querySelector('pre, .monaco-tokenized-source') ?? chosen;
    const r = target.getBoundingClientRect();
    return { x1: r.left + 1, y1: r.top + 3, x2: r.right - 2, y2: r.bottom - 3 };
})()`;

async function copyCompare(wb: Workbench, expected: string, pasteName: string, summary = false) {
    const selected = await wb.evaluate<{ selected: string, element: string, blocks: number }>(summary ? SELECT_SUMMARY : SELECT_SOURCE);
    const focus = await wb.evaluate<string>(ACTIVE);
    await vscode.env.clipboard.writeText('');
    await wb.pressCopy();
    await sleep(300);
    let clipboard = (await vscode.env.clipboard.readText()).replace(/\r\n/g, '\n');
    let method = 'programmatic selection + Ctrl+C';
    let mouse: unknown;
    const ctrlC = JSON.stringify(clipboard.slice(0, 30));
    let ctrlInsert: string | undefined;
    if (clipboard !== expected) {
        // 같은 선택에서 Ctrl+Insert (Windows 의 또 다른 복사 키)
        await wb.evaluate(summary ? SELECT_SUMMARY : SELECT_SOURCE);
        await vscode.env.clipboard.writeText('');
        const key = { modifiers: 2, key: 'Insert', code: 'Insert', windowsVirtualKeyCode: 45, nativeVirtualKeyCode: 45 };
        await wb.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, commands: ['copy'] });
        await wb.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
        await sleep(300);
        clipboard = (await vscode.env.clipboard.readText()).replace(/\r\n/g, '\n');
        ctrlInsert = JSON.stringify(clipboard.slice(0, 30));
        method = 'programmatic selection + Ctrl+Insert';
    }
    if (clipboard !== expected) {
        // 노트북에서는 Ctrl+C 가 셀 복사로 갈 수 있다. 실제 사용자처럼 마우스로 끌어 선택한 뒤 다시 확인한다.
        const r = await wb.evaluate<{ x1: number, y1: number, x2: number, y2: number }>(BLOCK_RECT(summary));
        await wb.drag({ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 }, async () => undefined);
        await sleep(200);
        const afterDrag = await wb.evaluate<string>('window.getSelection().toString()');
        const focusAfterDrag = await wb.evaluate<string>(ACTIVE);
        await vscode.env.clipboard.writeText('');
        await wb.pressCopy();
        await sleep(300);
        clipboard = (await vscode.env.clipboard.readText()).replace(/\r\n/g, '\n');
        method = 'mouse drag + Ctrl+C';
        mouse = { selectionIdentical: afterDrag === expected, selectionHead: JSON.stringify(afterDrag.slice(0, 30)), focusAfterDrag };
    }
    const pasted = path.join(WORKSPACE, 'pasted', `${pasteName}.py`);
    fs.mkdirSync(path.dirname(pasted), { recursive: true });
    fs.writeFileSync(pasted, '');
    const pasteDoc = await vscode.workspace.openTextDocument(pasted);
    await vscode.window.showTextDocument(pasteDoc, { preview: false });
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await sleep(300);
    await pasteDoc.save();
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const pastedText = fs.readFileSync(pasted, 'utf8').replace(/\r\n/g, '\n');
    return { method, ctrlC, ctrlInsert, focus, mouse, element: selected.element, blocks: selected.blocks, selectionIdentical: selected.selected === expected,
        clipboardIdentical: clipboard === expected, pastedIdentical: pastedText === expected, parses: pythonParses(pasted),
        clipboardHead: JSON.stringify(clipboard.slice(0, 40)), hasKorean: /[가-힣]/.test(pastedText) };
}

export async function run(): Promise<void> {
    fs.rmSync(RESULTS, { recursive: true, force: true });
    fs.mkdirSync(RESULTS, { recursive: true });
    const results: Record<string, unknown> = { vscode: vscode.version,
        pylance: vscode.extensions.getExtension('ms-python.vscode-pylance')?.packageJSON.version,
        jupyter: vscode.extensions.getExtension('ms-toolsai.jupyter')?.packageJSON.version };
    const settings = vscode.workspace.getConfiguration('sourceHover');
    const wb = await Workbench.connect(Number(process.env.SOURCE_HOVER_CDP_PORT));
    const userClipboard = await vscode.env.clipboard.readText();
    const own = new SourceHoverProvider(log);
    const cache = (own as unknown as { fileCache: Map<string, unknown> }).fileCache;
    try {
        // ---------- 0. 노트북만 열었을 때 활성화 ----------
        const file = writeNotebook(WORKSPACE);
        let nb = await vscode.workspace.openNotebookDocument(vscode.Uri.file(file));
        await vscode.window.showNotebookDocument(nb);
        const self = vscode.extensions.getExtension('bjhm-labs.source-hover')!;
        let activatedMs = -1;
        const t0 = performance.now();
        for (let i = 0; i < 100; i++) {
            if (self.isActive) {
                activatedMs = ms(t0);
                break;
            }
            await sleep(100);
        }
        results.activation = { activatedMs, onlyNotebookOpen: vscode.workspace.textDocuments.every(d => d.uri.scheme !== 'file' || d.languageId !== 'python') };
        check('extension activates when only a notebook is open', activatedMs >= 0, results.activation);

        let [c0, c1, c2, c3, c4, c5] = nb.getCells().map(c => c.document);
        const waitReady = async (doc: vscode.TextDocument, at: vscode.Position) => {
            const started = performance.now();
            for (let i = 0; i < 240; i++) {
                const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', doc.uri, at);
                if (defs && defs.length > 0) {
                    return ms(started);
                }
                await sleep(250);
            }
            return -1;
        };
        results.pylanceReadyMs = await waitReady(c2, pos(c2, 'bm25_rank("other'));
        // 첫 정의 발견 후 시그니처 필터 설치·재등록이 끝나도록 한 번 조회하고 잠시 기다린다.
        await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        await sleep(2500);

        // ---------- 1. 원본 표시 ----------
        const bm25 = expectedFunction(linesOf(c0), 'bm25_rank');
        const score = expectedFunction(linesOf(c2), 'score');
        const helperLines = fs.readFileSync(path.join(WORKSPACE, 'helper_mod.py'), 'utf8').split(/\r?\n/);
        const cases: { name: string, doc: vscode.TextDocument, at: vscode.Position, expect: string, summary?: string }[] = [
            { name: 'same-cell function', doc: c0, at: pos(c0, 'bm25_rank("same'), expect: bm25 },
            { name: 'other-cell function', doc: c2, at: pos(c2, 'bm25_rank("other'), expect: bm25 },
            { name: 'function from a later cell', doc: c4, at: pos(c4, 'bm25_rank'), expect: bm25 },
            { name: 'class (same cell)', doc: c2, at: pos(c2, 'Ranker()'), expect: expectedPreview(linesOf(c2), 'Ranker') },
            { name: 'class (other cell)', doc: c4, at: pos(c4, 'Ranker()'), expect: expectedPreview(linesOf(c2), 'Ranker') },
            { name: 'method (same cell)', doc: c2, at: pos(c2, 'score("x")'), expect: score },
            { name: 'method (other cell)', doc: c4, at: pos(c4, 'score("y")'), expect: score },
            { name: 'constant (other cell) with summary', doc: c2, at: pos(c2, 'TOP_K,'), expect: expectedPreview(linesOf(c0), 'TOP_K'), summary: 'TOP_K = 5\n# 검색 결과 개수' },
            { name: 'variable (other cell)', doc: c2, at: pos(c2, 'corpus)'), expect: expectedPreview(linesOf(c0), 'corpus') },
            { name: 'imported .py function', doc: c2, at: pos(c2, 'helper_func(1)'), expect: expectedFunction(helperLines, 'helper_func') },
            { name: 'imported .py constant with summary', doc: c2, at: pos(c2, 'HELPER_LIMIT)'), expect: expectedPreview(helperLines, 'HELPER_LIMIT'), summary: 'HELPER_LIMIT = 10\n# 외부 상수 주석' },
        ];
        const shown: Record<string, unknown> = {};
        for (const c of cases) {
            const kinds = await hoverKinds(c.doc, c.at);
            const fence = /^(`{3,})python\n([\s\S]*?)\n\1$/gm;
            const blocks = [...kinds.sourceText.matchAll(fence)].map(m => m[2]);
            const pass = kinds.source === 1 && kinds.pylance === 0 && blocks.includes(c.expect) && (!c.summary || blocks[0] === c.summary);
            shown[c.name] = { ...kinds, sourceText: undefined, blocks: blocks.length, containsExpected: blocks.includes(c.expect), summary: c.summary ? blocks[0] : undefined };
            check(`shows original source, signature hidden: ${c.name}`, pass, shown[c.name]);
        }
        results.shown = shown;
        check('Korean comments preserved in the hover', (await hoverKinds(c2, pos(c2, 'bm25_rank("other'))).sourceText.includes('# BM25 점수로 문서를 정렬한다 (한글 주석)'));

        // ---------- 2. 폴백 ----------
        const fallbackCases: { name: string, doc: vscode.TextDocument, at: vscode.Position, wantPylance: boolean }[] = [
            { name: 'redefined twice in one cell (same cell call)', doc: c3, at: pos(c3, 'redefined()', 2), wantPylance: true },
            { name: 'redefined twice (call from another cell)', doc: c4, at: pos(c4, 'redefined()'), wantPylance: true },
            { name: 'module (stub)', doc: c2, at: pos(c2, 'math.sqrt'), wantPylance: true },
            { name: 'definition name itself', doc: c0, at: pos(c0, 'def bm25_rank', 0, 5), wantPylance: true },
            { name: 'unresolved name (definition lookup fails)', doc: c4, at: pos(c4, 'not_defined_anywhere'), wantPylance: false },
            { name: 'markdown cell', doc: c1, at: pos(c1, 'bm25_rank'), wantPylance: false },
            { name: 'javascript cell', doc: c5, at: pos(c5, 'bm25_rank();'), wantPylance: false },
        ];
        const fallback: Record<string, unknown> = {};
        for (const c of fallbackCases) {
            const kinds = await hoverKinds(c.doc, c.at);
            fallback[c.name] = { ...kinds, sourceText: undefined };
            check(`no source, ${c.wantPylance ? 'Pylance hover kept' : 'nothing added'}: ${c.name}`,
                kinds.source === 0 && (!c.wantPylance || kinds.pylance >= 1), fallback[c.name]);
        }
        results.fallback = fallback;

        // ---------- 3. 설정 ----------
        const at = pos(c2, 'bm25_rank("other');
        await settings.update('showSignature', true, vscode.ConfigurationTarget.Global);
        const both = await hoverKinds(c2, at);
        await settings.update('showSignature', undefined, vscode.ConfigurationTarget.Global);
        check('showSignature=true shows source and Pylance signature', both.source === 1 && both.pylance === 1, { ...both, sourceText: undefined });
        await settings.update('wrapLongLines', false, vscode.ConfigurationTarget.Global);
        const nowrap = await hoverKinds(c2, at);
        await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        check('wrapLongLines=false uses <pre> block, signature hidden', nowrap.source === 1 && nowrap.pylance === 0 && nowrap.sourceText.includes('<pre><code>'), { ...nowrap, sourceText: undefined });
        await settings.update('showFilePath', true, vscode.ConfigurationTarget.Global);
        const withPath = await hoverKinds(c2, at);
        await settings.update('showFilePath', undefined, vscode.ConfigurationTarget.Global);
        const label = withPath.sourceText.split('\n')[0].replace(/&nbsp;/g, ' ');   // appendText 는 공백을 &nbsp; 로 넘긴다 (파일 경로와 같음)
        check('showFilePath labels notebook cells as "notebook, cell N:line"', label === 'sample.ipynb, cell 1:9', label);
        await settings.update('enabled', false, vscode.ConfigurationTarget.Global);
        const disabled = await hoverKinds(c2, at);
        await settings.update('enabled', undefined, vscode.ConfigurationTarget.Global);
        check('enabled=false keeps Pylance hover in notebooks', disabled.source === 0 && disabled.pylance === 1, { ...disabled, sourceText: undefined });

        // ---------- 4. 화면·복사 (Dark/Light, 줄바꿈/가로 스크롤) ----------
        const copy: Record<string, unknown> = {};
        for (const theme of ['Default Dark Modern', 'Default Light Modern']) {
            await vscode.workspace.getConfiguration('workbench').update('colorTheme', theme, vscode.ConfigurationTarget.Global);
            await sleep(1000);
            const tag = theme.includes('Dark') ? 'dark' : 'light';
            for (const wrap of [true, false]) {
                await settings.update('wrapLongLines', wrap, vscode.ConfigurationTarget.Global);
                const mode = wrap ? 'wrap' : 'nowrap';
                const state = await showCellHover(wb, nb, 2, pos(c2, 'bm25_rank("other'));
                capture(`${tag}-${mode}-other-cell-function`);
                if (tag === 'dark' && wrap) {
                    // VS Code 가 Hover 영역에 붙이는 복사 버튼이 있는지, 누르면 무엇이 복사되는지 기록한다.
                    results.copyButton = await wb.evaluate(`(() => {
                        const widget = [...document.querySelectorAll('.monaco-hover')].filter(h => h.getBoundingClientRect().width > 0)[0];
                        return [...widget.querySelectorAll('.hover-row-with-copy')].map(r => ({ text: r.innerText.slice(0, 30),
                            buttons: [...r.querySelectorAll('[role=button], .action-label, .codicon, a')].map(b => (b.getAttribute('aria-label') || b.className).slice(0, 60)) }));
                    })()`);
                    await vscode.env.clipboard.writeText('');
                    const clicked = await wb.evaluate<string>(`(() => {
                        const widget = [...document.querySelectorAll('.monaco-hover')].filter(h => h.getBoundingClientRect().width > 0)[0];
                        const rows = [...widget.querySelectorAll('.hover-row-with-copy')];
                        const b = rows[0] && [...rows[0].querySelectorAll('[role=button], .action-label, a')].find(e => /copy/i.test((e.getAttribute('aria-label') || '') + e.className));
                        if (!b) return 'no copy button';
                        b.click();
                        return 'clicked ' + (b.getAttribute('aria-label') || b.className);
                    })()`);
                    await sleep(400);
                    const viaButton = (await vscode.env.clipboard.readText()).replace(/\r\n/g, '\n');
                    results.copyButtonResult = { clicked, identical: viaButton === bm25, head: JSON.stringify(viaButton.slice(0, 80)), length: viaButton.length, expectedLength: bm25.length };
                    await showCellHover(wb, nb, 2, pos(c2, 'bm25_rank("other'));
                }
                const fn = await copyCompare(wb, bm25, `${tag}-${mode}-bm25_rank`);
                copy[`${tag}:${mode}:bm25_rank`] = { rows: state.rows, ...fn };
                check(`${tag}/${mode}: hover visible with source first`, state.visible && !state.rows[0]?.startsWith('(function)'), state.rows);
                // Source Hover 가 책임지는 부분: Hover 안에서 선택되는 글자가 원본과 같은지.
                check(`${tag}/${mode}: selecting the hover source yields exactly the original (Korean kept)`, fn.selectionIdentical, fn);
                // VS Code 노트북의 Ctrl+C 처리(셀 복사)에 달린 부분: 실패해도 별도로 기록한다.
                const limits = (results.clipboardInNotebook ?? {}) as Record<string, unknown>;
                limits[`${tag}:${mode}:bm25_rank`] = { clipboardIdentical: fn.clipboardIdentical, pastedIdentical: fn.pastedIdentical, method: fn.method, ctrlC: fn.ctrlC, ctrlInsert: fn.ctrlInsert };
                results.clipboardInNotebook = limits;
                if (tag === 'dark') {
                    await showCellHover(wb, nb, 2, pos(c2, 'TOP_K,'));
                    capture(`${tag}-${mode}-constant-summary`);
                    const src = await copyCompare(wb, expectedPreview(linesOf(c0), 'TOP_K'), `${tag}-${mode}-TOP_K`);
                    await showCellHover(wb, nb, 2, pos(c2, 'TOP_K,'));
                    const sum = await copyCompare(wb, 'TOP_K = 5\n# 검색 결과 개수', `${tag}-${mode}-TOP_K-summary`, true);
                    copy[`${tag}:${mode}:TOP_K`] = { src, sum };
                    check(`${tag}/${mode}: constant preview and summary are separate blocks, each selecting the exact original`,
                        src.selectionIdentical && sum.blocks === 2 && sum.selectionIdentical, { src, sum });
                    limits[`${tag}:${mode}:TOP_K`] = { src: src.clipboardIdentical, summary: sum.clipboardIdentical };
                }
            }
            await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        }
        await vscode.workspace.getConfiguration('workbench').update('colorTheme', undefined, vscode.ConfigurationTarget.Global);
        results.copy = copy;

        // Ctrl+C 키 바인딩이 Hover 밖의 노트북 복사를 바꾸지 않는지: 셀 편집기 안 글자 선택 복사, 셀(명령 모드) 복사
        await vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
        await vscode.window.showNotebookDocument(nb, { selections: [new vscode.NotebookRange(2, 3)] });
        await vscode.commands.executeCommand('notebook.cell.edit');
        await sleep(300);
        const cellEditor = vscode.window.activeTextEditor!;
        const lineRange = c2.lineAt(pos(c2, 'r = Ranker()').line).range;
        cellEditor.selection = new vscode.Selection(lineRange.start, lineRange.end);
        await sleep(200);
        const focusInCell = await wb.evaluate<string>(ACTIVE);
        await vscode.env.clipboard.writeText('');
        await wb.pressCopy();
        await sleep(300);
        const textCopy = await vscode.env.clipboard.readText();
        await vscode.commands.executeCommand('notebook.cell.quitEdit');
        await sleep(300);
        await vscode.env.clipboard.writeText('');
        await wb.pressCopy();
        await sleep(300);
        const cellCopyClipboard = await vscode.env.clipboard.readText();
        // 진단용 기록: 테스트 창의 키 입력이 셀 편집기 안 선택 복사에서 어떻게 처리되는지 (Source Hover 와 무관)
        results.otherCopy = { focusInCell, textCopy: textCopy.slice(0, 40), cellCopyClipboard: cellCopyClipboard.slice(0, 40), focusAfterQuit: await wb.evaluate<string>(ACTIVE) };

        // ---------- 5. 저장하지 않은 셀 수정 ----------
        const edit = new vscode.WorkspaceEdit();
        edit.insert(c0.uri, pos(c0, '    return sorted', 0, 0), '    # 저장 안 한 새 주석\n');
        await vscode.workspace.applyEdit(edit);
        await sleep(1200);
        const afterEdit = await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        check('unsaved cell edit is reflected immediately', nb.isDirty && afterEdit.source === 1 && afterEdit.sourceText.includes('# 저장 안 한 새 주석')
            && afterEdit.sourceText.includes(expectedFunction(linesOf(c0), 'bm25_rank')), { dirty: nb.isDirty, ...afterEdit, sourceText: undefined });

        // ---------- 6. 셀 추가·이동·삭제 ----------
        const add = new vscode.WorkspaceEdit();
        add.set(nb.uri, [vscode.NotebookEdit.insertCells(nb.cellCount, [
            new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'def added_fn():\n    # 새 셀 함수 주석\n    return 1\n', 'python'),
            new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'added_fn()\nbm25_rank("added")', 'python'),
        ])]);
        await vscode.workspace.applyEdit(add);
        const addedDef = nb.cellAt(nb.cellCount - 2).document;
        const addedCall = nb.cellAt(nb.cellCount - 1).document;
        await waitReady(addedCall, pos(addedCall, 'added_fn'));
        const added = await hoverKinds(addedCall, pos(addedCall, 'added_fn'));
        check('newly added cell: function source shown', added.source === 1 && added.sourceText.includes('# 새 셀 함수 주석'), { ...added, sourceText: undefined });
        await own.provideHover(addedCall, pos(addedCall, 'added_fn'), new vscode.CancellationTokenSource().token);
        const cachedBeforeDelete = cache.has(addedDef.uri.toString());

        // 이동: 정의 셀(0번)을 아래로 옮긴 뒤에도 같은 셀 문서를 가리키는지
        await vscode.window.showNotebookDocument(nb, { selections: [new vscode.NotebookRange(0, 1)] });
        const c0uri = c0.uri.toString();
        await vscode.commands.executeCommand('notebook.cell.moveDown');
        await vscode.commands.executeCommand('notebook.cell.moveDown');
        await sleep(1500);
        const movedIndex = nb.getCells().findIndex(c => c.document.uri.toString() === c0uri);
        const afterMove = await hoverKinds(addedCall, pos(addedCall, 'bm25_rank'));
        check('moved cell: definition still found and shown', movedIndex === 2 && afterMove.source === 1 && afterMove.sourceText.includes('def bm25_rank'), { movedIndex, ...afterMove, sourceText: undefined });
        await vscode.window.showNotebookDocument(nb, { selections: [new vscode.NotebookRange(2, 3)] });
        await vscode.commands.executeCommand('notebook.cell.moveUp');
        await vscode.commands.executeCommand('notebook.cell.moveUp');
        await sleep(1000);
        results.movedBack = nb.getCells().findIndex(c => c.document.uri.toString() === c0uri);

        // 삭제: 정의 셀을 지우면 원본이 사라지고 캐시도 비워진다
        const del = new vscode.WorkspaceEdit();
        del.set(nb.uri, [vscode.NotebookEdit.deleteCells(new vscode.NotebookRange(nb.cellCount - 2, nb.cellCount - 1))]);
        await vscode.workspace.applyEdit(del);
        await sleep(1500);
        const afterDelete = await hoverKinds(addedCall, pos(addedCall, 'added_fn'));
        await sleep(300);
        results.cells = { added: { ...added, sourceText: undefined }, cachedBeforeDelete, cachedAfterDelete: cache.has(addedDef.uri.toString()), afterDelete: { ...afterDelete, sourceText: undefined } };
        check('deleted cell: no source shown and cache entry removed', afterDelete.source === 0 && cachedBeforeDelete && !cache.has(addedDef.uri.toString()), results.cells);

        // ---------- 7. 노트북 종료(저장 안 함) 및 다시 열기 ----------
        const ownBeforeClose = await own.provideHover(c2, pos(c2, 'bm25_rank("other'), new vscode.CancellationTokenSource().token);
        const cellEntriesBeforeClose = [...cache.keys()].filter(k => k.startsWith('vscode-notebook-cell:')).length;
        await vscode.window.showNotebookDocument(nb);
        results.activeBeforeClose = vscode.window.activeNotebookEditor?.notebook.uri.toString() === nb.uri.toString();
        await vscode.commands.executeCommand('workbench.action.files.revert');
        await sleep(500);
        results.dirtyAfterRevert = nb.isDirty;
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        for (let i = 0; i < 40 && vscode.workspace.notebookDocuments.some(n => n.uri.toString() === nb.uri.toString()); i++) {
            await sleep(250);
        }
        await sleep(1000);
        const cellEntriesAfterClose = [...cache.keys()].filter(k => k.startsWith('vscode-notebook-cell:')).length;
        const notebookStillOpen = vscode.workspace.notebookDocuments.some(n => n.uri.toString() === nb.uri.toString());
        results.afterCloseState = { dirtyAfterRevert: results.dirtyAfterRevert, activeBeforeClose: results.activeBeforeClose,
            tabs: vscode.window.tabGroups.all.flatMap(g => g.tabs.map(t => t.label)), visibleNotebookEditors: vscode.window.visibleNotebookEditors.length,
            notebookClosed: nb.isClosed, cellDocsStillInTextDocuments: vscode.workspace.textDocuments.filter(d => d.uri.scheme === 'vscode-notebook-cell').length };
        results.close = { ownBeforeClose: !!ownBeforeClose, cellEntriesBeforeClose, cellEntriesAfterClose, notebookStillOpen, fileUnchanged: !fs.readFileSync(file, 'utf8').includes('저장 안 한') };
        // 탭을 닫아도 VS Code 가 노트북 문서를 바로 해제하지 않을 수 있다. 캐시에 남는 셀은 아직 열려 있는 셀 문서뿐이어야 한다.
        const liveCells = new Set(vscode.workspace.textDocuments.map(d => d.uri.toString()));
        const staleEntries = [...cache.keys()].filter(k => k.startsWith('vscode-notebook-cell:') && !liveCells.has(k)).length;
        (results.close as Record<string, unknown>).staleEntries = staleEntries;
        check('after closing the notebook: no cache entries for closed cell documents; file not saved/changed', cellEntriesBeforeClose > 0 && staleEntries === 0
            && (notebookStillOpen || cellEntriesAfterClose === 0) && (results.close as { fileUnchanged: boolean }).fileUnchanged, results.close);

        nb = await vscode.workspace.openNotebookDocument(vscode.Uri.file(file));
        await vscode.window.showNotebookDocument(nb);
        [c0, c1, c2, c3, c4, c5] = nb.getCells().map(c => c.document);
        await waitReady(c2, pos(c2, 'bm25_rank("other'));
        const reopened = await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        check('reopened notebook shows source again', reopened.source === 1 && reopened.pylance === 0 && reopened.sourceText.includes(expectedFunction(linesOf(c0), 'bm25_rank')),
            { ...reopened, sourceText: undefined });

        // ---------- 8. 응답 시간 ----------
        const timing = async (doc: vscode.TextDocument, p: vscode.Position) => {
            const times: number[] = [];
            for (let i = 0; i < 15; i++) {
                times.push((await hoverKinds(doc, p)).ms);
            }
            times.sort((a, b) => a - b);
            return { medianMs: times[7], maxMs: times[14] };
        };
        const ownTiming: number[] = [];
        for (let i = 0; i < 15; i++) {
            const s = performance.now();
            await own.provideHover(c2, pos(c2, 'bm25_rank("other'), new vscode.CancellationTokenSource().token);
            ownTiming.push(ms(s));
        }
        ownTiming.sort((a, b) => a - b);
        results.timing = {
            allProvidersOtherCellFunction: await timing(c2, pos(c2, 'bm25_rank("other')),
            allProvidersConstant: await timing(c2, pos(c2, 'TOP_K,')),
            allProvidersFallbackModule: await timing(c2, pos(c2, 'math.sqrt')),
            ownProviderOtherCell: { medianMs: ownTiming[7], maxMs: ownTiming[14] },
        };

        // ---------- 9. Pylance 재시작 ----------
        await vscode.commands.executeCommand('python.analysis.restartLanguageServer');
        await sleep(1000);
        const restartReadyMs = await waitReady(c2, pos(c2, 'bm25_rank("other'));
        const r1 = await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        await sleep(2500);
        await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        const r3 = await hoverKinds(c2, pos(c2, 'bm25_rank("other'));
        results.restart = { restartReadyMs, r1: { ...r1, sourceText: undefined }, r3: { ...r3, sourceText: undefined } };
        check('after Pylance restart: source shown and signature hidden again', r3.source === 1 && r3.pylance === 0, results.restart);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } catch (error) {
        check('notebook test completed without error', false, String(error instanceof Error ? error.stack : error));
    } finally {
        for (const key of ['showSignature', 'enabled', 'wrapLongLines', 'showFilePath']) {
            await settings.update(key, undefined, vscode.ConfigurationTarget.Global);
        }
        await vscode.workspace.getConfiguration('workbench').update('colorTheme', undefined, vscode.ConfigurationTarget.Global);
        await vscode.env.clipboard.writeText(userClipboard);
        own.dispose();
        wb.close();
        results.checks = checks.map(c => ({ name: c.name, pass: c.pass }));
        results.failed = checks.filter(c => !c.pass);
        fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
    }
    if (checks.some(c => !c.pass)) {
        throw new Error(`notebook checks failed: ${checks.filter(c => !c.pass).map(c => c.name).join(', ')}`);
    }
}
