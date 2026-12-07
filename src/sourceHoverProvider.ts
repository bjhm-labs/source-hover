// 함수 이름 위에 마우스를 올리면 Pylance 가 찾은 정의 위치에서 함수 전체 소스를 잘라 Hover 로 보여준다.
// 모듈 최상위 상수·변수·클래스는 정의 주변 원본(짧은 파일은 전체)을 그대로 보여준다.

import * as vscode from 'vscode';
import { extractPythonFunction, previewRange, splitInlineComment } from './pythonExtractor';

const PYTHON_KEYWORDS = new Set([
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
    'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
    'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
    'self', 'cls',
]);

const NEVER = new vscode.CancellationTokenSource().token;

interface FileText {
    stamp: string;   // 열린 문서는 version, 디스크 파일은 수정 시각·크기
    lines: string[];
}

export class SourceHoverProvider implements vscode.HoverProvider, vscode.Disposable {
    // 대상 파일 텍스트 캐시. 조회할 때마다 stamp 를 비교하므로 파일이 바뀌면 다시 읽는다.
    private readonly fileCache = new Map<string, FileText>();

    private readonly closeListener: vscode.Disposable;

    // onDefinitionFound: 정의를 찾았음을 등록 관리자에 알린다 (원본 소스 우선 표시용).
    constructor(private readonly log: vscode.LogOutputChannel, private readonly onDefinitionFound: () => void = () => {}) {
        // 노트북 셀은 닫히거나(노트북 종료) 삭제되면 다시 읽을 수 없으므로 캐시에서 지운다.
        this.closeListener = vscode.workspace.onDidCloseTextDocument(doc => {
            if (isNotebookCell(doc.uri)) {
                this.fileCache.delete(doc.uri.toString());
            }
        });
    }

    dispose(): void {
        this.closeListener.dispose();
        this.fileCache.clear();
    }

    // 한 번의 Hover 에서 Source Hover 표시와 Pylance 시그니처 필터가 같은 위치를 동시에 조회하므로,
    // 진행 중인 조회만 공유한다. 끝난 결과는 다시 쓰지 않는다 (대상 파일이 바뀌었을 수 있으므로).
    private inFlight: { key: string, result: Promise<vscode.Hover | undefined> } | undefined;

    async provideHover(document: vscode.TextDocument, position: vscode.Position,
        token: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
        const hover = await this.lookup(document, position);
        return token.isCancellationRequested ? undefined : hover;
    }

    // 원본 소스 Hover 를 찾는다. 같은 문서 버전·위치·설정의 조회가 진행 중이면 그 결과를 함께 기다린다.
    lookup(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
        const config = vscode.workspace.getConfiguration('sourceHover');
        const options = ['enabled', 'showDeclarations', 'showConstantSummary', 'showFilePath', 'wrapLongLines'].map(name => String(config.get(name))).join(',');
        const key = `${document.uri.toString()}#${document.version}#${position.line}:${position.character}#${options}`;
        if (this.inFlight && this.inFlight.key === key) {
            return this.inFlight.result;
        }
        const entry = { key, result: this.compute(document, position, NEVER).catch(() => undefined) };
        this.inFlight = entry;
        void entry.result.finally(() => {
            if (this.inFlight === entry) {
                this.inFlight = undefined;
            }
        });
        return entry.result;
    }

    private async compute(document: vscode.TextDocument, position: vscode.Position,
        token: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
        if (!vscode.workspace.getConfiguration('sourceHover').get<boolean>('enabled', true)) {
            return undefined;
        }
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) {
            return undefined;
        }
        const word = document.getText(wordRange);
        if (PYTHON_KEYWORDS.has(word) || /^\d/.test(word) || isInComment(document.lineAt(position.line).text, wordRange.start.character)) {
            return undefined;
        }

