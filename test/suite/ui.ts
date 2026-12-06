// 실제 화면 검증. 격리된 VS Code 창 안에서 실행되고, 화면 DOM 은 테스트 전용 디버그 포트로 읽는다.
// 1) 원본 소스 우선 표시: 시작 직후 첫 Hover, Pylance 언어 서버 재시작 후
// 2) 재등록 관리: 중복 등록 없음, 반복 제한, 해제 후 0, 메모리
// 3) 복사: Hover 에서 선택해 Ctrl+C → Python 파일에 붙여 넣기 → 원본과 글자 단위 비교, 문법 검사
// 4) 줄바꿈(wrapLongLines)과 가로 스크롤, 마우스 크기 조절과 다시 열었을 때 크기
// 5) 응답 시간

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { HoverRegistration } from '../../src/hoverRegistration';
import { extractPythonFunction, previewRange } from '../../src/pythonExtractor';
import { SourceHoverProvider } from '../../src/sourceHoverProvider';
import { HOVER_STATE, HoverState, SASHES, SELECT_SOURCE, SELECT_SUMMARY, Workbench } from './cdp';

const ROOT = path.resolve(__dirname, '../../..');
const EDITION = process.env.SOURCE_HOVER_EDITION ?? 'stable';
const RESULTS = path.join(ROOT, 'test-results', 'ui', EDITION);
const WORKSPACE = path.join(ROOT, 'test-workspace');
const APP = path.join(WORKSPACE, 'fixture/app.py');
const WIDE = path.join(WORKSPACE, 'wide_funcs.py');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const none = new vscode.CancellationTokenSource().token;
const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;
const mb = (n: number) => Math.round(n / 1024 / 1024 * 10) / 10;
const log = vscode.window.createOutputChannel('Source Hover UI Test', { log: true });

const checks: { name: string, pass: boolean, detail?: unknown }[] = [];
function check(name: string, pass: boolean, detail?: unknown): void {
    checks.push({ name, pass, detail });
    log.info(`${pass ? 'PASS' : 'FAIL'} ${name}`);
}

function callPosition(doc: vscode.TextDocument, name: string): vscode.Position {
    for (let line = 0; line < doc.lineCount; line++) {
        const text = doc.lineAt(line).text;
        const match = new RegExp(`\\b${name}\\(`).exec(text);
        if (match && !/^\s*(from|import|def|async def)\b/.test(text)) {
            return new vscode.Position(line, match.index + 1);
        }
    }
    // 상수처럼 호출하지 않는 이름: import 줄이 아닌 첫 사용 위치
    for (let line = 0; line < doc.lineCount; line++) {
        const text = doc.lineAt(line).text;
        const match = new RegExp(`\\b${name}\\b`).exec(text);
        if (match && !/^\s*(from|import)\b/.test(text) && !text.startsWith(`${name} `)) {
            return new vscode.Position(line, match.index + 1);
        }
    }
    throw new Error(`호출 위치 없음: ${name}`);
}

// 테스트 창만 캡처한다. 창을 앞으로 가져오지 않으므로 사용자 입력 포커스를 빼앗지 않는다.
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

async function openAt(file: string, name: string): Promise<vscode.TextDocument> {
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const position = callPosition(doc, name);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    await sleep(400);
    return doc;
}

async function showHover(wb: Workbench): Promise<HoverState> {
    await vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
    await sleep(200);
    await vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' });
    for (let i = 0; i < 40; i++) {
        await sleep(150);
        const state = await wb.evaluate<HoverState>(HOVER_STATE);
        if (state.visible && state.rows.length > 0) {
            await sleep(700);   // 비동기 문법 강조와 다른 제공자 결과까지 기다린다
            return wb.evaluate<HoverState>(HOVER_STATE);
        }
    }
    return wb.evaluate<HoverState>(HOVER_STATE);
}

const isSignature = (row: string) => row.startsWith('(function)') || row.startsWith('(method)');
const orderOf = (state: HoverState) => state.visible ? state.rows.map(row => isSignature(row) ? 'pylance' : 'source') : [];
const sourceOnTop = (state: HoverState) => orderOf(state)[0] === 'source';

