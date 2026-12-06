// Python 소스에서 함수 하나의 범위(위 설명 주석·데코레이터부터 본문 마지막 줄까지)를 찾는다.
// VS Code API 에 의존하지 않는 순수 함수라서 실제 소스 텍스트만으로 결과를 확인할 수 있다.

export interface FunctionRange {
    name: string;
    startLine: number; // 설명 주석 또는 데코레이터가 시작하는 줄 (없으면 defLine)
    defLine: number;   // def / async def 가 있는 줄
    endLine: number;   // 본문 마지막 줄 (포함)
}

const DEF_PATTERN = /^[ \t]*(?:async[ \t]+)?def[ \t]+([\p{L}\p{N}_]+)/u;

interface ScanState {
    quote: string | null; // 열려 있는 문자열의 따옴표 (', ", ''', """)
    depth: number;        // 열린 괄호 수
    continued: boolean;   // 줄 끝 백슬래시로 다음 줄에 이어지는지
}

interface LineInfo {
    hasCode: boolean;     // 주석·공백이 아닌 코드 글자가 있는지
    colonCodeAfter: boolean | null; // 괄호 밖 마지막 ':' 뒤에 코드가 있는지 (':' 가 없으면 null)
    commentAt?: number;   // 문자열 밖 '#' 주석이 시작하는 위치 (없으면 undefined)
}

export function indentWidth(line: string): number {
    let width = 0;
    for (const ch of line) {
        if (ch === ' ') {
            width += 1;
        } else if (ch === '\t') {
            width += 8 - (width % 8);
        } else {
            break;
        }
    }
    return width;
}

function isBlank(line: string): boolean {
    return line.trim().length === 0;
}

function isComment(line: string): boolean {
    return line.trimStart().startsWith('#');
}

// 한 줄을 읽으며 문자열·괄호·줄 이어짐 상태를 갱신한다.
function scanLine(line: string, state: ScanState): LineInfo {
    const info: LineInfo = { hasCode: false, colonCodeAfter: null };
    state.continued = false;
    let i = 0;

    while (i < line.length) {
        const ch = line[i];

        if (state.quote !== null) {
            info.hasCode = true;
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (line.startsWith(state.quote, i)) {
                i += state.quote.length;
                state.quote = null;
                continue;
            }
            i += 1;
            continue;
        }

        if (ch === '#') {
            info.commentAt = i;
            break;
        }
        if (ch === ' ' || ch === '\t' || ch === '\f') {
            i += 1;
            continue;
        }
        if (ch === '\\' && line.slice(i + 1).trim().length === 0) {
            state.continued = true;
            break;
        }

        info.hasCode = true;
        if (info.colonCodeAfter === false) {
            info.colonCodeAfter = true;
        }

        if (ch === '"' || ch === "'") {
            const triple = ch.repeat(3);
            state.quote = line.startsWith(triple, i) ? triple : ch;
            i += state.quote.length;
            continue;
        }
        if (ch === '(' || ch === '[' || ch === '{') {
            state.depth += 1;
        } else if (ch === ')' || ch === ']' || ch === '}') {
            state.depth = Math.max(0, state.depth - 1);
        } else if (ch === ':' && state.depth === 0) {
            info.colonCodeAfter = false;
        }
        i += 1;
    }

    // 한 줄 따옴표 문자열은 줄이 끝나면 닫힌 것으로 본다 (백슬래시 이어짐 제외).
    if (state.quote !== null && state.quote.length === 1 && !line.endsWith('\\')) {
        state.quote = null;
    }
    return info;
}

// def 바로 위에 붙어 있는 데코레이터와 설명 주석의 시작 줄을 찾는다. 빈 줄을 만나면 멈춘다.
function findLeadingStart(lines: string[], defLine: number, defIndent: number): number {
    let start = defLine;
    let i = defLine - 1;

    while (i >= 0 && !isBlank(lines[i])) {
        if (isComment(lines[i]) && indentWidth(lines[i]) === defIndent) {
            start = i;
            i -= 1;
            continue;
        }
        // 데코레이터 줄(여러 줄 인자 포함)인지 확인: 위쪽의 가장 가까운 '@' 줄에서 시작한 논리 줄이
        // 정확히 현재 시작 줄 바로 앞에서 끝나야 한다.
        let decorator = -1;
        for (let k = i; k >= 0 && !isBlank(lines[k]); k--) {
            if (lines[k].trimStart().startsWith('@') && indentWidth(lines[k]) === defIndent) {
                if (logicalLineEnd(lines, k) === start - 1) {
                    decorator = k;
                }
                break;
            }
        }
        if (decorator < 0) {
            break;
        }
        start = decorator;
        i = decorator - 1;
    }
    return start;
}

