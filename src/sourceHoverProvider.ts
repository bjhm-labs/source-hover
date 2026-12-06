// 함수 이름 위에 마우스를 올리면 Pylance 가 찾은 정의 위치에서 함수 전체 소스를 잘라 Hover 로 보여준다.

import * as vscode from 'vscode';
import { extractPythonFunction } from './pythonExtractor';

const PYTHON_KEYWORDS = new Set([
    'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
    'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
    'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
    'self', 'cls',
]);

interface FileText {
    stamp: string;   // 열린 문서는 version, 디스크 파일은 수정 시각·크기
    lines: string[];
}

export class SourceHoverProvider implements vscode.HoverProvider {
    // 대상 파일 텍스트 캐시. 조회할 때마다 stamp 를 비교하므로 파일이 바뀌면 다시 읽는다.
    private readonly fileCache = new Map<string, FileText>();

    constructor(private readonly log: vscode.LogOutputChannel) {}

    async provideHover(document: vscode.TextDocument, position: vscode.Position,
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
            const found = extractPythonFunction(file.lines, range.start.line);
            if (!found) {
                continue;
            }
            // 파일이 막 바뀌어 정의 위치가 아직 갱신되지 않았으면 다른 함수를 잘못 보여줄 수 있으므로 건너뛴다.
            if (range.isSingleLine && !range.isEmpty
                && file.lines[range.start.line].slice(range.start.character, range.end.character) !== found.name) {
                continue;
            }

            const source = file.lines.slice(found.startLine, found.endLine + 1);
            const showFilePath = vscode.workspace.getConfiguration('sourceHover').get<boolean>('showFilePath', false);
            const hover = new vscode.Hover(buildMarkdown(uri, found.defLine, source, showFilePath), wordRange);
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
            // 열려 있는 문서는 저장하지 않은 편집 내용까지 반영한다.
            stamp = `v${open.version}`;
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

function buildMarkdown(uri: vscode.Uri, defLine: number, lines: string[], showFilePath: boolean): vscode.MarkdownString[] {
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
            markdown.appendText(`${vscode.workspace.asRelativePath(uri, false)}:${defLine + 1}`);
        }
        markdown.appendMarkdown(`\n${fence}python\n${lines.slice(start, end).join('\n')}\n${fence}\n`);
        parts.push(markdown);
        start = end;
    }
    return parts;
}
