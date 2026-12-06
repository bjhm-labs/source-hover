// 실제 VS Code 확장 호스트 안에서 실행되는 검증. Pylance 의 실제 응답과 실제 Python 소스만 사용한다.

import { execFileSync } from 'child_process';
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { extractPythonFunction } from '../../src/pythonExtractor';
import { SourceHoverProvider } from '../../src/sourceHoverProvider';

const ROOT = path.resolve(__dirname, '../../..');
const EDITION = process.env.SOURCE_HOVER_EDITION ?? 'stable';
const RESULTS = path.join(ROOT, 'test-results', EDITION);
const WORKSPACE = path.join(ROOT, 'test-workspace');
const APP = path.join(WORKSPACE, 'fixture/app.py');
const TARGETS = ['connect', 'search_games'];
const EDGE = ['with_docstring', 'async_func', 'decorated', 'one_liner', 'multi_line_signature', 'column_zero_inside',
    'nested', 'trailing_comment', 'backslash_continuation', 'method', 'static_method', 'async_method', 'tab_indented'];

const log = vscode.window.createOutputChannel('Source Hover Test', { log: true });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const none = new vscode.CancellationTokenSource().token;
const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;

type Def = vscode.Location | vscode.LocationLink;

function callPosition(doc: vscode.TextDocument, name: string): vscode.Position {
    for (let line = 0; line < doc.lineCount; line++) {
        const text = doc.lineAt(line).text;
        const match = new RegExp(`\\b${name}\\(`).exec(text);
        if (match && !/^\s*(from|import|def|async def)\b/.test(text)) {
            return new vscode.Position(line, match.index + 1);
        }
    }
    throw new Error(`호출 위치 없음: ${name}`);
}

function describeDefinition(def: Def) {
    const range = (r: vscode.Range | undefined) => r && `${r.start.line + 1}:${r.start.character + 1}-${r.end.line + 1}:${r.end.character + 1}`;
    return 'targetUri' in def
        ? { kind: 'LocationLink', file: def.targetUri.fsPath, targetRange: range(def.targetRange), targetSelectionRange: range(def.targetSelectionRange) }
        : { kind: 'Location', file: def.uri.fsPath, range: range(def.range) };
}

function flatten(symbols: vscode.DocumentSymbol[]): vscode.DocumentSymbol[] {
    return symbols.flatMap(symbol => [symbol, ...flatten(symbol.children ?? [])]);
}

function hoverText(hover: vscode.Hover): string {
    return hover.contents.map(part => typeof part === 'string' ? part : part.value).join('\n');
}

// Hover 의 코드 블록 안 줄만 모은다 (여러 덩어리로 나뉜 경우 이어 붙임)
function codeOf(hover: vscode.Hover): string[] {
    const code: string[] = [];
    for (const part of hover.contents) {
        const lines = (typeof part === 'string' ? part : part.value).split('\n');
        const open = lines.findIndex(l => /^`{3,}python$/.test(l));
        const close = lines.findIndex((l, i) => i > open && /^`{3,}$/.test(l));
        code.push(...lines.slice(open + 1, close));
    }
    return code;
}

async function definitionOf(doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const defs = await vscode.commands.executeCommand<Def[]>('vscode.executeDefinitionProvider', doc.uri, position);
    return { defs, time: ms(started) };
}

// 확장 하나만의 Hover 시간과 결과 (VS Code 전체 Hover 와 별도)
async function ownHover(provider: SourceHoverProvider, doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const hover = await provider.provideHover(doc, position, none);
    return { hover, time: ms(started) };
}

// VS Code 가 모든 Hover 제공자(Pylance 포함)의 결과를 합친 것
async function allHovers(doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, position);
    return { hovers, time: ms(started) };
}