        const started = performance.now();
        const definitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
            'vscode.executeDefinitionProvider', document.uri, position);
        const definedAt = performance.now();
        if (token.isCancellationRequested || !definitions || definitions.length === 0) {
            return undefined;
        }
        this.onDefinitionFound();
        // 노트북은 같은 이름을 여러 셀에서 다시 정의하는 일이 많다. 정의가 여럿이면 어느 것이 쓰이는지 알 수 없으므로
        // 임의로 고르지 않고 Pylance Hover 에 맡긴다.
        if (definitions.length > 1 && definitions.some(d => isNotebookCell('targetUri' in d ? d.targetUri : d.uri))) {
            return undefined;
        }

        for (const definition of definitions) {
            const uri = 'targetUri' in definition ? definition.targetUri : definition.uri;
            const range = 'targetUri' in definition
                ? (definition.targetSelectionRange ?? definition.targetRange)
                : definition.range;

            // 정의 자신 위에 올린 경우는 표시하지 않는다.
            if (uri.toString() === document.uri.toString() && range.contains(position)) {
                return undefined;
            }

            const file = await this.readFile(uri);
            if (token.isCancellationRequested) {
                return undefined;
            }
            if (!file) {
                continue;
            }
            let found = extractPythonFunction(file.lines, range.start.line);
            // 파일이 막 바뀌어 정의 위치가 아직 갱신되지 않았으면 다른 함수를 잘못 보여줄 수 있으므로 건너뛴다.
            if (found && range.isSingleLine && !range.isEmpty
                && file.lines[range.start.line].slice(range.start.character, range.end.character) !== found.name) {
                continue;
            }
            // 함수가 아니면 모듈 최상위 상수·변수·클래스의 정의 주변 원본을 보여준다.
            let summary: string[] | undefined;
            if (!found && definitions.length === 1 && isModuleLevelDeclaration(uri, range, file.lines, word)) {
                found = { name: word, defLine: range.start.line, ...previewRange(file.lines, range.start.line) };
                summary = constantSummary(file.lines[range.start.line], word);
            }
            if (!found) {
                continue;
            }

            const source = file.lines.slice(found.startLine, found.endLine + 1);
            const config = vscode.workspace.getConfiguration('sourceHover');
            const showFilePath = config.get<boolean>('showFilePath', false);
            const wrapLongLines = config.get<boolean>('wrapLongLines', true);
            const parts = buildMarkdown(uri, found.defLine, source, showFilePath, wrapLongLines);
            if (summary) {
                parts.unshift(fencedPython(summary));
            }
            const hover = new vscode.Hover(parts, wordRange);
            this.log.trace(`${found.name}: definition ${(definedAt - started).toFixed(1)}ms, `
                + `total ${(performance.now() - started).toFixed(1)}ms, lines ${found.endLine - found.startLine + 1}`);
            return hover;
        }
        return undefined;
    }

    private async readFile(uri: vscode.Uri): Promise<FileText | undefined> {
        const key = uri.toString();
        const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === key);
        let stamp: string;

        if (open) {
            // 열려 있는 문서는 저장하지 않은 편집 내용까지 반영한다. 노트북 셀도 여기서 셀 문서 그대로 읽는다.
            stamp = `v${open.version}`;
        } else if (isNotebookCell(uri)) {
            return undefined;   // 열려 있지 않은 노트북 셀은 읽지 않는다 (노트북 JSON 은 해석하지 않음)
        } else {
            try {
                const stat = await vscode.workspace.fs.stat(uri);
                stamp = `f${stat.mtime}:${stat.size}`;
            } catch {
                return undefined;
            }
        }

        const cached = this.fileCache.get(key);
        if (cached && cached.stamp === stamp) {
            return cached;
        }

        let text: string;
        if (open) {
            text = open.getText();
        } else {
            // openTextDocument 를 쓰지 않아 Pylance 에 파일 열림 알림이 가지 않는다.
            const bytes = await vscode.workspace.fs.readFile(uri);
            text = new TextDecoder('utf-8').decode(bytes);
            if (text.charCodeAt(0) === 0xfeff) {
                text = text.slice(1);
            }
        }
        const file = { stamp, lines: text.split(/\r?\n/) };
        this.fileCache.set(key, file);
        return file;
    }
}

// 상수·변수·클래스 미리보기 대상 (sourceHover.showDeclarations): 선언을 해석하지 않고 정의 위치만 본다.
// - 정의 이름이 줄 맨 앞에 있으면 모듈 최상위 대입(상수·변수)이고, 'class' 로 시작하는 줄이면 최상위 클래스다.
//   지역 변수·매개변수·self 속성·클래스 변수·반복문 변수·import 는 이름이 줄 맨 앞에 오지 않으므로 제외된다.
// - 정의 위치의 글자가 Hover 한 이름과 같아야 한다 (파일이 막 바뀐 경우나 별칭 import 는 제외).
// - 타입 스텁(.pyi)은 원본이 아니므로 제외한다.
// - 노트북 셀의 정의는 그 셀 하나를 파일처럼 보고 미리보기 범위를 정한다 (셀들을 합치지 않는다).
function isModuleLevelDeclaration(uri: vscode.Uri, range: vscode.Range, lines: string[], word: string): boolean {
    const text = lines[range.start.line] ?? '';
    return vscode.workspace.getConfiguration('sourceHover').get<boolean>('showDeclarations', true)
        && (uri.path.endsWith('.py') || isNotebookCell(uri))
        && range.isSingleLine
        && text.slice(range.start.character, range.end.character) === word
        && (range.start.character === 0 || /^class[ \t]/.test(text));
}

// 상수 요약 (sourceHover.showConstantSummary): 대문자·밑줄 이름의 모듈 최상위 선언이 한 줄로 끝나면
// 그 선언과 인라인 주석을 원본 위에 두 줄로 따로 보여준다 (정렬용 공백만 뺌). 클래스와 여러 줄 선언은 제외한다.
const CONSTANT_NAME = /^_*[A-Z][A-Z0-9_]*$/;

