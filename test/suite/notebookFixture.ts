// 노트북 검증용 파일을 만든다 (실제 학습 노트북은 쓰지 않는다).
import * as fs from 'fs';
import * as path from 'path';

export const CELLS: { kind: 'code' | 'markdown', source: string, language?: string }[] = [
    // 0: 같은 셀 정의·호출, 상수
    { kind: 'code', source: [
        'import math',
        'from helper_mod import helper_func, HELPER_LIMIT',
        '',
        'TOP_K = 5        # 검색 결과 개수',
        'corpus = ["가", "나"]',
        '',
        '',
        '# BM25 점수로 문서를 정렬한다 (한글 주석)',
        'def bm25_rank(query, k=TOP_K):',
        '    """질의에 대한 BM25 순위."""',
        '    scores = [len(doc) for doc in corpus]  # 점수 계산',
        '    return sorted(scores)[:k]',
        '',
        '',
        'bm25_rank("same cell")',
    ].join('\n') },
    // 1: 마크다운
    { kind: 'markdown', source: '# 설명\n\nbm25_rank 는 마크다운 안의 글자다.' },
    // 2: 다른 셀 호출, 클래스·메서드
    { kind: 'code', source: [
        'class Ranker:',
        '    """순위 매기기 클래스"""',
        '',
        '    def score(self, text):',
        '        # 메서드 한글 주석',
        '        return len(text)',
        '',
        '',
        'r = Ranker()',
        'r.score("x")',
        'bm25_rank("other cell")',
        'print(TOP_K, corpus)',
        'helper_func(1)',
        'print(HELPER_LIMIT)',
        'math.sqrt(4)',
    ].join('\n') },
    // 3: 재정의
    { kind: 'code', source: [
        'def redefined():',
        '    return "첫 번째 정의"',
        '',
        '',
        'def redefined():',
        '    return "두 번째 정의"',
        '',
        '',
        'redefined()',
    ].join('\n') },
    // 4: 다른 셀에서 재정의된 이름 호출
    { kind: 'code', source: 'redefined()\nbm25_rank("fourth")\nRanker().score("y")\nnot_defined_anywhere()' },
    // 5: Python 이 아닌 언어 셀
    { kind: 'code', language: 'javascript', source: 'function bm25_rank() {}\nbm25_rank();' },
];

export const HELPER = [
    '"""노트북에서 import 하는 외부 모듈."""',
    '',
    'HELPER_LIMIT = 10  # 외부 상수 주석',
    '',
    '',
    '# 외부 파일 함수 (한글 주석)',
    'def helper_func(x):',
    '    """도움 함수."""',
    '    return x * 2',
    '',
].join('\n');

export function writeNotebook(dir: string, name = 'sample.ipynb'): string {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'helper_mod.py'), HELPER, 'utf8');
    const notebook = {
        cells: CELLS.map(cell => cell.kind === 'markdown'
            ? { cell_type: 'markdown', metadata: {}, source: splitKeep(cell.source) }
            : { cell_type: 'code', execution_count: null, metadata: cell.language ? { vscode: { languageId: cell.language } } : {}, outputs: [], source: splitKeep(cell.source) }),
        metadata: {
            kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
            language_info: { name: 'python' },
        },
        nbformat: 4,
        nbformat_minor: 5,
    };
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(notebook, null, 1), 'utf8');
    return file;
}

function splitKeep(text: string): string[] {
    const lines = text.split('\n');
    return lines.map((line, i) => i < lines.length - 1 ? line + '\n' : line);
}