async function compareExtractors(def: Def) {
    const uri = 'targetUri' in def ? def.targetUri : def.uri;
    const line = ('targetUri' in def ? (def.targetSelectionRange ?? def.targetRange) : def.range).start.line;

    let started = performance.now();
    const text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
    const lines = text.split(/\r?\n/);
    const scanned = extractPythonFunction(lines, line);
    const scannerTime = ms(started);
    started = performance.now();
    extractPythonFunction(lines, line);
    const scannerOnlyTime = ms(started);

    started = performance.now();
    const doc = await vscode.workspace.openTextDocument(uri);
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri);
    const symbolFirst = ms(started);
    started = performance.now();
    await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', uri);
    const symbolSecond = ms(started);
    const symbol = flatten(symbols ?? []).find(s => s.selectionRange.start.line === line);

    return {
        lines,
        scanner: scanned && { start: scanned.startLine + 1, def: scanned.defLine + 1, end: scanned.endLine + 1 },
        scannerTimeMs: { readAndExtract: scannerTime, extractOnly: scannerOnlyTime },
        documentSymbol: symbol && { kind: vscode.SymbolKind[symbol.kind], start: symbol.range.start.line + 1, end: symbol.range.end.line + 1, endText: doc.lineAt(symbol.range.end.line).text.trim().slice(0, 60) },
        documentSymbolTimeMs: { openAndFirst: symbolFirst, second: symbolSecond },
    };
}

function screenshot(file: string): void {
    // 확장 호스트의 부모가 VS Code 메인 프로세스이므로 그 창만 앞으로 가져와 캡처한다.
    const script = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public struct RECT { public int L, T, R, B; } }
