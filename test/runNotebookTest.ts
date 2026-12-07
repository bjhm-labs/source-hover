// Jupyter Notebook 검증. 설치된 VS Code 와 사용자의 실제 확장(Pylance, Jupyter 포함)으로 별도 창을 띄운다.
// 노트북은 test-workspace 에 새로 만든 파일만 쓰며, 셀을 실행하거나 커널을 시작하지 않는다.
// 사용: node out/test/runNotebookTest.js stable [probe|notebook]

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { runTests } from '@vscode/test-electron';

const ROOT = path.resolve(__dirname, '../..');
const WORKSPACE = path.join(ROOT, 'test-workspace', 'notebook');
const CDP_PORT = 9341;

function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf-8');
}

async function main(): Promise<void> {
    const edition = process.argv[2] ?? 'stable';
    const suite = process.argv[3] === 'probe' ? 'notebookProbe' : 'notebook';
    if (edition !== 'stable') {
        throw new Error('노트북 검증은 stable 만 지원한다');
    }
    let executable = process.env.SOURCE_HOVER_VSCODE_STABLE;
    if (!executable && process.platform === 'win32') {
        const cli = execFileSync('where.exe', ['code.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0];
        executable = path.resolve(path.dirname(cli), '..', 'Code.exe');
    }
    if (!executable || !fs.existsSync(executable)) {
        throw new Error('Set SOURCE_HOVER_VSCODE_STABLE to the stable executable path.');
    }
    fs.rmSync(WORKSPACE, { recursive: true, force: true });
    fs.mkdirSync(WORKSPACE, { recursive: true });
    write(path.join(ROOT, 'out/test-notebook.code-workspace'), JSON.stringify({ folders: [{ path: WORKSPACE }] }, null, 2));

    const userData = path.join(ROOT, `.vscode-test/user-data-nb-${edition}`);
    write(path.join(userData, 'User/settings.json'), JSON.stringify({
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'window.restoreWindows': 'none',
        'workbench.startupEditor': 'none',
        'extensions.autoUpdate': false,
        'workbench.colorTheme': process.env.SOURCE_HOVER_THEME ?? 'Default Dark Modern',
    }, null, 2));

    for (const key of Object.keys(process.env)) {
        if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) {
            delete process.env[key];
        }
    }

    await runTests({
        vscodeExecutablePath: executable,
        extensionDevelopmentPath: ROOT,
        extensionTestsPath: path.join(ROOT, `out/test/suite/${suite}.js`),
        extensionTestsEnv: { SOURCE_HOVER_EDITION: edition, SOURCE_HOVER_CDP_PORT: String(CDP_PORT),
            SOURCE_HOVER_NOTEBOOK_WORKSPACE: WORKSPACE, SOURCE_HOVER_THEME: process.env.SOURCE_HOVER_THEME ?? '' },
        launchArgs: [
            path.join(ROOT, 'out/test-notebook.code-workspace'),
            '--user-data-dir', userData,
            '--extensions-dir', process.env.SOURCE_HOVER_EXTENSIONS_DIR ?? path.join(os.homedir(), '.vscode/extensions'),
            '--new-window',
            '--remote-debugging-port=' + CDP_PORT,
        ],
    });
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
