// 2단계 API 검증: 노트북 셀의 languageId·URI·notebookType, 정의 탐색 결과, Pylance Hover 를 그대로 기록한다.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { writeNotebook } from './notebookFixture';

const ROOT = path.resolve(__dirname, '../../..');
const RESULTS = path.join(ROOT, 'test-results', 'notebook-probe');
const WORKSPACE = process.env.SOURCE_HOVER_NOTEBOOK_WORKSPACE!;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function pos(doc: vscode.TextDocument, needle: string, nth = 0, offset = 1): vscode.Position {
    const text = doc.getText();
    let at = -1;
    for (let i = 0; i <= nth; i++) {
        at = text.indexOf(needle, at + 1);
    }
    if (at < 0) { throw new Error(`없음: ${needle}`); }
    return doc.positionAt(at + offset);
}

function describe(defs: (vscode.Location | vscode.LocationLink)[] | undefined) {
    return (defs ?? []).map(d => {
        const uri = 'targetUri' in d ? d.targetUri : d.uri;
        const range = 'targetUri' in d ? (d.targetSelectionRange ?? d.targetRange) : d.range;
        return { kind: 'targetUri' in d ? 'LocationLink' : 'Location', uri: uri.toString(), scheme: uri.scheme, path: uri.path, fragment: uri.fragment,
            range: `${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`,
            targetRange: 'targetUri' in d ? `${d.targetRange.start.line}-${d.targetRange.end.line}` : undefined };
    });
}

export async function run(): Promise<void> {
    fs.mkdirSync(RESULTS, { recursive: true });
    const results: Record<string, unknown> = { vscode: vscode.version,
        pylance: vscode.extensions.getExtension('ms-python.vscode-pylance')?.packageJSON.version,
        jupyter: vscode.extensions.getExtension('ms-toolsai.jupyter')?.packageJSON.version };
    try {
        const file = writeNotebook(WORKSPACE);
        const nb = await vscode.workspace.openNotebookDocument(vscode.Uri.file(file));
        await vscode.window.showNotebookDocument(nb);
        results.sourceHoverActive = vscode.extensions.getExtension('bjhm-labs.source-hover')?.isActive;
        results.notebookType = nb.notebookType;
        results.cells = nb.getCells().map(c => ({ index: c.index, kind: c.kind, languageId: c.document.languageId, uri: c.document.uri.toString(),
            scheme: c.document.uri.scheme, version: c.document.version, inTextDocuments: vscode.workspace.textDocuments.includes(c.document),
            matchFileSelector: vscode.languages.match({ language: 'python', scheme: 'file' }, c.document),
            matchNotebookSelector: vscode.languages.match({ language: 'python', notebookType: 'jupyter-notebook' }, c.document),
            matchCellScheme: vscode.languages.match({ language: 'python', scheme: 'vscode-notebook-cell' }, c.document),
            matchLanguageOnly: vscode.languages.match({ language: 'python' }, c.document) }));
        const [c0, , c2, c3, c4] = nb.getCells().map(c => c.document);

        // Pylance 노트북 분석 준비 대기
        const started = Date.now();
        let ready = false;
        for (let i = 0; i < 240 && !ready; i++) {
            const defs = await vscode.commands.executeCommand<unknown[]>('vscode.executeDefinitionProvider', c2.uri, pos(c2, 'bm25_rank("other'));
            ready = !!defs && defs.length > 0;
            if (!ready) { await sleep(250); }
        }
        results.readyMs = ready ? Date.now() - started : -1;

        const cases: Record<string, [vscode.TextDocument, vscode.Position]> = {
            sameCell: [c0, pos(c0, 'bm25_rank("same')],
            otherCell: [c2, pos(c2, 'bm25_rank("other')],
            classOther: [c2, pos(c2, 'Ranker()')],
            method: [c2, pos(c2, 'score("x")')],
            constantOther: [c2, pos(c2, 'TOP_K,')],
            variableOther: [c2, pos(c2, 'corpus)')],
            externalFunc: [c2, pos(c2, 'helper_func(1)')],
            externalConst: [c2, pos(c2, 'HELPER_LIMIT)')],
            module: [c2, pos(c2, 'math.sqrt')],
            redefinedSame: [c3, pos(c3, 'redefined()', 2)],
            redefinedOther: [c4, pos(c4, 'redefined()')],
            fourthBm25: [c4, pos(c4, 'bm25_rank')],
            defNameItself: [c0, pos(c0, 'def bm25_rank', 0, 5)],
        };
        const out: Record<string, unknown> = {};
        for (const [name, [doc, at]] of Object.entries(cases)) {
            const t0 = performance.now();
            const defs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', doc.uri, at);
            const t1 = performance.now();
            const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, at) ?? [];
            out[name] = { defs: describe(defs), defMs: Math.round(t1 - t0),
                hovers: hovers.map(h => h.contents.map(c => typeof c === 'string' ? c : c.value).join('\n').slice(0, 160)) };
        }
        results.cases = out;
        // 정의 URI 로 셀 문서를 찾을 수 있는지
        const otherDefs = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', c2.uri, pos(c2, 'bm25_rank("other'));
        const target = otherDefs?.[0] && ('targetUri' in otherDefs[0] ? otherDefs[0].targetUri : otherDefs[0].uri);
        results.lookupByUri = target && {
            inTextDocuments: vscode.workspace.textDocuments.some(d => d.uri.toString() === target.toString()),
            sameAsCell0: target.toString() === c0.uri.toString(),
        };

        // 저장하지 않은 수정 반영
        const edit = new vscode.WorkspaceEdit();
        edit.insert(c0.uri, pos(c0, '    return sorted', 0, 0), '    # 저장 안 한 새 주석\n');
        await vscode.workspace.applyEdit(edit);
        await sleep(1500);
        const afterEdit = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', c2.uri, pos(c2, 'bm25_rank("other'));
        results.afterUnsavedEdit = { cell0Version: c0.version, dirty: nb.isDirty, defs: describe(afterEdit), hasNewComment: c0.getText().includes('저장 안 한 새 주석') };

        // Pylance 미들웨어가 노트북 셀 Hover 에도 쓰이는지 (Pylance API 로 클라이언트 확인만)
        const api = vscode.extensions.getExtension<any>('ms-python.vscode-pylance')?.exports;
        const client = await api?.client?.getClient?.();
        results.pylanceClient = { hasClient: !!client, middlewareKeys: client?.middleware ? Object.keys(client.middleware).slice(0, 40) : [],
            hasNotebookMiddleware: !!client?.middleware?.notebooks, documentSelector: JSON.stringify(client?.clientOptions?.documentSelector ?? null).slice(0, 400) };
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor').then(undefined, () => undefined);
    } catch (error) {
        results.error = String(error instanceof Error ? error.stack : error);
    } finally {
        fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
    }
}