export function logicalLineEnd(lines: string[], from: number): number {
    const state: ScanState = { quote: null, depth: 0, continued: false };
    for (let j = from; j < lines.length; j++) {
        scanLine(lines[j], state);
        if (state.quote === null && state.depth === 0 && !state.continued) {
            return j;
        }
    }
    return lines.length - 1;
}

export function extractPythonFunction(lines: string[], defLine: number): FunctionRange | undefined {
    const match = DEF_PATTERN.exec(lines[defLine] ?? '');
    if (!match) {
        return undefined;
    }
    const defIndent = indentWidth(lines[defLine]);
    const state: ScanState = { quote: null, depth: 0, continued: false };

    let lastCodeLine = defLine;
    let inHeader = true;
    let stopLine = lines.length;

    for (let i = defLine; i < lines.length; i++) {
        const line = lines[i];
        const atLogicalStart = state.quote === null && state.depth === 0 && !state.continued;

        if (i > defLine && atLogicalStart && !isBlank(line) && !isComment(line)
            && indentWidth(line) <= defIndent) {
            stopLine = i;
            break;
        }

        const info = scanLine(line, state);
        if (info.hasCode || !atLogicalStart) {
            lastCodeLine = i;
        }

        const logicalEnd = state.quote === null && state.depth === 0 && !state.continued;
        if (inHeader && logicalEnd) {
            inHeader = false;
            // def f(): return 1 처럼 한 줄짜리 함수
            if (info.colonCodeAfter === true) {
                return {
                    name: match[1],
                    startLine: findLeadingStart(lines, defLine, defIndent),
                    defLine,
                    endLine: i,
                };
            }
        }
    }

    // 본문 끝에 붙은 들여쓴 주석은 함수에 포함하고, 다음 정의의 설명 주석(들여쓰기 얕음)은 제외한다.
    let endLine = lastCodeLine;
    for (let j = lastCodeLine + 1; j < stopLine; j++) {
        if (isComment(lines[j]) && indentWidth(lines[j]) > defIndent) {
            endLine = j;
        }
    }

    return {
        name: match[1],
        startLine: findLeadingStart(lines, defLine, defIndent),
        defLine,
        endLine,
    };
}

// 상수·변수·클래스 미리보기 범위. 선언을 해석하지 않고 줄 위치로만 정한다.
// 짧은 파일은 전체를, 긴 파일은 정의 줄 위 PREVIEW_BEFORE 줄부터 아래 PREVIEW_AFTER 줄까지 보여준다.
// 정의가 괄호·여러 줄 문자열·백슬래시로 여러 줄에 걸치면 그 끝까지는 자르지 않는다 (logicalLineEnd 재사용).
// 범위 양 끝의 빈 줄만 뺀다.
export const PREVIEW_WHOLE_FILE_LINES = 30;
export const PREVIEW_BEFORE = 5;
export const PREVIEW_AFTER = 25;

export function previewRange(lines: string[], line: number): { startLine: number, endLine: number } {
    let last = lines.length - 1;
    while (last > line && isBlank(lines[last])) {
        last -= 1;
    }
    if (last + 1 <= PREVIEW_WHOLE_FILE_LINES) {
        return { startLine: 0, endLine: last };
    }
    let startLine = Math.max(0, line - PREVIEW_BEFORE);
    let endLine = Math.min(last, Math.max(line + PREVIEW_AFTER, logicalLineEnd(lines, line)));
    while (startLine < line && isBlank(lines[startLine])) {
        startLine += 1;
    }
    while (endLine > line && isBlank(lines[endLine])) {
        endLine -= 1;
    }
    return { startLine, endLine };
}

// 상수 요약(sourceHover.showConstantSummary)용: 한 줄로 끝나는 선언을 코드와 인라인 주석으로 나눈다.
// 기존 스캐너로 문자열 안의 '#' 는 주석으로 보지 않는다. 정렬용 공백만 빼고 글자는 바꾸지 않는다.
// 괄호·여러 줄 문자열·백슬래시로 다음 줄에 이어지는 선언은 안전하게 나눌 수 없으므로 undefined.
export function splitInlineComment(line: string): { code: string, comment?: string } | undefined {
    const state: ScanState = { quote: null, depth: 0, continued: false };
    const info = scanLine(line, state);
    if (state.quote !== null || state.depth !== 0 || state.continued) {
        return undefined;
    }
    if (info.commentAt === undefined) {
        return { code: line.trimEnd() };
    }
    return { code: line.slice(0, info.commentAt).trimEnd(), comment: line.slice(info.commentAt).trimEnd() };
}
