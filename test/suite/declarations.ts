// 상수·변수·클래스 원본 미리보기(sourceHover.showDeclarations) 검증. 격리된 VS Code 창 안에서 실행된다.
// 검증용 파일은 test-workspace/decl 에 새로 만든다. 실제 사용 프로젝트는 두 번째 폴더로 열어 읽기만 하고,
// 끝난 뒤 git 상태와 파일 내용이 그대로인지 확인한다.

import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { extractPythonFunction, previewRange } from '../../src/pythonExtractor';
import { SourceHoverProvider } from '../../src/sourceHoverProvider';

const ROOT = path.resolve(__dirname, '../../..');
const EDITION = process.env.SOURCE_HOVER_EDITION ?? 'stable';
const RESULTS = path.join(ROOT, 'test-results', 'declarations', EDITION);
const DECL = path.join(ROOT, 'test-workspace', 'decl');
// 선택: 실제 프로젝트 읽기 전용 검증 (환경 변수로 지정한 경우에만)
const REAL = process.env.SOURCE_HOVER_REAL_PROJECT ?? '';
const REAL_USAGE_FILE = process.env.SOURCE_HOVER_REAL_USAGE_FILE ?? '';
const REAL_NAME = process.env.SOURCE_HOVER_REAL_NAME ?? '';
const REAL_LITE = REAL_USAGE_FILE && path.dirname(REAL_USAGE_FILE);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;
const none = new vscode.CancellationTokenSource().token;
const log = vscode.window.createOutputChannel('Source Hover Declarations Test', { log: true });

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

// lineStartsWith 로 시작하는 첫 줄에서 needle 위치 (offset 만큼 안쪽)
function positionOf(doc: vscode.TextDocument, lineStartsWith: string, needle: string, offset = 1): vscode.Position {
    for (let line = 0; line < doc.lineCount; line++) {
        const text = doc.lineAt(line).text;
        if (text.startsWith(lineStartsWith) && text.includes(needle)) {
            return new vscode.Position(line, text.indexOf(needle) + offset);
        }
    }
    throw new Error(`위치 없음: ${lineStartsWith} / ${needle}`);
}

const textOf = (hover: vscode.Hover) => hover.contents.map(c => typeof c === 'string' ? c : c.value).join('\n');
const isPylance = (hover: vscode.Hover) =>
    /^`{3,}python\s*\n\((function|method|variable|constant|class|module|parameter|type|property|type alias)\)/m.test(textOf(hover))
    || /<!--moduleHash:/.test(textOf(hover));
const isSource = (hover: vscode.Hover) => !isPylance(hover) && (/^`{3,}python$/m.test(textOf(hover)) || /<pre><code>/.test(textOf(hover)));

// 원본 Hover 의 코드 줄 (구문 강조 모드: 펜스 코드 블록, 가로 스크롤 모드: <pre><code> 를 되돌림)
function partsOf(hover: vscode.Hover): string[][] {
    const parts: string[][] = [];
    for (const part of hover.contents) {
        const value = typeof part === 'string' ? part : part.value;
        const pre = /<pre><code>([\s\S]*?)<\/code><\/pre>/.exec(value);
        if (pre) {
            parts.push(pre[1].replace(/&#9;/g, '\t').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').split('\n'));
            continue;
        }
        const lines = value.split('\n');
        const open = lines.findIndex(l => /^`{3,}python$/.test(l));
        const close = lines.findIndex((l, i) => i > open && /^`{3,}$/.test(l));
        if (open >= 0 && close > open) {
            parts.push(lines.slice(open + 1, close));
        }
    }
    return parts;
}

// 상수 요약: 원본 앞에 붙는 1~2줄짜리 별도 코드 블록 (원본 덩어리는 이보다 훨씬 길다)
function summaryOf(hover: vscode.Hover): string[] | undefined {
    const parts = partsOf(hover);
    return parts.length > 1 && parts[0].length <= 2 ? parts[0] : undefined;
}

// 원본 코드 줄 (상수 요약 블록 제외, 여러 덩어리는 이어 붙임)
function codeOf(hover: vscode.Hover): string[] {
    const parts = partsOf(hover);
    return (summaryOf(hover) ? parts.slice(1) : parts).flat();
}

async function hoverKinds(doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, position) ?? [];
    const sources = hovers.filter(isSource);
    return { source: sources.length, pylance: hovers.filter(isPylance).length, total: hovers.length, ms: ms(started),
        code: sources.length === 1 ? codeOf(sources[0]) : [], sourceText: sources.length === 1 ? textOf(sources[0]) : '',
        summary: sources.length === 1 ? summaryOf(sources[0]) : undefined,
        parts: sources.length === 1 ? sources[0].contents.map(c => typeof c === 'string' ? c : c.value) : [],
        pylanceText: hovers.filter(isPylance).map(h => textOf(h).replace(/\s+/g, ' ').slice(0, 60)) };
}

async function waitDefinition(doc: vscode.TextDocument, position: vscode.Position, tries = 240): Promise<number> {
    const started = performance.now();
    for (let i = 0; i < tries; i++) {
        const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', doc.uri, position);
        if (defs && defs.length > 0) {
            return ms(started);
        }
        await sleep(250);
    }
    return -1;
}

async function showAndCapture(doc: vscode.TextDocument, position: vscode.Position, name: string) {
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    await sleep(400);
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(2000);
    capture(name);
    await vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
}

function fileLines(file: string): string[] {
    const lines = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/);
    while (lines.length > 1 && lines[lines.length - 1].trim() === '') {
        lines.pop();
    }
    return lines;
}

