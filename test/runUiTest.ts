// 설치된 VS Code 와 사용자의 실제 확장(Pylance 포함)으로 별도 창을 띄워 검증을 실행한다.
// 원본 프로젝트는 읽기만 하고, 수정 검증은 test-workspace 의 복사본에서만 한다.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { runTests } from '@vscode/test-electron';

const ROOT = path.resolve(__dirname, '../..');
const WORKSPACE = path.join(ROOT, 'test-workspace');

function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf-8');
}

function prepareWorkspace(): void {
    fs.mkdirSync(WORKSPACE, { recursive: true });

    // 최신 내용 반영 검증용 복사본 (원본은 수정하지 않는다)
    const copy = path.join(WORKSPACE, 'fixture');
    fs.mkdirSync(copy, { recursive: true });
    for (const name of ['app.py', 'database.py']) {
        fs.copyFileSync(path.join(ROOT, 'test/fixtures', name), path.join(copy, name));
    }

    // 긴 함수 측정용
    const sizes = [100, 500, 1000, 3000];
    const parts: string[] = ['"""긴 함수 Hover 측정용."""', ''];
    for (const size of sizes) {
        parts.push('', '', '# ====', `# ${size}줄 함수`, '# ====', `def long_${size}(value):`);
        parts.push(`    """${size}줄 함수의 docstring."""`);
        for (let i = 3; i < size; i++) {
            parts.push(i % 10 === 0 ? '' : `    value = value + ${i}  # 한글 주석 ${i}번째 줄`);
        }
        parts.push(`    return value  # LAST_LINE_${size}`);
    }
    write(path.join(WORKSPACE, 'long_funcs.py'), parts.join('\n') + '\n');
    write(path.join(WORKSPACE, 'long_caller.py'),
        'from long_funcs import ' + sizes.map(s => `long_${s}`).join(', ') + '\n\n'
        + sizes.map(s => `long_${s}(1)`).join('\n') + '\n');

    fs.copyFileSync(path.join(ROOT, 'test/fixtures/edge_cases.py'), path.join(WORKSPACE, 'edge_cases.py'));
    fs.copyFileSync(path.join(ROOT, 'test/fixtures/edge_caller.py'), path.join(WORKSPACE, 'edge_caller.py'));
    for (const name of ['decl_config.py', 'decl_long.py', 'decl_caller.py']) {   // 상수·클래스 미리보기 복사 검증용
        fs.copyFileSync(path.join(ROOT, 'test/fixtures', name), path.join(WORKSPACE, name));
    }

    write(path.join(ROOT, 'out/test.code-workspace'), JSON.stringify({
        folders: [{ path: WORKSPACE }],
    }, null, 2));
}

// 검증할 VS Code 종류. 실행 파일과 사용자 확장 폴더(Pylance 등)가 서로 다르다.
const EDITIONS = {
    stable: {
        executable: process.env.SOURCE_HOVER_VSCODE_STABLE,
        extensionsDir: path.join(os.homedir(), '.vscode/extensions'),
    },
    insiders: {
        executable: process.env.SOURCE_HOVER_VSCODE_INSIDERS,
        extensionsDir: path.join(os.homedir(), '.vscode-insiders/extensions'),
    },
};
type Edition = keyof typeof EDITIONS;
const CDP_PORT = 9339;

async function main(): Promise<void> {
    const edition = (process.argv[2] ?? 'stable') as Edition;
    if (!(edition in EDITIONS)) {
        throw new Error(`알 수 없는 VS Code 종류: ${edition} (stable 또는 insiders)`);
    }
    const target = EDITIONS[edition];
    let executable = target.executable;
    if (!executable && process.platform === 'win32') {
        const cli = execFileSync('where.exe', [edition === 'stable' ? 'code.cmd' : 'code-insiders.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0];
        executable = path.resolve(path.dirname(cli), '..', edition === 'stable' ? 'Code.exe' : 'Code - Insiders.exe');
    }
    if (!executable || !fs.existsSync(executable)) {
        throw new Error(`Set SOURCE_HOVER_VSCODE_${edition.toUpperCase()} to the ${edition} executable path.`);
    }
    console.log(`[source-hover test] edition=${edition} executable=${executable}`);

    prepareWorkspace();
    prepareWide();

    // 테스트 창은 사용자 프로필과 분리된 전용 user-data 를 쓴다 (종류별로 따로 둔다).
    const userData = path.join(ROOT, `.vscode-test/user-data-ui-${edition}`);
    write(path.join(userData, 'User/settings.json'), JSON.stringify({
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'window.restoreWindows': 'none',
        'workbench.startupEditor': 'none',
        'extensions.autoUpdate': false,
        'sourceHover.showSourceFirst': process.env.SOURCE_HOVER_SOURCE_FIRST !== 'false',
    }, null, 2));

    // VS Code 터미널에서 실행할 때 상속되는 변수 때문에 Code.exe 가 Node 로 동작하지 않게 한다.
    for (const key of Object.keys(process.env)) {
        if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) {
            delete process.env[key];
        }
    }

    await runTests({
        vscodeExecutablePath: executable,
        extensionDevelopmentPath: ROOT,
        extensionTestsPath: path.join(ROOT, 'out/test/suite/ui.js'),
        extensionTestsEnv: { SOURCE_HOVER_CDP_PORT: String(CDP_PORT), SOURCE_HOVER_EDITION: edition + (process.env.SOURCE_HOVER_SOURCE_FIRST === 'false' ? '-baseline' : '') },
        launchArgs: [
            path.join(ROOT, 'out/test.code-workspace'),
            '--user-data-dir', userData,
            '--extensions-dir', process.env.SOURCE_HOVER_EXTENSIONS_DIR ?? target.extensionsDir,
            '--new-window',
            // 테스트 전용: 격리된 테스트 창의 화면 DOM 을 읽기 위한 디버그 포트 (사용자 VS Code 에는 쓰지 않는다)
            '--remote-debugging-port=' + CDP_PORT,
        ],
    });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});

// 가로로 긴 줄과 한글 주석, HTML 특수 문자가 섞인 함수 (줄바꿈·복사 검증용)
function prepareWide(): void {
    const long = 'first_argument_value, second_argument_value, third_argument_value, fourth_argument_value, fifth_argument_value';
    write(path.join(WORKSPACE, 'wide_funcs.py'), [
        'def wide_function(first_argument_value, second_argument_value, third_argument_value, fourth_argument_value, fifth_argument_value):',
        '    """가로로 아주 긴 줄이 있는 함수. 줄바꿈 없이 가로 스크롤되는지 확인한다."""',
        `    result = combine(${long}, ${long})  # 한글 주석: 이 줄은 일부러 아주 길게 작성해서 Hover 의 가로 폭을 넘도록 만든 줄입니다`,
        '    if result:',
        '        # 들여쓰기 유지 확인용 한글 주석입니다. 이 주석도 상당히 길게 작성하여 화면 폭을 넘어가도록 했습니다 확인용 문장',
        '        return result',
        '    return None',
        '',
        '',
        'def combine(*values):',
        '    return values',
        '',
        '',
        'def html_chars(a, b):',
        '    """<pre> 와 & 기호가 들어간 docstring </pre>"""',
        '    if a < b and b > 0 and a & 1:',
        '        return "</pre><b>&amp;</b>"  # 한글 <태그> & 기호',
        '    pass_value = f\'{a}``\'  # 백틱',
        '    return pass_value',
        '',
        '',
        'wide_function(1, 2, 3, 4, 5)',
        'html_chars(1, 2)',
        '',
    ].join('\n'));
}