function constantSummary(line: string, word: string): string[] | undefined {
    const config = vscode.workspace.getConfiguration('sourceHover');
    if (!config.get<boolean>('showConstantSummary', true) || !CONSTANT_NAME.test(word) || !line.startsWith(word)) {
        return undefined;
    }
    const split = splitInlineComment(line);
    return split && (split.comment ? [split.code, split.comment] : [split.code]);
}

// 문법 강조된 펜스 코드 블록 하나 (소스 안의 백틱 묶음보다 긴 펜스 사용)
function fencedPython(lines: string[]): vscode.MarkdownString {
    const longestTicks = Math.max(0, ...lines.flatMap(line => line.match(/`+/g) ?? []).map(ticks => ticks.length));
    const fence = '`'.repeat(Math.max(3, longestTicks + 1));
    return new vscode.MarkdownString(`\n${fence}python\n${lines.join('\n')}\n${fence}\n`);
}

// 단어 앞쪽에 문자열 밖의 '#' 가 있으면 주석 안이다.
function isInComment(line: string, column: number): boolean {
    let quote: string | null = null;
    for (let i = 0; i < column; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === '\\') {
                i += 1;
            } else if (ch === quote) {
                quote = null;
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (ch === '#') {
            return true;
        }
    }
    return false;
}

// VS Code 는 MarkdownString 하나가 100,000자를 넘으면 뒤를 잘라 '…' 로 표시한다.
// 생략 없이 끝까지 보이도록 소스를 줄 단위로 나눠 여러 코드 블록으로 이어 붙인다.
const CHUNK_LIMIT = 90_000;

// wrapLongLines 가 true 이면 문법 강조된 펜스 코드 블록(VS Code 가 white-space: pre-wrap 으로 줄을 접음)으로,
// false 이면 HTML <pre> 블록(줄을 접지 않고 가로 스크롤, 문법 강조 없음)으로 보여준다.
// 어느 쪽이든 소스 글자는 바꾸지 않는다. <pre> 에서는 HTML 특수 문자만 이스케이프하며 화면·복사 글자는 원본과 같다.
function buildMarkdown(uri: vscode.Uri, defLine: number, source: string[], showFilePath: boolean, wrapLongLines: boolean): vscode.MarkdownString[] {
    const lines = wrapLongLines ? source : source.map(escapeHtml);
    // 소스 안의 백틱 묶음보다 긴 펜스를 써서 코드 블록이 중간에 닫히지 않게 한다.
    const longestTicks = Math.max(0, ...lines.flatMap(line => line.match(/`+/g) ?? []).map(ticks => ticks.length));
    const fence = '`'.repeat(Math.max(3, longestTicks + 1));

    const parts: vscode.MarkdownString[] = [];
    let start = 0;
    while (start < lines.length) {
        let end = start;
        let size = 0;
        let lastBlank = -1;
        while (end < lines.length && (end === start || size + lines[end].length + 1 <= CHUNK_LIMIT)) {
            size += lines[end].length + 1;
            if (lines[end].trim() === '' && end > start) {
                lastBlank = end;
            }
            end += 1;
        }
        // 문자열 중간에서 나뉘어 문법 강조가 어긋나지 않도록 가능하면 빈 줄에서 나눈다.
        if (end < lines.length && lastBlank > start) {
            end = lastBlank;
        }
        const markdown = new vscode.MarkdownString();
        if (start === 0 && showFilePath) {
            markdown.appendText(locationLabel(uri, defLine));
        }
        if (wrapLongLines) {
            markdown.appendMarkdown(`\n${fence}python\n${lines.slice(start, end).join('\n')}\n${fence}\n`);
        } else {
            markdown.supportHtml = true;
            markdown.appendMarkdown(`\n\n<pre><code>${lines.slice(start, end).join('\n')}</code></pre>\n`);
        }
        parts.push(markdown);
        start = end;
    }
    return parts;
}

// Jupyter Notebook 코드 셀 (vscode-notebook-cell 스킴)
function isNotebookCell(uri: vscode.Uri): boolean {
    return uri.scheme === 'vscode-notebook-cell';
}

// 파일 경로 표시(sourceHover.showFilePath): 파일은 '경로:줄', 노트북 셀은 '노트북 경로, 셀 번호:셀 안 줄'
function locationLabel(uri: vscode.Uri, defLine: number): string {
    if (isNotebookCell(uri)) {
        for (const notebook of vscode.workspace.notebookDocuments) {
            const cell = notebook.getCells().find(c => c.document.uri.toString() === uri.toString());
            if (cell) {
                return `${vscode.workspace.asRelativePath(notebook.uri, false)}, cell ${cell.index + 1}:${defLine + 1}`;
            }
        }
    }
    return `${vscode.workspace.asRelativePath(uri, false)}:${defLine + 1}`;
}

// HTML 문자 참조로 바꿀 뿐 화면·복사 글자는 원본과 같다.
// 탭은 Markdown 처리 과정에서 공백으로 바뀌므로 문자 참조(&#9;)로 넘겨 실제 탭 문자로 그려지게 한다.
function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\t/g, '&#9;');
}
