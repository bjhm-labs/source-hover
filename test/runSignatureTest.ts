// 설치된 VS Code 와 사용자의 실제 확장(Pylance 포함)으로 별도 창을 띄워 검증을 실행한다.
// 원본 프로젝트는 읽기만 하고, 수정 검증은 test-workspace 의 복사본에서만 한다.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { runTests } from '@vscode/test-electron';

const ROOT = path.resolve(__dirname, '../..');
const WORKSPACE = path.join(ROOT, 'test-workspace');
// 선택: declarations 검증에서 SOURCE_HOVER_REAL_PROJECT 로 지정한 실제 프로젝트를 두 번째 폴더로 열어 읽기만 한다 (수정하지 않는다).
const REAL_PROJECT = process.env.SOURCE_HOVER_REAL_PROJECT ?? '';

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

    write(path.join(ROOT, 'out/test.code-workspace'), JSON.stringify({
        folders: [{ path: WORKSPACE }],
    }, null, 2));
    write(path.join(ROOT, 'out/test-declarations.code-workspace'), JSON.stringify({
        folders: [{ path: WORKSPACE }, ...(REAL_PROJECT && fs.existsSync(REAL_PROJECT) ? [{ path: REAL_PROJECT }] : [])],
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

async function main(): Promise<void> {
    const edition = (process.argv[2] ?? 'stable') as Edition;
    const suite = process.argv[3] === 'declarations' ? 'declarations' : 'signature';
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

    // 테스트 창은 사용자 프로필과 분리된 전용 user-data 를 쓴다 (종류별로 따로 둔다).
    const userData = path.join(ROOT, `.vscode-test/user-data-${suite === 'signature' ? 'sig' : 'decl'}-${edition}`);
    write(path.join(userData, 'User/settings.json'), JSON.stringify({
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'window.restoreWindows': 'none',
        'workbench.startupEditor': 'none',
        'extensions.autoUpdate': false,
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
        extensionTestsPath: path.join(ROOT, `out/test/suite/${suite}.js`),
        extensionTestsEnv: { SOURCE_HOVER_EDITION: edition, SOURCE_HOVER_REAL_PROJECT: REAL_PROJECT,
            SOURCE_HOVER_REAL_USAGE_FILE: process.env.SOURCE_HOVER_REAL_USAGE_FILE ?? '', SOURCE_HOVER_REAL_NAME: process.env.SOURCE_HOVER_REAL_NAME ?? '' },
        launchArgs: [
            path.join(ROOT, suite === 'signature' ? 'out/test.code-workspace' : 'out/test-declarations.code-workspace'),
            '--user-data-dir', userData,
            '--extensions-dir', process.env.SOURCE_HOVER_EXTENSIONS_DIR ?? target.extensionsDir,
            '--new-window',
        ],
    });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