function realState(): { git: string, hashes: Record<string, string> } | undefined {
    if (!REAL || !REAL_NAME || !REAL_LITE || !fs.existsSync(REAL_USAGE_FILE)) {
        return undefined;
    }
    let git = '';
    try {
        git = execFileSync('git', ['-C', REAL, 'status', '--porcelain'], { encoding: 'utf8' });
    } catch (error) {
        git = `git failed: ${error}`;
    }
    const hashes: Record<string, string> = {};
    for (const name of fs.readdirSync(REAL_LITE).filter(n => n.endsWith('.py'))) {
        hashes[name] = createHash('sha256').update(fs.readFileSync(path.join(REAL_LITE, name))).digest('hex');
    }
    return { git, hashes };
}

// ---------- 검증용 파일 ----------
// long_module.py: 30줄 초과. 빈 줄 없이 만들어 기대 범위를 줄 번호로 바로 계산할 수 있게 한다.
function writeFixtures(): Record<string, { line: number, start: number, end: number }> {
    fs.mkdirSync(DECL, { recursive: true });
    const lines: string[] = [];
    const at: Record<string, number> = {};
    const push = (text: string, name?: string) => {
        if (name) {
            at[name] = lines.length;
        }
        lines.push(text);
    };
    const fill = (prefix: string, until: number) => {
        while (lines.length < until) {
            push(`${prefix}${lines.length} = ${lines.length}  # 채움 상수 ${lines.length}`);
        }
    };
    push('"""긴 설정 모듈 (미리보기 검증용)."""');
    push('TOP_CONST = 1  # 맨 위 상수', 'TOP_CONST');
    fill('FILL_A', 40);
    push('SEARCH_TOP_K = 10        # BM25·벡터 검색, 최종 결합의 개수 상한', 'SEARCH_TOP_K');
    push('RRF_C = 60               # 역순위 결합에 사용하는 보정 상수 <a> & "b"');
    push('TABBED\t= 3\t# 탭으로 정렬한 주석', 'TABBED');
    push('BIG_TABLE = {', 'BIG_TABLE');
    for (let j = 0; j < 40; j++) {
        push(`    "k${j}": ${j},  # 항목 ${j}`);
    }
    push('}');
    fill('FILL_B', 100);
    push('class Settings(object):', 'Settings');
    push('    """설정 클래스"""');
    push('    name = "x"  # 클래스 변수');
    push('    def __init__(self, size):');
    push('        self.size = size  # self 속성');
    push('    def total(self):');
    push('        local_value = self.size + 1');
    push('        return local_value');
    fill('FILL_C', 140);
    push('MULTI_TEXT = """첫 줄', 'MULTI_TEXT');
    push('둘째 줄');
    push('셋째 줄"""');
    fill('FILL_D', 180);
    push('LAST_CONST = 99  # 마지막 상수', 'LAST_CONST');
    fs.writeFileSync(path.join(DECL, 'long_module.py'), lines.join('\n') + '\n', 'utf8');

    fs.writeFileSync(path.join(DECL, 'short_config.py'), [
        '"""짧은 설정."""',
        '',
        'SHORT_VALUE = 10   # 짧은 파일의 상수',
        'OTHER_VALUE = 200  # 정렬된 한글 주석',
        'NO_COMMENT_VALUE = 5',
        'HASH_IN_STRING = "a # b"  # 문자열 안의 # 은 주석이 아님',
        "URL_TEMPLATE = 'x#y'",
        'MULTI_CONST = (',
        '    1,',
        '    2,',
        ')  # 여러 줄 상수',
        `LONG_COMMENT = 1  # ${'아주 긴 한글 주석으로 팝업 폭을 넘는 경우의 자동 줄바꿈을 확인한다. '.repeat(4).trim()}`,
        'lower_value = 3  # 일반 변수 (상수 아님)',
        '',
        '',
        'class ShortClass:',
        '    pass',
        '',
    ].join('\n'), 'utf8');

    // 원본(.py) 없이 타입 스텁만 있는 모듈
    fs.writeFileSync(path.join(DECL, 'stub_only.pyi'), 'STUB_CONST: int\n', 'utf8');
    fs.writeFileSync(path.join(DECL, 'caller.py'), [
        'import os',
        'from long_module import TOP_CONST, SEARCH_TOP_K, TABBED, BIG_TABLE, Settings, MULTI_TEXT, LAST_CONST, RRF_C as ALIAS_C',
        'from short_config import SHORT_VALUE, ShortClass',
        'from short_config import NO_COMMENT_VALUE, HASH_IN_STRING, URL_TEMPLATE, MULTI_CONST, LONG_COMMENT, lower_value',
        'from long_module import RRF_C',
        'from stub_only import STUB_CONST',
        '',
        'LOCAL_GLOBAL = 5  # 같은 파일 전역 변수',
        'reassigned = 1',
        'reassigned = 2',
        '',
        '',
        'def use(param):',
        '    local_var = param + 1',
        '    for loop_var in range(3):',
        '        print(loop_var)',
        '    print(local_var, LOCAL_GLOBAL)',
        '    return param',
        '',
        '',
        'print(TOP_CONST, SEARCH_TOP_K, TABBED, BIG_TABLE, MULTI_TEXT, LAST_CONST, ALIAS_C)',
        's = Settings(1)',
        'print(s.size, Settings.name, s.total())',
        'print(SHORT_VALUE, ShortClass, reassigned)',
        'print(NO_COMMENT_VALUE, HASH_IN_STRING, URL_TEMPLATE, MULTI_CONST, LONG_COMMENT, lower_value, RRF_C)',
        'print(os.sep, STUB_CONST)',
        '',
    ].join('\n'), 'utf8');

    // 매우 긴 파일 (5000줄) 가운데의 상수
    const huge: string[] = ['"""매우 긴 모듈."""'];
    for (let i = 1; i < 5000; i++) {
        huge.push(i === 2500 ? 'HUGE_CONST = 2500  # 가운데 상수' : `H${i} = ${i}  # 한글 주석 ${i}`);
    }
    fs.writeFileSync(path.join(DECL, 'huge_module.py'), huge.join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(DECL, 'huge_caller.py'), 'from huge_module import HUGE_CONST\n\nprint(HUGE_CONST)\n', 'utf8');

    const range = (name: string, start: number, end: number) => ({ line: at[name], start, end });
    return {
        TOP_CONST: range('TOP_CONST', 0, at.TOP_CONST + 25),
        SEARCH_TOP_K: range('SEARCH_TOP_K', at.SEARCH_TOP_K - 5, at.SEARCH_TOP_K + 25),
        TABBED: range('TABBED', at.TABBED - 5, at.TABBED + 25),
        BIG_TABLE: range('BIG_TABLE', at.BIG_TABLE - 5, at.BIG_TABLE + 41),     // 여러 줄 선언 끝(})까지
        Settings: range('Settings', at.Settings - 5, at.Settings + 25),
        MULTI_TEXT: range('MULTI_TEXT', at.MULTI_TEXT - 5, at.MULTI_TEXT + 25),
        LAST_CONST: range('LAST_CONST', at.LAST_CONST - 5, at.LAST_CONST),     // 파일 끝을 넘지 않음
    };
}