// Source Hover 가 보여줘야 하는 원본: 정의 파일에서 함수 추출기가 잘라낸 줄 그대로
function expectedSource(file: string, defName: string): string {
    const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
    const defLine = lines.findIndex(l => new RegExp(`^\\s*(async\\s+)?def\\s+${defName}\\b`).test(l));
    if (defLine < 0) {
        // 상수·변수·클래스 미리보기: 원본 파일의 해당 줄 범위 그대로
        const line = lines.findIndex(l => new RegExp(`^(class\\s+)?${defName}\\b`).test(l));
        const range = previewRange(lines, line);
        return lines.slice(range.startLine, range.endLine + 1).join('\n');
    }
    const found = extractPythonFunction(lines, defLine)!;
    return lines.slice(found.startLine, found.endLine + 1).join('\n');
}

function compare(expected: string, actual: string) {
    const special = [...new Set([...actual].filter(c => /[ ⁠​﻿]/.test(c))
        .map(c => 'U+' + c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')))];
    let at = 0;
    while (at < expected.length && expected[at] === actual[at]) {
        at++;
    }
    return {
        identical: expected === actual, length: { expected: expected.length, actual: actual.length }, special,
        firstDifference: expected === actual ? null
            : { index: at, expected: JSON.stringify(expected.slice(at, at + 24)), actual: JSON.stringify(actual.slice(at, at + 24)) },
    };
}

function pythonParses(file: string): true | string {
    try {
        execFileSync('py', ['-3', '-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', file], { stdio: 'pipe' });
        return true;
    } catch (error: any) {
        return String(error.stderr ?? error).trim().split('\n').slice(-1)[0];
    }
}

const TARGETS = [
    { file: WIDE, call: 'wide_function', defFile: WIDE },
    { file: WIDE, call: 'html_chars', defFile: WIDE },
    { file: path.join(WORKSPACE, 'edge_caller.py'), call: 'tab_indented', defFile: path.join(WORKSPACE, 'edge_cases.py') },
    { file: APP, call: 'connect', defFile: path.join(WORKSPACE, 'fixture/database.py') },
    { file: path.join(WORKSPACE, 'decl_caller.py'), call: 'RRF_CANDIDATE_K', defFile: path.join(WORKSPACE, 'decl_config.py') },
    { file: path.join(WORKSPACE, 'decl_caller.py'), call: 'Holder', defFile: path.join(WORKSPACE, 'decl_long.py') },
];

export async function run(): Promise<void> {
    fs.mkdirSync(RESULTS, { recursive: true });
    const results: Record<string, unknown> = { edition: EDITION, vscode: vscode.version };
    const settings = vscode.workspace.getConfiguration('sourceHover');
    const showSourceFirst = settings.get<boolean>('showSourceFirst', true);
    results.showSourceFirst = showSourceFirst;
    const wb = await Workbench.connect(Number(process.env.SOURCE_HOVER_CDP_PORT));
    // Ctrl+C 검증은 시스템 클립보드를 쓰므로 사용자의 클립보드 텍스트를 보관했다가 마지막에 되돌린다.
    const userClipboard = await vscode.env.clipboard.readText();
    try {
        results.pylance = vscode.extensions.getExtension('ms-python.vscode-pylance')?.packageJSON.version;
        const app = await vscode.workspace.openTextDocument(APP);
        await vscode.window.showTextDocument(app);
        const waitDefinitions = async () => {
            const started = performance.now();
            for (let i = 0; i < 240; i++) {
                const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', app.uri, callPosition(app, 'connect'));
                if (defs && defs.length > 0) {
                    return ms(started);
                }
                await sleep(250);
            }
            return -1;
        };
        results.pylanceReadyMs = await waitDefinitions();

        // ---------- 1. 원본 소스 우선 표시 ----------
        const order: Record<string, unknown> = {};
        await openAt(APP, 'connect');
        const first = await showHover(wb);
        order.firstHover = orderOf(first);
        capture('order-first-hover');
        const second = await showHover(wb);
        order.secondHover = orderOf(second);
        if (showSourceFirst) {
            check('first hover after start shows source first', sourceOnTop(first), order.firstHover);
            // showSignature 기본값(false)에서는 시그니처가 생략되고, true 이면 원본 아래에 붙는다.
            const signatureShown = settings.get<boolean>('showSignature', false);
            check(`second hover shows source first, signature ${signatureShown ? 'below' : 'omitted'}`,
                sourceOnTop(second) && orderOf(second).includes('pylance') === signatureShown, order.secondHover);

            await vscode.commands.executeCommand('python.analysis.restartLanguageServer');
            await sleep(1000);
            order.restartReadyMs = await waitDefinitions();
            await openAt(APP, 'connect');
            order.afterRestartImmediate = orderOf(await showHover(wb));
            await sleep(11_000);   // 재등록 간격(10초)이 지난 뒤
            order.afterRestartAfter10s_1 = orderOf(await showHover(wb));
            const recovered = await showHover(wb);
            order.afterRestartAfter10s_2 = orderOf(recovered);
            capture('order-after-restart');
            check('after language server restart, source returns to the top', sourceOnTop(recovered), order);
        }
        results.order = order;

        // ---------- 2. 재등록 관리 (별도 인스턴스로 검사) ----------
        if (showSourceFirst) {
            const marker = 'REGISTRATION-MARKER';
            const countMarkers = async () => (await vscode.commands.executeCommand<vscode.Hover[]>(
                'vscode.executeHoverProvider', app.uri, callPosition(app, 'connect')) ?? [])
                .filter(h => h.contents.some(c => (typeof c === 'string' ? c : c.value).includes(marker))).length;
            const registration = new HoverRegistration({ provideHover: () => new vscode.Hover(marker) }, log);
            const r: Record<string, number> = { initialCount: await countMarkers() };
            registration.waitForLanguageServer();
            await sleep(1500);
            r.afterReadyCheck = registration.reregistrations;
            for (let i = 0; i < 100; i++) {
                registration.onDefinitionFound();
            }
            await sleep(300);
            r.after100HoversWithin10s = registration.reregistrations;
            r.countAfterHovers = await countMarkers();

            const heapBefore = process.memoryUsage().heapUsed;
            for (let i = 0; i < 1000; i++) {
                (registration as unknown as { reregister(reason: string): void }).reregister('stress');
            }
            await sleep(500);
            r.countAfter1000Reregistrations = await countMarkers();
            r.heapDeltaMBAfter1000 = mb(process.memoryUsage().heapUsed - heapBefore);
            registration.dispose();
            r.countAfterDispose = await countMarkers();
            const disposedCount = registration.reregistrations;
            registration.onDefinitionFound();
            await sleep(1500);
            r.reregistrationsAfterDispose = registration.reregistrations - disposedCount;
            results.registration = r;
            check('exactly one registration at any time',
                r.initialCount === 1 && r.countAfterHovers === 1 && r.countAfter1000Reregistrations === 1, r);
            check('ready check re-registers once and stops polling', r.afterReadyCheck === 1, r);
            check('repeated hovers within 10s do not re-register', r.after100HoversWithin10s === 1, r);
            check('dispose removes the registration and stops re-registering', r.countAfterDispose === 0 && r.reregistrationsAfterDispose === 0, r);
        }

        // ---------- 3·4. 복사 정확성, 줄바꿈과 가로 스크롤 ----------
        const copy: Record<string, unknown> = {};
        const wrapState: Record<string, { scrollWidth: number, clientWidth: number, size: string }> = {};
        for (const wrap of [true, false]) {
            const mode = wrap ? 'wrap' : 'nowrap';
            await settings.update('wrapLongLines', wrap, vscode.ConfigurationTarget.Global);
            for (const target of TARGETS) {
                await openAt(target.file, target.call);
                const shown = await showHover(wb);
                if (target.call === 'wide_function') {
                    capture(`${mode}-wide`);
                    wrapState[mode] = { scrollWidth: shown.scrollWidth, clientWidth: shown.clientWidth, size: `${shown.width}x${shown.height}` };
                }
                const expected = expectedSource(target.defFile, target.call);
                const selected = await wb.evaluate<{ selected: string, element: string }>(SELECT_SOURCE);
                await vscode.env.clipboard.writeText('');
                await wb.pressCopy();
                await sleep(300);
                const clipboard = await vscode.env.clipboard.readText();

                // 붙여 넣기: 빈 Python 파일에 붙여 넣고 저장한 뒤 파일 내용을 비교한다.
                const pasted = path.join(WORKSPACE, 'pasted', `${mode}-${target.call}.py`);
                fs.mkdirSync(path.dirname(pasted), { recursive: true });
                fs.writeFileSync(pasted, '');
                const pasteDoc = await vscode.workspace.openTextDocument(pasted);
                await vscode.window.showTextDocument(pasteDoc, { preview: false });
                await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
                await sleep(300);
                await pasteDoc.save();
                await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
                const pastedText = fs.readFileSync(pasted, 'utf8').replace(/\r\n/g, '\n');

                const result = {
                    element: selected.element, selection: compare(expected, selected.selected),
                    clipboard: compare(expected, clipboard.replace(/\r\n/g, '\n')),
                    pastedFile: compare(expected, pastedText), pastedFileParses: pythonParses(pasted),
                };
                copy[`${mode}:${target.call}`] = result;
                if (target.call === 'RRF_CANDIDATE_K') {
                    // 상수 요약 블록은 따로 복사되고, 위 원본 블록 복사에는 섞이지 않는다 (원본 복사는 위에서 원본과 같음을 확인).
                    const line = fs.readFileSync(target.defFile, 'utf8').split(/\r?\n/).find(l => l.startsWith('RRF_CANDIDATE_K'))!;
                    const wantSummary = `${line.slice(0, line.indexOf('#')).trimEnd()}\n${line.slice(line.indexOf('#')).trimEnd()}`;
                    await openAt(target.file, target.call);
                    await showHover(wb);
                    const summarySelected = await wb.evaluate<{ selected: string, blocks: number }>(SELECT_SUMMARY);
                    await vscode.env.clipboard.writeText('');
                    await wb.pressCopy();
                    await sleep(300);
                    const summaryClipboard = (await vscode.env.clipboard.readText()).replace(/\r\n/g, '\n');
                    const summaryResult = { blocks: summarySelected.blocks, clipboard: compare(wantSummary, summaryClipboard) };
                    copy[`${mode}:${target.call}:summary`] = summaryResult;
                    check(`${mode}: constant summary copies separately (2 blocks, summary text only)`,
                        summaryResult.blocks === 2 && summaryResult.clipboard.identical && !clipboard.includes(wantSummary), summaryResult);
                }
                const identical = result.selection.identical && result.clipboard.identical && result.pastedFile.identical
                    && result.selection.special.length === 0 && result.pastedFileParses === true;
                if (wrap && expected.includes('\t')) {
                    // 문법 강조 코드 블록은 VS Code 가 탭을 공백으로 그린다 (0.1.1 부터 있던 제약). 기록만 하고,
                    // 탭 외에는 같은지 확인한다.
                    // 줄 안쪽 탭은 그대로 복사되기도 하므로, 완전히 같거나 탭만 공백으로 바뀐 경우를 통과로 본다.
                    const spaces = compare(expected.replace(/\t/g, '    '), pastedText);
                    const tabs = (results.tabsInHighlightedMode ?? {}) as Record<string, unknown>;
                    tabs[target.call] = { identical, sameExceptTabs: spaces.identical };
                    results.tabsInHighlightedMode = tabs;
                    check(`${mode}: copy of ${target.call} is identical or differs only in tabs shown as spaces`,
                        (identical || spaces.identical) && result.pastedFileParses === true, result);
                } else {
                    check(`${mode}: copy of ${target.call} is identical to the original`, identical, result);
                }
            }
        }
        results.copy = copy;
        results.wrap = wrapState;
        check('wrapLongLines=false keeps long lines and scrolls horizontally',
            wrapState.nowrap.scrollWidth > wrapState.nowrap.clientWidth + 50, wrapState.nowrap);
        check('wrapLongLines=true wraps to the hover width', wrapState.wrap.scrollWidth <= wrapState.wrap.clientWidth + 2, wrapState.wrap);

        // ---------- 4. 마우스 크기 조절 ----------
        const resize: Record<string, unknown> = {};
        for (const wrap of [true, false]) {
            const mode = wrap ? 'wrap' : 'nowrap';
            await settings.update('wrapLongLines', wrap, vscode.ConfigurationTarget.Global);
            await openAt(WIDE, 'wide_function');
            const before = await showHover(wb);
            let sashes = await wb.evaluate<{ kind: string, x: number, y: number }[]>(SASHES);
            const right = sashes.filter(s => s.kind === 'vertical').sort((a, b) => b.x - a.x)[0];
            // 끄는 중 화면을 캡처하고, 놓은 뒤 다시 열어 VS Code 가 기억한 크기를 잰다.
            await wb.drag(right, { x: right.x + 300, y: right.y }, async () => capture(`${mode}-dragging-right`));
            const afterWidth = await showHover(wb);
            sashes = await wb.evaluate<{ kind: string, x: number, y: number }[]>(SASHES);
            const edge = sashes.find(s => s.kind === 'horizontal')!;
            const outward = edge.y > afterWidth.top + afterWidth.height / 2 ? 200 : -200;
            await wb.drag(edge, { x: edge.x, y: edge.y + outward }, async () => capture(`${mode}-dragging-vertical`));
            const afterHeight = await showHover(wb);
            capture(`${mode}-after-resize`);
            const size = (s: HoverState) => `${s.width}x${s.height}`;
            resize[mode] = { sashes: sashes.map(s => s.kind), verticalEdge: outward > 0 ? 'bottom' : 'top', before: size(before),
                afterDragRight300: size(afterWidth), afterDragVertical200: size(afterHeight),
                contentHeightLimited: afterHeight.height < before.height + 150 };
            if (!wrap) {
                check(`${mode}: dragging the right edge widens the hover and the size is kept`, afterWidth.width >= before.width + 250, resize[mode]);
            }
            check(`${mode}: hover can still be resized with the mouse`, afterWidth.width > before.width || afterHeight.height > afterWidth.height, resize[mode]);
        }
        results.resize = resize;

        // ---------- 5. 응답 시간·메모리 ----------
        const provider = new SourceHoverProvider(log);
        const longDoc = await vscode.workspace.openTextDocument(path.join(WORKSPACE, 'long_caller.py'));
        const timing: Record<string, unknown> = {};
        for (const wrap of [true, false]) {
            await settings.update('wrapLongLines', wrap, vscode.ConfigurationTarget.Global);
            for (const [name, doc] of [['connect', app], ['long_3000', longDoc]] as const) {
                const times: number[] = [];
                for (let i = 0; i < 11; i++) {
                    const started = performance.now();
                    await provider.provideHover(doc, callPosition(doc, name), none);
                    times.push(ms(started));
                }
                times.sort((a, b) => a - b);
                timing[`${name}${wrap ? '' : '-nowrap'}`] = { medianMs: times[5], maxMs: times[10] };
            }
        }
        const all: number[] = [];
        for (let i = 0; i < 11; i++) {
            const started = performance.now();
            await vscode.commands.executeCommand('vscode.executeHoverProvider', app.uri, callPosition(app, 'connect'));
            all.push(ms(started));
        }
        all.sort((a, b) => a - b);
        timing.allProvidersConnect = { medianMs: all[5], maxMs: all[10] };
        results.timing = timing;
        // 테스트 전용: 강제 GC 로 남아 있는 메모리만 비교한다.
        require('v8').setFlagsFromString('--expose-gc');
        const gc = require('vm').runInNewContext('gc') as () => void;
        const retained = async (label: string, work: () => Promise<unknown>, count: number) => {
            gc();
            const before = process.memoryUsage().heapUsed;
            for (let i = 0; i < count; i++) {
                await work();
            }
            await sleep(200);
            gc();
            return { [label]: { heapBeforeMB: mb(before), retainedDeltaMB: mb(process.memoryUsage().heapUsed - before) } };
        };
        results.memory = {
            ...await retained('ownProvider300xLong3000', () => provider.provideHover(longDoc, callPosition(longDoc, 'long_3000'), none), 300),
            ...await retained('allProviders300xLong3000', () => Promise.resolve(vscode.commands.executeCommand('vscode.executeHoverProvider', longDoc.uri, callPosition(longDoc, 'long_3000'))), 300),
            extHostRssMB: mb(process.memoryUsage().rss),
        };
    } catch (error) {
        check('ui test completed without error', false, String(error instanceof Error ? error.stack : error));
    } finally {
        await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        await vscode.env.clipboard.writeText(userClipboard);
        wb.close();
        results.checks = checks.map(c => ({ name: c.name, pass: c.pass }));
        results.failed = checks.filter(c => !c.pass);
        fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
    }
    if (checks.some(c => !c.pass)) {
        throw new Error(`UI checks failed: ${checks.filter(c => !c.pass).map(c => c.name).join(', ')}`);
    }
}