"@
[W]::SetProcessDPIAware() | Out-Null
$h = (Get-Process -Id ${process.ppid}).MainWindowHandle
[W]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 300
$r = New-Object W+RECT; [W]::GetWindowRect($h, [ref]$r) | Out-Null
$bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
$bmp.Save('${file.replace(/\\/g, '/')}')`;
    try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { timeout: 20000 });
    } catch (error) {
        log.error(`screenshot failed: ${error}`);
    }
}

async function showHoverAndCapture(file: string, name: string, shots: { label: string, command?: string }[]) {
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    const position = callPosition(doc, name);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    await sleep(500);
    await vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' });
    await sleep(2500);
    for (const shot of shots) {
        if (shot.command) {
            await vscode.commands.executeCommand(shot.command);
            await sleep(1200);
        }
        screenshot(path.join(RESULTS, `${shot.label}.png`));
    }
    await vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
}

export async function run(): Promise<void> {
    fs.mkdirSync(RESULTS, { recursive: true });
    // 요청한 종류와 실제로 실행된 VS Code 가 같은지 결과에 남긴다.
    const results: Record<string, unknown> = {
        edition: EDITION,
        appName: vscode.env.appName,
        vscode: vscode.version,
        editionMatches: (EDITION === 'insiders') === vscode.env.appName.includes('Insiders'),
    };
    if (!results.editionMatches) {
        throw new Error(`요청한 종류(${EDITION})와 실행된 VS Code(${vscode.env.appName})가 다릅니다.`);
    }
    const provider = new SourceHoverProvider(log);

    // ---------- Pylance 준비 대기 ----------
    const pylance = vscode.extensions.getExtension('ms-python.vscode-pylance');
    results.pylance = pylance?.packageJSON.version;
    const app = await vscode.workspace.openTextDocument(APP);
    await vscode.window.showTextDocument(app);
    const ready = performance.now();
    const probe = callPosition(app, 'connect');
    for (let i = 0; i < 120; i++) {
        const { defs } = await definitionOf(app, probe);
        if (defs && defs.length > 0) {
            break;
        }
        await sleep(500);
    }
    results.pylanceReadyMs = ms(ready);

    // 설정을 바꾼 뒤 같은 제공자의 다음 Hover에 즉시 반영되는지 확인한다.
    const settings = vscode.workspace.getConfiguration('sourceHover');
    const locationDefinition = (await definitionOf(app, probe)).defs?.[0];
    assert.ok(locationDefinition, 'connect definition was not found');
    const locationUri = 'targetUri' in locationDefinition ? locationDefinition.targetUri : locationDefinition.uri;
    const locationRange = 'targetUri' in locationDefinition
        ? (locationDefinition.targetSelectionRange ?? locationDefinition.targetRange)
        : locationDefinition.range;
    const expectedLocation = new vscode.MarkdownString().appendText(
        `${vscode.workspace.asRelativePath(locationUri, false)}:${locationRange.start.line + 1}`).value;
    assert.strictEqual(settings.inspect<boolean>('showFilePath')?.defaultValue, false);
    try {
        await settings.update('showFilePath', undefined, vscode.ConfigurationTarget.Workspace);
        const defaultHover = (await ownHover(provider, app, probe)).hover;
        assert.ok(defaultHover, 'default hover was not shown');
        assert.ok(!hoverText(defaultHover).startsWith(expectedLocation), 'default should hide the location');

        await settings.update('showFilePath', true, vscode.ConfigurationTarget.Workspace);
        const enabledHover = (await ownHover(provider, app, probe)).hover;
        assert.ok(enabledHover, 'hover with location was not shown');
        assert.ok(hoverText(enabledHover).startsWith(expectedLocation), 'enabled setting should show the location and line');
        assert.deepStrictEqual(codeOf(enabledHover), codeOf(defaultHover), 'location setting changed source code');

        await settings.update('showFilePath', false, vscode.ConfigurationTarget.Workspace);
        const disabledHover = (await ownHover(provider, app, probe)).hover;
        assert.ok(disabledHover, 'hover after disabling location was not shown');
        assert.strictEqual(hoverText(disabledHover), hoverText(defaultHover), 'location should disappear on the next hover');
        results.showFilePath = { defaultHidden: true, enabledShown: true, disabledHidden: true, sourceUnchanged: true };
    } finally {
        await settings.update('showFilePath', undefined, vscode.ConfigurationTarget.Workspace);
    }

    // ---------- 대상 5개 함수 ----------
    const targets: Record<string, unknown>[] = [];
    for (const name of TARGETS) {
        const position = callPosition(app, name);
        const firstAll = await allHovers(app, position);           // 이 위치의 최초 Hover (VS Code 전체)
        const secondAll = await allHovers(app, position);
        const freshProvider = new SourceHoverProvider(log);         // 파일 캐시가 빈 상태의 확장 단독
        const ownFirst = await ownHover(freshProvider, app, position);
        const ownSecond = await ownHover(freshProvider, app, position);
        const def = await definitionOf(app, position);
        const compare = await compareExtractors(def.defs[0]);
        const own = ownFirst.hover ? hoverText(ownFirst.hover) : '';
        const code = ownFirst.hover ? codeOf(ownFirst.hover) : [];

        targets.push({
            name,
            call: `${position.line + 1}:${position.character + 1}`,
            definition: def.defs.map(describeDefinition),
            definitionMs: def.time,
            scanner: compare.scanner,
            documentSymbol: compare.documentSymbol,
            scannerTimeMs: compare.scannerTimeMs,
            documentSymbolTimeMs: compare.documentSymbolTimeMs,
            hoverHeader: own.split('\n')[0],
            hoverFirstCodeLines: code.slice(0, 6),
            hoverLastCodeLine: code[code.length - 1],
            hoverCodeLineCount: code.length,
            hoverEqualsSource: compare.scanner !== undefined
                && code.join('\n') === compare.lines.slice(compare.scanner.start - 1, compare.scanner.end).join('\n'),
            ownHoverMs: { first: ownFirst.time, second: ownSecond.time },
            allHoverMs: { first: firstAll.time, second: secondAll.time },
            allHovers: firstAll.hovers.map(h => {
                const text = hoverText(h);
                return { ours: text.includes('```python\n') && text === own, preview: text.slice(0, 140) };
            }),
        });
    }
    results.targets = targets;

    // ---------- 경계 사례: 스캐너 vs DocumentSymbol ----------
    const edgeCaller = await vscode.workspace.openTextDocument(path.join(WORKSPACE, 'edge_caller.py'));
    const edgeSource = fs.readFileSync(path.join(WORKSPACE, 'edge_cases.py'), 'utf-8').split(/\r?\n/);
    await vscode.window.showTextDocument(edgeCaller);
    for (let i = 0; i < 60; i++) {
        const { defs } = await definitionOf(edgeCaller, callPosition(edgeCaller, 'with_docstring'));
        if (defs && defs.length > 0) {
            break;
        }
        await sleep(500);
    }
    const edges: Record<string, unknown>[] = [];
    for (const name of EDGE) {
        const position = callPosition(edgeCaller, name);
        const def = await definitionOf(edgeCaller, position);
        const expectedStart = edgeSource.findIndex(l => l.includes(`case:${name}`)) + 1;
        const expectedEnd = edgeSource.findIndex(l => l.includes(`END:${name}`)) + 1;
        if (!def.defs || def.defs.length === 0) {
            edges.push({ name, error: 'definition 없음' });
            continue;
        }
        const compare = await compareExtractors(def.defs[0]);
        const hover = await ownHover(provider, edgeCaller, position);
        edges.push({
            name,
            definition: describeDefinition(def.defs[0]),
            expected: { start: expectedStart, end: expectedEnd },
            scanner: compare.scanner,
            scannerOk: compare.scanner?.start === expectedStart && compare.scanner?.end === expectedEnd,
            documentSymbol: compare.documentSymbol,
            documentSymbolEndOk: compare.documentSymbol?.end === expectedEnd,
            hoverShown: !!hover.hover,
        });
    }
    results.edgeCases = edges;

    // ---------- 긴 함수 ----------
    const longCaller = await vscode.workspace.openTextDocument(path.join(WORKSPACE, 'long_caller.py'));
    await vscode.window.showTextDocument(longCaller);
    for (let i = 0; i < 60; i++) {
        const { defs } = await definitionOf(longCaller, callPosition(longCaller, 'long_100'));
        if (defs && defs.length > 0) {
            break;
        }
        await sleep(500);
    }
    const longs: Record<string, unknown>[] = [];
    for (const size of [100, 500, 1000, 3000]) {
        const position = callPosition(longCaller, `long_${size}`);
        const firstAll = await allHovers(longCaller, position);
        const secondAll = await allHovers(longCaller, position);
        const freshProvider = new SourceHoverProvider(log);
        const ownFirst = await ownHover(freshProvider, longCaller, position);
        const ownSecond = await ownHover(freshProvider, longCaller, position);
        const text = ownFirst.hover ? hoverText(ownFirst.hover) : '';
        longs.push({
            size,
            codeLines: ownFirst.hover ? codeOf(ownFirst.hover).length : 0,
            codeEqualsSource: (() => {
                const source = fs.readFileSync(path.join(WORKSPACE, 'long_funcs.py'), 'utf-8').split(/\r?\n/);
                const found = extractPythonFunction(source, source.findIndex(l => l.startsWith(`def long_${size}(`)));
                return !!found && !!ownFirst.hover && codeOf(ownFirst.hover).join('\n')
                    === source.slice(found.startLine, found.endLine + 1).join('\n');
            })(),
            hasLastLine: text.includes(`LAST_LINE_${size}`),
            markdownChars: text.length,
            markdownParts: ownFirst.hover?.contents.length,
            maxPartChars: Math.max(...(ownFirst.hover?.contents ?? []).map(p => typeof p === 'string' ? p.length : p.value.length)),
            ownHoverMs: { first: ownFirst.time, second: ownSecond.time },
            allHoverMs: { first: firstAll.time, second: secondAll.time },
        });
    }
    results.longFunctions = longs;

    // ---------- 대상 파일 수정 후 최신 내용 반영 (복사본) ----------
    const copyApp = await vscode.workspace.openTextDocument(APP);
    const copyDb = path.join(WORKSPACE, 'fixture/database.py');
    await vscode.window.showTextDocument(copyApp);
    const copyPos = callPosition(copyApp, 'connect');
    for (let i = 0; i < 60; i++) {
        const { defs } = await definitionOf(copyApp, copyPos);
        if (defs && defs.length > 0) {
            break;
        }
        await sleep(500);
    }
    const fresh: Record<string, unknown> = {};
    const textOf = async () => {
        const hover = await provider.provideHover(copyApp, copyPos, none);
        return hover ? hoverText(hover) : '';
    };
    fresh.before = (await textOf()).includes('def connect');

    // (1) 디스크 수정: 본문 안에 표시 줄 추가
    let original = fs.readFileSync(copyDb, 'utf-8');
    fs.writeFileSync(copyDb, original.replace(/(def connect\(\):\r?\n)/, '$1    # FRESH_DISK_MARK\n'), 'utf-8');
    await sleep(100);
    fresh.diskEditInsideBody = (await textOf()).includes('FRESH_DISK_MARK');

    // (2) 디스크 수정: 함수 위에 줄을 추가해 정의 줄 번호가 바뀜 → 시간에 따른 결과 기록
    original = fs.readFileSync(copyDb, 'utf-8');
    fs.writeFileSync(copyDb, '# SHIFT 1\n# SHIFT 2\n# SHIFT 3\n' + original, 'utf-8');
    const shiftStarted = performance.now();
    const shiftTrace: string[] = [];
    for (let i = 0; i < 40; i++) {
        const text = await textOf();
        const state = text === '' ? 'none' : text.includes('def connect') && text.includes('FRESH_DISK_MARK') ? 'correct' : 'wrong';
        shiftTrace.push(`${ms(shiftStarted)}ms:${state}`);
        if (state === 'correct') {
            break;
        }
        await sleep(250);
    }
    fresh.lineShiftTrace = shiftTrace;

    // (3) 저장하지 않은 편집기 수정
    const dbDoc = await vscode.workspace.openTextDocument(copyDb);
    const edit = new vscode.WorkspaceEdit();
    const defLine = dbDoc.getText().split(/\r?\n/).findIndex(l => l.startsWith('def connect'));
    edit.insert(dbDoc.uri, new vscode.Position(defLine + 1, 0), '    # FRESH_DIRTY_MARK\n');
    await vscode.workspace.applyEdit(edit);
    fresh.unsavedEdit = (await textOf()).includes('FRESH_DIRTY_MARK');
    await vscode.window.showTextDocument(dbDoc);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    fresh.afterRevert = !(await textOf()).includes('FRESH_DIRTY_MARK');
    results.freshness = fresh;

    // ---------- 실제 Hover 팝업 화면 ----------
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await showHoverAndCapture(APP, 'search_games', [
        { label: 'hover-search_games-top' },
        { label: 'hover-search_games-bottom', command: 'editor.action.goToBottomHover' },
    ]);
    await showHoverAndCapture(APP, 'connect', [{ label: 'hover-connect' }]);
    await showHoverAndCapture(path.join(WORKSPACE, 'long_caller.py'), 'long_3000', [
        { label: 'hover-long_3000-top' },
        { label: 'hover-long_3000-bottom', command: 'editor.action.goToBottomHover' },
    ]);

    fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2), 'utf-8');
    if (targets.some(t => !t.hoverEqualsSource)
        || edges.some(e => !e.scannerOk || !e.hoverShown)
        || longs.some(l => !l.codeEqualsSource || !l.hasLastLine)
        || !fresh.before || !fresh.diskEditInsideBody || !fresh.unsavedEdit || !fresh.afterRevert
        || !shiftTrace.some(state => state.endsWith(':correct'))) {
        throw new Error(`Hover verification failed; inspect ${path.join(RESULTS, 'results.json')}`);
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
}