export async function run(): Promise<void> {
    fs.mkdirSync(RESULTS, { recursive: true });
    const expected = writeFixtures();
    const results: Record<string, unknown> = { edition: EDITION, vscode: vscode.version,
        pylance: vscode.extensions.getExtension('ms-python.vscode-pylance')?.packageJSON.version };
    const settings = vscode.workspace.getConfiguration('sourceHover');
    const realBefore = realState();
    const longLines = fileLines(path.join(DECL, 'long_module.py'));
    try {
        const caller = await vscode.workspace.openTextDocument(path.join(DECL, 'caller.py'));
        await vscode.window.showTextDocument(caller, { preview: false });
        const at = (lineStartsWith: string, needle: string) => positionOf(caller, lineStartsWith, needle);
        results.pylanceReadyMs = await waitDefinition(caller, at('print(TOP_CONST', 'TOP_CONST'));
        results.defaults = Object.fromEntries(['enabled', 'showDeclarations', 'showConstantSummary', 'showSignature', 'showFilePath', 'wrapLongLines', 'showSourceFirst']
            .map(key => [key, settings.inspect(key)?.defaultValue]));
        check('showDeclarations default is true and other defaults are unchanged',
            JSON.stringify(results.defaults) === JSON.stringify({ enabled: true, showDeclarations: true, showConstantSummary: true, showSignature: false,
                showFilePath: false, wrapLongLines: true, showSourceFirst: true }), results.defaults);

        // ---------- 1. 긴 파일: 정의 위 5줄 ~ 아래 25줄, 여러 줄 선언, 파일 끝 ----------
        const longCases: Record<string, unknown> = {};
        for (const [name, range] of Object.entries(expected)) {
            const lineStart = name === 'Settings' ? 's = Settings' : 'print(TOP_CONST';
            const kinds = await hoverKinds(caller, at(lineStart, name));
            const want = longLines.slice(range.start, range.end + 1);
            longCases[name] = { definitionLine: range.line + 1, expected: `${range.start + 1}-${range.end + 1}`,
                codeLines: kinds.code.length, first: kinds.code[0], last: kinds.code[kinds.code.length - 1],
                source: kinds.source, pylance: kinds.pylance, ms: kinds.ms };
            check(`long file: ${name} shows lines ${range.start + 1}-${range.end + 1} as is, without signature`,
                kinds.source === 1 && kinds.pylance === 0 && kinds.code.join('\n') === want.join('\n'), longCases[name]);
        }
        results.longFile = longCases;
        check('Korean inline comments and alignment are kept',
            (await hoverKinds(caller, at('print(TOP_CONST', 'SEARCH_TOP_K'))).code.includes('SEARCH_TOP_K = 10        # BM25·벡터 검색, 최종 결합의 개수 상한'));

        // ---------- 2. 짧은 파일: 전체 표시 ----------
        const shortLines = fileLines(path.join(DECL, 'short_config.py'));
        const callerLines = fileLines(path.join(DECL, 'caller.py'));
        const shortCases = {
            'SHORT_VALUE (imported constant)': { position: at('print(SHORT_VALUE', 'SHORT_VALUE'), want: shortLines },
            'ShortClass (imported class)': { position: at('print(SHORT_VALUE', 'ShortClass'), want: shortLines },
            'LOCAL_GLOBAL (same-file global)': { position: at('    print(local_var', 'LOCAL_GLOBAL'), want: callerLines },
        };
        const shortResults: Record<string, unknown> = {};
        for (const [name, { position, want }] of Object.entries(shortCases)) {
            const kinds = await hoverKinds(caller, position);
            shortResults[name] = { codeLines: kinds.code.length, source: kinds.source, pylance: kinds.pylance };
            check(`short file: ${name} shows the whole file`, kinds.source === 1 && kinds.pylance === 0
                && kinds.code.join('\n') === want.join('\n'), shortResults[name]);
        }
        results.shortFile = shortResults;

        // ---------- 3. 실제 사용 프로젝트 (읽기 전용) ----------
        // 환경 변수로 지정한 경우에만 실행한다: SOURCE_HOVER_REAL_PROJECT(폴더), SOURCE_HOVER_REAL_USAGE_FILE(상수를 import 해 쓰는 파일),
        // SOURCE_HOVER_REAL_NAME(상수 이름). 기대값은 정의 파일의 원본 줄 범위다.
        if (realBefore) {
            const usageDoc = await vscode.workspace.openTextDocument(REAL_USAGE_FILE);
            await vscode.window.showTextDocument(usageDoc, { preview: false });
            const word = new RegExp(`\\b${REAL_NAME}\\b`);
            const lineOf = (skipImports: boolean) => {
                let inImport = false;
                for (let line = 0; line < usageDoc.lineCount; line++) {
                    const text = usageDoc.lineAt(line).text;
                    inImport = /^(from|import)\b/.test(text) || (inImport && !/^\S/.test(text)) || (inImport && text.startsWith(')'));
                    const match = word.exec(text);
                    if (match && (!skipImports || !inImport) && !text.startsWith(`${REAL_NAME} `)) {
                        return new vscode.Position(line, match.index + 1);
                    }
                }
                throw new Error(`위치 없음: ${REAL_NAME}`);
            };
            const usage = lineOf(true);
            const importName = lineOf(false);
            results.realReadyMs = await waitDefinition(usageDoc, usage);
            const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', usageDoc.uri, usage);
            const def = defs?.[0];
            const defUri = def && ('targetUri' in def ? def.targetUri : def.uri);
            const defLine = def && ('targetUri' in def ? (def.targetSelectionRange ?? def.targetRange) : def.range).start.line;
            const defLines = defUri ? fileLines(defUri.fsPath) : [];
            const range = defLine !== undefined ? previewRange(defLines, defLine) : { startLine: 0, endLine: -1 };
            const want = defLines.slice(range.startLine, range.endLine + 1);
            const real: Record<string, unknown> = { definition: defUri && `${path.basename(defUri.fsPath)}:${(defLine ?? 0) + 1}`,
                definitionFileLines: defLines.length, expectedLines: want.length };
            for (const [name, position] of Object.entries({ usage, importName })) {
                const kinds = await hoverKinds(usageDoc, position);
                real[name] = { line: position.line + 1, source: kinds.source, pylance: kinds.pylance, codeLines: kinds.code.length, ms: kinds.ms };
                check(`real project: ${name} shows the original definition lines`, defs?.length === 1 && kinds.source === 1 && kinds.pylance === 0
                    && want.length > 0 && kinds.code.join('\n') === want.join('\n'), real[name]);
            }
            // 상수 요약: 실제 선언 줄을 단순 분리한 값과 비교 (대문자 상수이고 한 줄 선언인 경우)
            const defText = defLine !== undefined ? defLines[defLine] : '';
            if (/^_*[A-Z][A-Z0-9_]*$/.test(REAL_NAME) && defText.includes('#')) {
                const hash = defText.indexOf('#');
                const wantReal = [defText.slice(0, hash).trimEnd(), defText.slice(hash).trimEnd()];
                const kinds = await hoverKinds(usageDoc, usage);
                real.summary = kinds.summary;
                check(`real project: ${REAL_NAME} summary shows its declaration and comment`, JSON.stringify(kinds.summary) === JSON.stringify(wantReal),
                    { got: kinds.summary, want: wantReal });
                for (const theme of ['Default Dark Modern', 'Default Light Modern']) {
                    await vscode.workspace.getConfiguration().update('workbench.colorTheme', theme, vscode.ConfigurationTarget.Global);
                    await sleep(1500);
                    await showAndCapture(usageDoc, usage, `real-summary-${theme.includes('Light') ? 'light' : 'dark'}`);
                }
                await vscode.workspace.getConfiguration().update('workbench.colorTheme', undefined, vscode.ConfigurationTarget.Global);
            }
            results.realProject = real;
            await showAndCapture(usageDoc, usage, 'real-constant-wrap');
            await settings.update('wrapLongLines', false, vscode.ConfigurationTarget.Global);
            const nowrap = await hoverKinds(usageDoc, usage);
            check('real project: horizontal scroll mode shows the same lines', nowrap.source === 1
                && nowrap.code.join('\n') === want.join('\n') && nowrap.sourceText.includes('<pre><code>'));
            await showAndCapture(usageDoc, usage, 'real-constant-pre');
            await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        } else {
            results.realProject = 'skipped (SOURCE_HOVER_REAL_* not set)';
        }

        // ---------- 4. 렌더링 모드, 탭, HTML 특수 문자, 파일 경로 ----------
        await settings.update('wrapLongLines', false, vscode.ConfigurationTarget.Global);
        const pre = await hoverKinds(caller, at('print(TOP_CONST', 'TABBED'));
        check('horizontal scroll mode: same lines, tabs kept as &#9;, < > & escaped only',
            pre.code.join('\n') === longLines.slice(expected.TABBED.start, expected.TABBED.end + 1).join('\n')
            && pre.sourceText.includes('TABBED&#9;= 3&#9;# 탭으로 정렬한 주석') && pre.sourceText.includes('&lt;a&gt; &amp; "b"'), { codeLines: pre.code.length });
        await showAndCapture(caller, at('print(TOP_CONST', 'SEARCH_TOP_K'), 'long-SEARCH_TOP_K-pre');
        await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        const wrap = await hoverKinds(caller, at('print(TOP_CONST', 'TABBED'));
        check('highlighted mode: markdown keeps the original tab characters', wrap.code.includes('TABBED\t= 3\t# 탭으로 정렬한 주석'));
        await settings.update('showFilePath', true, vscode.ConfigurationTarget.Global);
        const withPath = await hoverKinds(caller, at('print(TOP_CONST', 'SEARCH_TOP_K'));
        // appendText 가 Markdown 특수 문자(_ 등)를 이스케이프하므로 같은 방식으로 기대값을 만든다 (화면에는 원래 글자로 보임).
        const header = new vscode.MarkdownString().appendText(`long_module.py:${expected.SEARCH_TOP_K.line + 1}`).value;
        // 경로는 원본 블록 맨 위에 붙는다 (상수 요약이 있으면 그 아래 원본 블록)
        const sourceHead = withPath.parts[withPath.summary ? 1 : 0].split('\n')[0];
        check('showFilePath shows the definition line above the source', sourceHead.endsWith(header), sourceHead);
        await settings.update('showFilePath', undefined, vscode.ConfigurationTarget.Global);
        await showAndCapture(caller, at('print(TOP_CONST', 'SEARCH_TOP_K'), 'long-SEARCH_TOP_K-wrap');
        await showAndCapture(caller, at('s = Settings', 'Settings'), 'long-class-Settings');

        // ---------- 5. 지원하지 않는 대상: Pylance Hover 그대로 ----------
        const reassignDefs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', caller.uri, at('print(SHORT_VALUE', 'reassigned'));
        const unsupported: Record<string, vscode.Position> = {
            'parameter': at('    return param', 'param'),
            'local variable': at('    print(local_var', 'local_var'),
            'loop variable': at('        print(loop_var', 'loop_var'),
            'self attribute': at('print(s.size', 'size'),
            'class variable': at('print(s.size', 'name'),
            'aliased import': at('print(TOP_CONST', 'ALIAS_C'),
            'module os': at('print(os.sep', 'os'),
            'stub-only constant (.pyi)': at('print(os.sep', 'STUB_CONST'),
            'definition itself': at('LOCAL_GLOBAL = 5', 'LOCAL_GLOBAL'),
        };
        const fallback: Record<string, unknown> = {};
        for (const [name, position] of Object.entries(unsupported)) {
            const kinds = await hoverKinds(caller, position);
            fallback[name] = { source: kinds.source, pylance: kinds.pylance, pylanceText: kinds.pylanceText };
            check(`unsupported: ${name} keeps Pylance hover only`, kinds.source === 0 && kinds.pylance >= 1, fallback[name]);
        }
        const reassigned = await hoverKinds(caller, at('print(SHORT_VALUE', 'reassigned'));
        fallback['reassigned variable'] = { definitions: reassignDefs?.length, source: reassigned.source, pylance: reassigned.pylance };
        check('variable with several definitions falls back to Pylance (or shows source when Pylance returns one)',
            (reassignDefs?.length ?? 0) > 1 ? reassigned.source === 0 && reassigned.pylance >= 1 : reassigned.source === 1, fallback['reassigned variable']);
        results.unsupported = fallback;
        // 표준 라이브러리 상수: Pylance 정의 이동이 실제 .py 원본으로 가면 그 주변 원본을 보여준다.
        const sepAt = at('print(os.sep', 'sep');
        const sepDefs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', caller.uri, sepAt);
        const sepKinds = await hoverKinds(caller, sepAt);
        const sepFile = sepDefs?.[0] && ('targetUri' in sepDefs[0] ? sepDefs[0].targetUri : sepDefs[0].uri).fsPath;
        results.stdlibConstant = { definitions: sepDefs?.length, file: sepFile, source: sepKinds.source, pylance: sepKinds.pylance,
            code: sepKinds.code.slice(0, 12) };
        check('stdlib constant os.sep: source only when the definition is a .py file', sepFile?.endsWith('.pyi')
            ? sepKinds.source === 0 : sepKinds.source === 1 && sepKinds.code.some(line => line.startsWith('sep ')), results.stdlibConstant);

        // ---------- 6. 함수·메서드는 그대로 ----------
        const total = await hoverKinds(caller, at('print(s.size', 'total'));
        const method = extractPythonFunction(longLines, longLines.findIndex(l => l.startsWith('    def total')));
        check('method source unchanged (function extractor still used)', total.source === 1 && total.pylance === 0 && !!method
            && total.code.join('\n') === longLines.slice(method.startLine, method.endLine + 1).join('\n'), { codeLines: total.code.length });

        // ---------- 7. 설정 ----------
        const constAt = at('print(TOP_CONST', 'SEARCH_TOP_K');
        await settings.update('showSignature', true, vscode.ConfigurationTarget.Global);
        const both = await hoverKinds(caller, constAt);
        const bothClass = await hoverKinds(caller, at('s = Settings', 'Settings'));
        check('showSignature=true shows source and Pylance for constants and classes',
            both.source === 1 && both.pylance === 1 && bothClass.source === 1 && bothClass.pylance === 1, { both, bothClass });
        await settings.update('showSignature', undefined, vscode.ConfigurationTarget.Global);
        await settings.update('showDeclarations', false, vscode.ConfigurationTarget.Global);
        const off = await hoverKinds(caller, constAt);
        const offClass = await hoverKinds(caller, at('s = Settings', 'Settings'));
        const offMethod = await hoverKinds(caller, at('print(s.size', 'total'));
        check('showDeclarations=false restores 0.1.2 behaviour (Pylance only for constants and classes, functions unchanged)',
            off.source === 0 && off.pylance === 1 && offClass.source === 0 && offClass.pylance === 1
            && offMethod.source === 1 && offMethod.pylance === 0, { off, offClass, offMethod });
        await settings.update('showDeclarations', undefined, vscode.ConfigurationTarget.Global);
        results.settings = { both: [both.source, both.pylance], off: [off.source, off.pylance], offMethod: [offMethod.source, offMethod.pylance] };

        // ---------- 7-1. 상수 요약 (showConstantSummary, 기본 true) ----------
        const longCommentLine = fileLines(path.join(DECL, 'short_config.py')).find(l => l.startsWith('LONG_COMMENT'))!;
        const wantSummary: Record<string, { position: vscode.Position, want: string[] | undefined }> = {
            'SEARCH_TOP_K (imported, aligned Korean comment)': { position: constAt, want: ['SEARCH_TOP_K = 10', '# BM25·벡터 검색, 최종 결합의 개수 상한'] },
            'TOP_CONST (top of long file)': { position: at('print(TOP_CONST', 'TOP_CONST'), want: ['TOP_CONST = 1', '# 맨 위 상수'] },
            'LAST_CONST (end of file)': { position: at('print(TOP_CONST', 'LAST_CONST'), want: ['LAST_CONST = 99', '# 마지막 상수'] },
            'TABBED (tab alignment)': { position: at('print(TOP_CONST', 'TABBED'), want: ['TABBED\t= 3', '# 탭으로 정렬한 주석'] },
            'RRF_C (HTML characters in comment)': { position: at('print(NO_COMMENT', 'RRF_C'), want: ['RRF_C = 60', '# 역순위 결합에 사용하는 보정 상수 <a> & "b"'] },
            'SHORT_VALUE (short file)': { position: at('print(SHORT_VALUE', 'SHORT_VALUE'), want: ['SHORT_VALUE = 10', '# 짧은 파일의 상수'] },
            'LOCAL_GLOBAL (same file)': { position: at('    print(local_var', 'LOCAL_GLOBAL'), want: ['LOCAL_GLOBAL = 5', '# 같은 파일 전역 변수'] },
            'NO_COMMENT_VALUE (no inline comment)': { position: at('print(NO_COMMENT', 'NO_COMMENT_VALUE'), want: ['NO_COMMENT_VALUE = 5'] },
            'HASH_IN_STRING (# inside string)': { position: at('print(NO_COMMENT', 'HASH_IN_STRING'), want: ['HASH_IN_STRING = "a # b"', '# 문자열 안의 # 은 주석이 아님'] },
            "URL_TEMPLATE (# inside string, no comment)": { position: at('print(NO_COMMENT', 'URL_TEMPLATE'), want: ["URL_TEMPLATE = 'x#y'"] },
            'LONG_COMMENT (long comment)': { position: at('print(NO_COMMENT', 'LONG_COMMENT'), want: ['LONG_COMMENT = 1', longCommentLine.slice(longCommentLine.indexOf('#'))] },
            'MULTI_CONST (multi-line declaration): no summary': { position: at('print(NO_COMMENT', 'MULTI_CONST'), want: undefined },
            'BIG_TABLE (multi-line dict): no summary': { position: at('print(TOP_CONST', 'BIG_TABLE'), want: undefined },
            'MULTI_TEXT (multi-line string): no summary': { position: at('print(TOP_CONST', 'MULTI_TEXT'), want: undefined },
            'lower_value (ordinary variable): no summary': { position: at('print(NO_COMMENT', 'lower_value'), want: undefined },
            'Settings (class): no summary': { position: at('s = Settings', 'Settings'), want: undefined },
            'ShortClass (class): no summary': { position: at('print(SHORT_VALUE', 'ShortClass'), want: undefined },
            'total (method): no summary': { position: at('print(s.size', 'total'), want: undefined },
        };
        const summaries: Record<string, unknown> = {};
        for (const [name, { position, want }] of Object.entries(wantSummary)) {
            const kinds = await hoverKinds(caller, position);
            summaries[name] = { summary: kinds.summary, parts: kinds.parts.length, source: kinds.source, pylance: kinds.pylance };
            check(`constant summary: ${name}`, kinds.source === 1 && kinds.pylance === 0
                && JSON.stringify(kinds.summary) === JSON.stringify(want), summaries[name]);
        }
        results.constantSummary = summaries;

        // 끄면 0.1.2 와 같은 Hover (요약 블록만 빠지고 원본 블록은 글자 그대로 같음)
        const summaryOn = await hoverKinds(caller, constAt);
        await settings.update('showConstantSummary', false, vscode.ConfigurationTarget.Global);
        const summaryOff = await hoverKinds(caller, constAt);
        await settings.update('showConstantSummary', undefined, vscode.ConfigurationTarget.Global);
        check('showConstantSummary=false: no summary, source block identical', summaryOff.summary === undefined
            && JSON.stringify(summaryOff.parts) === JSON.stringify(summaryOn.parts.slice(1)), { on: summaryOn.parts.length, off: summaryOff.parts.length });
        // 가로 스크롤 모드: 요약은 같은 문법 강조 블록, 원본은 <pre> 그대로
        await settings.update('wrapLongLines', false, vscode.ConfigurationTarget.Global);
        const summaryPre = await hoverKinds(caller, constAt);
        check('horizontal scroll mode: same summary above the <pre> source', JSON.stringify(summaryPre.summary) === JSON.stringify(wantSummary['SEARCH_TOP_K (imported, aligned Korean comment)'].want)
            && summaryPre.parts.length === 2 && summaryPre.parts[1].includes('<pre><code>') && !summaryPre.parts[0].includes('<pre>'), summaryPre.parts.map(p => p.slice(0, 80)));
        await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        for (const theme of ['Default Dark Modern', 'Default Light Modern']) {
            await vscode.workspace.getConfiguration().update('workbench.colorTheme', theme, vscode.ConfigurationTarget.Global);
            await sleep(1500);
            await showAndCapture(caller, constAt, `summary-SEARCH_TOP_K-${theme.includes('Light') ? 'light' : 'dark'}`);
        }
        await vscode.workspace.getConfiguration().update('workbench.colorTheme', undefined, vscode.ConfigurationTarget.Global);
        await showAndCapture(caller, at('print(NO_COMMENT', 'LONG_COMMENT'), 'summary-LONG_COMMENT');

        // ---------- 8. 저장하지 않은 수정 반영 ----------
        const longDoc = await vscode.workspace.openTextDocument(path.join(DECL, 'long_module.py'));
        const edit = new vscode.WorkspaceEdit();
        edit.insert(longDoc.uri, new vscode.Position(expected.SEARCH_TOP_K.line, 0), '# UNSAVED_MARK 저장하지 않은 주석\n');
        await vscode.workspace.applyEdit(edit);
        const trace: string[] = [];
        const editStarted = performance.now();
        let unsaved = false;
        for (let i = 0; i < 40 && !unsaved; i++) {
            const kinds = await hoverKinds(caller, constAt);
            const state = kinds.source === 0 ? 'pylance' : kinds.code.includes('# UNSAVED_MARK 저장하지 않은 주석')
                && kinds.code.includes('SEARCH_TOP_K = 10        # BM25·벡터 검색, 최종 결합의 개수 상한') ? 'updated' : 'old';
            trace.push(`${ms(editStarted)}ms:${state}`);
            unsaved = state === 'updated';
            if (!unsaved) {
                await sleep(250);
            }
        }
        check('unsaved edit is shown (never a wrong range while Pylance catches up)', unsaved && !trace.some(t => t.endsWith(':old')), trace);
        await vscode.window.showTextDocument(longDoc);
        await vscode.commands.executeCommand('workbench.action.files.revert');
        let reverted = false;
        for (let i = 0; i < 40 && !reverted; i++) {
            const kinds = await hoverKinds(caller, constAt);
            reverted = kinds.source === 1 && !kinds.code.some(l => l.includes('UNSAVED_MARK'));
            if (!reverted) {
                await sleep(250);
            }
        }
        check('after revert the original is shown again', reverted);
        results.unsaved = trace;

        // ---------- 9. 성능과 반복 Hover ----------
        const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
        const own = async (doc: vscode.TextDocument, position: vscode.Position) => {
            const fresh = new SourceHoverProvider(log);
            let started = performance.now();
            const first = await fresh.provideHover(doc, position, none);
            const firstMs = ms(started);
            const times: number[] = [];
            const texts = new Set<string>();
            for (let i = 0; i < 30; i++) {
                started = performance.now();
                const hover = await fresh.provideHover(doc, position, none);
                times.push(ms(started));
                texts.add(hover ? textOf(hover) : '');
            }
            return { firstMs, medianMs: median(times), maxMs: Math.max(...times), stable: texts.size === 1 && first !== undefined
                && texts.has(textOf(first)), markdownChars: first ? textOf(first).length : 0 };
        };
        const all = async (doc: vscode.TextDocument, position: vscode.Position) => {
            const times: number[] = [];
            for (let i = 0; i < 15; i++) {
                times.push((await hoverKinds(doc, position)).ms);
            }
            return { medianMs: median(times), maxMs: Math.max(...times) };
        };
        const hugeCaller = await vscode.workspace.openTextDocument(path.join(DECL, 'huge_caller.py'));
        await vscode.window.showTextDocument(hugeCaller, { preview: false });
        const hugeAt = positionOf(hugeCaller, 'print(HUGE_CONST', 'HUGE_CONST');
        await waitDefinition(hugeCaller, hugeAt);
        const hugeKinds = await hoverKinds(hugeCaller, hugeAt);
        const hugeLines = fileLines(path.join(DECL, 'huge_module.py'));
        check('very long file (5000 lines): only lines around the definition are shown',
            hugeKinds.source === 1 && hugeKinds.code.join('\n') === hugeLines.slice(2495, 2526).join('\n'), { codeLines: hugeKinds.code.length });
        await vscode.window.showTextDocument(caller, { preview: false });
        const performanceResults = {
            ownProvider: {
                shortFileConstant: await own(caller, at('print(SHORT_VALUE', 'SHORT_VALUE')),
                longFileConstant: await own(caller, constAt),
                multiLineDict: await own(caller, at('print(TOP_CONST', 'BIG_TABLE')),
                class: await own(caller, at('s = Settings', 'Settings')),
                hugeFileConstant: await own(hugeCaller, hugeAt),
                method: await own(caller, at('print(s.size', 'total')),
            },
            allProviders: {
                constantSourceShown: await all(caller, constAt),
                unsupportedLocalVariable: await all(caller, at('    print(local_var', 'local_var')),
                method: await all(caller, at('print(s.size', 'total')),
            },
        };
        results.performance = performanceResults;
        check('repeated hovers return the same result', Object.values(performanceResults.ownProvider).every(p => p.stable), performanceResults.ownProvider);
    } catch (error) {
        check('declarations test completed without error', false, String(error instanceof Error ? error.stack : error));
    } finally {
        await vscode.workspace.getConfiguration().update('workbench.colorTheme', undefined, vscode.ConfigurationTarget.Global);
        for (const key of ['showSignature', 'showDeclarations', 'showConstantSummary', 'showFilePath', 'wrapLongLines']) {
            await settings.update(key, undefined, vscode.ConfigurationTarget.Global);
        }
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        const realAfter = realState();
        if (realBefore) {
            check('real project unchanged (git status and file hashes)', JSON.stringify(realBefore) === JSON.stringify(realAfter),
                { gitBefore: realBefore.git, gitAfter: realAfter?.git });
        }
        results.checks = checks.map(c => ({ name: c.name, pass: c.pass }));
        results.failed = checks.filter(c => !c.pass);
        fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
    }
    if (checks.some(c => !c.pass)) {
        throw new Error(`declaration checks failed: ${checks.filter(c => !c.pass).map(c => c.name).join(', ')}`);
    }
}
