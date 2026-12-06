// Pylance 시그니처 숨김(sourceHover.showSignature) 검증. 격리된 VS Code 창 안에서 실행된다.
// 화면 내용은 공개 명령 vscode.executeHoverProvider(모든 제공자 결과)로 확인하고, 화면은 창 캡처로 남긴다.

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SignatureFilter } from '../../src/signatureFilter';

const ROOT = path.resolve(__dirname, '../../..');
const EDITION = process.env.SOURCE_HOVER_EDITION ?? 'stable';
const RESULTS = path.join(ROOT, 'test-results', 'signature', EDITION);
const WORKSPACE = path.join(ROOT, 'test-workspace');
const APP = path.join(WORKSPACE, 'fixture/app.py');
const CASES = path.join(WORKSPACE, 'signature_cases.py');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const ms = (start: number) => Math.round((performance.now() - start) * 10) / 10;
const log = vscode.window.createOutputChannel('Source Hover Signature Test', { log: true });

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

// 줄에서 needle 이 처음 나오는 위치 (needle 안 offset 만큼 안쪽)
function positionOf(doc: vscode.TextDocument, lineStartsWith: string, needle: string, offset = 1): vscode.Position {
    for (let line = 0; line < doc.lineCount; line++) {
        const text = doc.lineAt(line).text;
        if (text.startsWith(lineStartsWith)) {
            return new vscode.Position(line, text.indexOf(needle) + offset);
        }
    }
    throw new Error(`위치 없음: ${lineStartsWith}`);
}

const textOf = (hover: vscode.Hover) => hover.contents.map(c => typeof c === 'string' ? c : c.value).join('\n');
const isPylance = (hover: vscode.Hover) => /^`{3,}python\s*\n\((function|method|variable|constant|class|module|parameter)\)/m.test(textOf(hover))
    || /<!--moduleHash:/.test(textOf(hover));
const isSource = (hover: vscode.Hover) => !isPylance(hover) && (/^`{3,}python$/m.test(textOf(hover)) || /<pre><code>/.test(textOf(hover)));

async function hoverKinds(doc: vscode.TextDocument, position: vscode.Position) {
    const started = performance.now();
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, position) ?? [];
    return { source: hovers.filter(isSource).length, pylance: hovers.filter(isPylance).length, total: hovers.length, ms: ms(started),
        pylanceText: hovers.filter(isPylance).map(h => textOf(h).replace(/\s+/g, ' ').slice(0, 60)) };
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

export async function run(): Promise<void> {
    fs.mkdirSync(RESULTS, { recursive: true });
    fs.writeFileSync(CASES, [
        'import os',
        '',
        'from fixture.database import connect',
        '',
        '',
        '# 채팅 모델에 메시지를 보내 답변 문자열을 반환',
        'def generate_answer(model, messages: list) -> str:',
        '    response = model.invoke(messages)',
        '    return response.text.strip()',
        '',
        '',
        'class Box:',
        '    """상자 클래스"""',
        '',
        '    def size(self) -> int:',
        '        return 3',
        '',
        '',
        'value = 10',
        'answer = generate_answer(None, [])',
        'print(value)',
        'box = Box()',
        'box.size()',
        'os.path.join("a", "b")',
        'connect()',
        '',
    ].join('\n'), 'utf8');

    const results: Record<string, unknown> = { edition: EDITION, vscode: vscode.version };
    const settings = vscode.workspace.getConfiguration('sourceHover');
    try {
        results.pylance = vscode.extensions.getExtension('ms-python.vscode-pylance')?.packageJSON.version;
        const app = await vscode.workspace.openTextDocument(APP);
        await vscode.window.showTextDocument(app);
        const connectAt = positionOf(app, 'connect(', 'connect');
        const waitDefinitions = async () => {
            const started = performance.now();
            for (let i = 0; i < 240; i++) {
                const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', app.uri, connectAt);
                if (defs && defs.length > 0) {
                    return ms(started);
                }
                await sleep(250);
            }
            return -1;
        };
        results.pylanceReadyMs = await waitDefinitions();
        results.firstHover = await hoverKinds(app, connectAt);

        const doc = await vscode.workspace.openTextDocument(CASES);
        await vscode.window.showTextDocument(doc, { preview: false });
        for (let i = 0; i < 40; i++) {   // 새 파일 분석 대기
            const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', doc.uri, positionOf(doc, 'answer =', 'generate_answer'));
            if (defs && defs.length > 0) {
                break;
            }
            await sleep(250);
        }

        // ---------- 1. 기본값(false): 원본 소스가 있으면 시그니처 없음 ----------
        const withSource = {
            'generate_answer (same file)': positionOf(doc, 'answer =', 'generate_answer'),
            'Box.size (method)': positionOf(doc, 'box.size', 'size'),
            'connect (other file)': positionOf(doc, 'connect(', 'connect'),
            'variable value (showDeclarations)': positionOf(doc, 'print(value)', 'value'),
            'class Box (showDeclarations)': positionOf(doc, 'box = Box()', 'Box'),
        };
        const hidden: Record<string, unknown> = {};
        for (const [name, position] of Object.entries(withSource)) {
            const kinds = await hoverKinds(doc, position);
            hidden[name] = kinds;
            check(`showSignature=false: ${name} shows source only`, kinds.source === 1 && kinds.pylance === 0, kinds);
        }
        results.hidden = hidden;
        await showAndCapture(doc, withSource['generate_answer (same file)'], 'after-generate_answer');

        // ---------- 2. 원본 소스를 못 찾는 위치: Pylance Hover 그대로 ----------
        const withoutSource = {
            'module os': positionOf(doc, 'os.path', 'os'),
            'definition name itself': positionOf(doc, 'def generate_answer', 'generate_answer'),
        };
        const fallback: Record<string, unknown> = {};
        for (const [name, position] of Object.entries(withoutSource)) {
            const kinds = await hoverKinds(doc, position);
            fallback[name] = kinds;
            check(`no source: ${name} keeps Pylance hover`, kinds.source === 0 && kinds.pylance >= 1, kinds);
        }
        results.fallback = fallback;
        await showAndCapture(doc, withoutSource['module os'], 'fallback-module');

        // ---------- 3. 설정 변경 즉시 반영 ----------
        const at = withSource['generate_answer (same file)'];
        await settings.update('showSignature', true, vscode.ConfigurationTarget.Global);
        const shown = await hoverKinds(doc, at);
        check('showSignature=true shows source and signature', shown.source === 1 && shown.pylance === 1, shown);
        await showAndCapture(doc, at, 'before-generate_answer');   // 0.1.2 와 같은 상태
        await settings.update('showSignature', undefined, vscode.ConfigurationTarget.Global);
        await settings.update('enabled', false, vscode.ConfigurationTarget.Global);
        const disabled = await hoverKinds(doc, at);
        check('enabled=false keeps Pylance hover', disabled.source === 0 && disabled.pylance === 1, disabled);
        await settings.update('enabled', undefined, vscode.ConfigurationTarget.Global);
        await settings.update('wrapLongLines', false, vscode.ConfigurationTarget.Global);
        const nowrap = await hoverKinds(doc, at);
        check('wrapLongLines=false also hides the signature', nowrap.source === 1 && nowrap.pylance === 0, nowrap);
        await settings.update('wrapLongLines', undefined, vscode.ConfigurationTarget.Global);
        results.settings = { shown, disabled, nowrap };

        // ---------- 4. Pylance 기본 기능 유지 ----------
        const completions = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider',
            doc.uri, positionOf(doc, 'box.size', 'size', 0));
        const definitions = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', doc.uri, at);
        const typeError = path.join(WORKSPACE, 'signature_type_error.py');
        fs.writeFileSync(typeError, 'def f(x: int) -> int:\n    return x\n\n\nf(undefined_name_for_test)\n', 'utf8');   // 정의되지 않은 이름은 Pylance 가 모든 검사 수준에서 보고한다
        const errorDoc = await vscode.workspace.openTextDocument(typeError);
        await vscode.window.showTextDocument(errorDoc, { preview: false });
        let diagnostics: vscode.Diagnostic[] = [];
        for (let i = 0; i < 40 && diagnostics.length === 0; i++) {
            await sleep(250);
            diagnostics = vscode.languages.getDiagnostics(errorDoc.uri);
        }
        const pylanceFeatures = {
            completionHasSize: completions?.items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'size'),
            definitionCount: definitions?.length ?? 0,
            diagnostics: diagnostics.map(d => `${d.source}: ${d.message.slice(0, 60)}`),
        };
        results.pylanceFeatures = pylanceFeatures;
        check('Pylance completion, definition and type checking still work',
            !!pylanceFeatures.completionHasSize && pylanceFeatures.definitionCount > 0 && diagnostics.some(d => /Pylance/i.test(d.source ?? '')), pylanceFeatures);

        // ---------- 5. 응답 시간 ----------
        const timing = async () => {
            const times: number[] = [];
            for (let i = 0; i < 15; i++) {
                times.push((await hoverKinds(doc, at)).ms);
            }
            times.sort((a, b) => a - b);
            return { medianMs: times[7], maxMs: times[14] };
        };
        const hiddenTiming = await timing();
        await settings.update('showSignature', true, vscode.ConfigurationTarget.Global);
        const shownTiming = await timing();
        await settings.update('showSignature', undefined, vscode.ConfigurationTarget.Global);
        const fallbackTimes: number[] = [];
        for (let i = 0; i < 15; i++) {
            fallbackTimes.push((await hoverKinds(doc, withoutSource['module os'])).ms);
        }
        fallbackTimes.sort((a, b) => a - b);
        results.timing = { allProvidersSourceHidden: hiddenTiming, allProvidersSignatureShown: shownTiming,
            allProvidersFallbackModule: { medianMs: fallbackTimes[7], maxMs: fallbackTimes[14] } };

        // ---------- 6. Pylance 언어 서버 재시작 ----------
        await vscode.commands.executeCommand('python.analysis.restartLanguageServer');
        await sleep(1000);
        results.restartReadyMs = await waitDefinitions();
        const afterRestart1 = await hoverKinds(doc, at);
        await sleep(2500);
        const afterRestart2 = await hoverKinds(doc, at);
        const afterRestart3 = await hoverKinds(doc, at);
        results.afterRestart = { afterRestart1, afterRestart2, afterRestart3 };
        check('after Pylance restart the signature is hidden again', afterRestart3.source === 1 && afterRestart3.pylance === 0, results.afterRestart);

        // ---------- 7. 해제하면 Pylance 원래 동작 복원 ----------
        // 확장이 이미 감싼 미들웨어를 별도 인스턴스로 감싸지 않는지(중복 없음), 해제 시 원래대로 돌아오는지 확인한다.
        const extra = new SignatureFilter(async () => undefined, log);
        await extra.ensure();
        const duplicate = await hoverKinds(doc, at);
        extra.dispose();
        const restored = await hoverKinds(doc, at);
        results.dispose = { extraStatus: extra.status, duplicate, restored };
        check('no double wrapping; dispose restores Pylance hover', duplicate.pylance === 0 && restored.pylance === 1, results.dispose);

        // ---------- 8. Pylance API 가 다를 때: 아무것도 감싸지 않고 Pylance Hover 그대로 ----------
        // Pylance 확장 조회만 가짜로 바꿔 새 SignatureFilter 인스턴스가 어떻게 반응하는지 본다 (실제 Pylance 는 건드리지 않음).
        const extensions = vscode.extensions as { getExtension: typeof vscode.extensions.getExtension };
        const realGetExtension = extensions.getExtension;
        const incompatible: Record<string, string> = {};
        const fakes: Record<string, unknown> = {
            'not active': { isActive: false, exports: undefined },
            'no client export': { isActive: true, exports: {} },
            'getClient returns nothing': { isActive: true, exports: { client: { getClient: async () => undefined } } },
            'client without middleware': { isActive: true, exports: { client: { getClient: async () => ({}) } } },
            'getClient throws': { isActive: true, exports: { client: { getClient: async () => { throw new Error('changed API'); } } } },
        };
        try {
            for (const [name, fake] of Object.entries(fakes)) {
                extensions.getExtension = ((id: string) => id === 'ms-python.vscode-pylance' ? fake : realGetExtension(id)) as typeof realGetExtension;
                const probe = new SignatureFilter(async () => undefined, log);
                await probe.ensure();
                incompatible[name] = probe.status;
                probe.dispose();
            }
        } catch (error) {
            incompatible.error = String(error);
        } finally {
            extensions.getExtension = realGetExtension;
        }
        // 7번에서 해제한 감싸기를 확장이 스스로 다시 설치하는지 (정의를 찾을 때 2초마다 확인)
        await sleep(2500);
        await hoverKinds(doc, at);
        await sleep(500);
        const afterIncompatible = await hoverKinds(doc, at);
        results.incompatibleApi = { statuses: incompatible, afterIncompatible };
        check('incompatible Pylance API: nothing is wrapped; the real filter re-installs itself',
            Object.values(incompatible).every(status => status !== 'installed') && Object.keys(incompatible).length === Object.keys(fakes).length
            && afterIncompatible.source === 1 && afterIncompatible.pylance === 0, results.incompatibleApi);
    } catch (error) {
        check('signature test completed without error', false, String(error instanceof Error ? error.stack : error));
    } finally {
        for (const key of ['showSignature', 'enabled', 'wrapLongLines']) {
            await settings.update(key, undefined, vscode.ConfigurationTarget.Global);
        }
        results.checks = checks.map(c => ({ name: c.name, pass: c.pass }));
        results.failed = checks.filter(c => !c.pass);
        fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
    }
    if (checks.some(c => !c.pass)) {
        throw new Error(`signature checks failed: ${checks.filter(c => !c.pass).map(c => c.name).join(', ')}`);
    }
}
