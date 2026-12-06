# Source Hover

Python 함수·메서드 이름에 마우스를 올리면, 정의된 함수의 전체 소스(위 설명 주석·데코레이터 포함)를
VS Code 기본 Hover 팝업에 그대로 보여준다. Eclipse Source Hover 와 비슷한 기능이다.

- 정의 위치는 Pylance 의 정의 탐색 결과(`vscode.executeDefinitionProvider`)를 그대로 사용한다.
- 함수 범위는 Python 전용 스캐너(`src/pythonExtractor.ts`)로 찾는다. 별도 인덱싱은 하지 않는다.
- 줄 수 제한이 없다. VS Code 는 Hover 마크다운 한 덩어리가 100,000자를 넘으면 잘라내므로,
  긴 함수는 여러 코드 블록으로 나눠 끝까지 표시한다.

## 설치 및 제거

Stable 과 Insiders 는 확장 폴더가 따로 있다. **실제로 쓰는 VS Code 의 명령**으로 설치해야 한다.
`code` 는 Stable, `code-insiders` 는 Insiders 에 설치한다.

| VS Code | 확장 폴더 | 설치 | 제거 |
|---|---|---|---|
| Stable | `%USERPROFILE%\.vscode\extensions` | `code --install-extension source-hover-0.1.1.vsix` | `code --uninstall-extension bjhm-labs.source-hover` |
| Insiders | `%USERPROFILE%\.vscode-insiders\extensions` | `code-insiders --install-extension source-hover-0.1.1.vsix` | `code-insiders --uninstall-extension bjhm-labs.source-hover` |

- 설치 확인: `code --list-extensions --show-versions` 또는 `code-insiders --list-extensions --show-versions` 에서 `bjhm-labs.source-hover@0.1.1`
- 기존 `local.source-hover`는 별도 확장이므로 함께 활성화하면 Hover가 중복될 수 있다. 필요하면 이전 확장을 비활성화한다.
- 설치·제거 후 해당 VS Code 에서 `Developer: Reload Window` 를 실행한다.
- GUI 로 설치할 때는 사용하는 VS Code 의 확장 보기 `...` 메뉴 → `Install from VSIX...`.

## 설정

- `sourceHover.enabled` (기본 true)
- `sourceHover.showFilePath` (기본 false): true이면 함수 소스 위에 정의 파일의 경로와 줄 번호를 표시한다. 설정 변경은 VS Code를 다시 시작하지 않아도 다음 Hover부터 반영된다.

이 설정은 Source Hover가 추가하는 경로만 제어한다. Pylance 등 다른 확장의 함수 시그니처나 Hover 내용은 그대로 표시될 수 있다.

측정 로그: 출력 창 `Source Hover` 의 로그 수준을 Trace 로 바꾸면 Hover 마다 정의 탐색·전체 시간을 기록한다.

## 팝업 크기 조절과 스크롤

Source Hover 는 VS Code 기본 Hover 팝업을 그대로 쓴다. 팝업 크기는 확장이 정하지 않고, VS Code 가 제공하는
마우스 크기 조절 기능으로 바꾼다 (Insiders 1.135 에서 확인).

처음 표시되는 기본 크기는 VS Code 가 정한다.

| 방향 | 기본 최대 크기 |
|---|---|
| 가로 | 편집기 너비의 66% 와 750px 중 큰 값 |
| 세로 | 편집기 높이의 1/4 과 250px 중 큰 값 |

### 크기 조절

1. 함수 이름에 마우스를 올려 팝업을 띄운다.
2. 마우스를 팝업 안으로 천천히 옮긴다. 팝업 밖으로 나가면 약 0.3초 뒤 닫힌다 (`editor.hover.hidingDelay`).
3. 팝업 테두리에 마우스를 올리면 커서가 크기 조절 모양으로 바뀌고 테두리가 파랗게 표시된다. 그 상태에서 끌어 크기를 바꾼다.
   - 팝업이 단어 **위**에 뜨면: 위쪽 테두리(높이), 오른쪽 테두리(너비)
   - 팝업이 단어 **아래**에 뜨면: 아래쪽 테두리(높이), 오른쪽 테두리(너비)
4. 너비는 오른쪽 테두리를 끌어 편집기 오른쪽 끝 가까이까지 넓힐 수 있다. 높이는 단어 위·아래의 남은 공간 끝까지 늘릴 수 있다.

- 소스에 긴 줄이 있을 때만 너비를 넓힐 수 있다. 모든 줄이 현재 폭 안에 들어오면 현재 폭이 최대 폭이다.
- 조절한 크기는 **같은 창 안에서 유지된다.** 다른 함수에 Hover 해도 조절한 크기까지 팝업이 커진다.
  내용이 그보다 짧으면 내용 크기만큼만 표시된다.

### 스크롤

- 소스가 팝업보다 길면 팝업 안에 세로 스크롤바가 생긴다. 마우스를 팝업 안에 두고 휠로 스크롤한다.
- 코드는 팝업 폭에서 자동 줄바꿈된다. 긴 줄이나 오른쪽 끝 주석은 다음 줄로 이어져 보이며, 가로 스크롤은 생기지 않는다.
  팝업을 넓히면 줄바꿈이 줄어든다.

### 제약사항

- 조절한 크기는 VS Code 메모리에만 있다. **VS Code 를 다시 시작하거나 `Developer: Reload Window` 를 실행하면 기본 크기로 초기화된다.**
  새 창도 기본 크기로 시작한다.
- 확장 API 와 사용자 설정에는 Hover 크기·줄바꿈을 지정하는 항목이 없다. 그래서 Source Hover 는 크기를 저장·복원하지 않는다.

## 개발

```
npm install
npm run compile
npm run test:stable    # Stable 과 그 확장 폴더(Pylance)로 별도 창을 띄워 실제 검증 (결과: test-results/stable/)
npm run test:insiders  # Insiders 와 그 확장 폴더로 검증 (결과: test-results/insiders/)
npm test               # = test:stable
npm run package        # VSIX 생성
```

- 테스트 창은 `.vscode-test/user-data-<종류>` 전용 사용자 데이터로 실행하므로 사용자 설정을 바꾸지 않는다.
- Windows에서는 PATH의 `code.cmd` 또는 `code-insiders.cmd`를 사용한다. 다른 환경에서는 `SOURCE_HOVER_VSCODE_STABLE` 또는 `SOURCE_HOVER_VSCODE_INSIDERS`에 실행 파일 경로를 지정한다. `SOURCE_HOVER_EXTENSIONS_DIR`로 별도의 확장 폴더를 선택할 수 있다.
- 확장은 설치본이 아니라 개발 폴더(`--extensionDevelopmentPath`)의 빌드 결과로 실행된다.
- `results.json` 의 `appName`·`vscode`·`editionMatches` 로 실제로 실행된 VS Code 종류를 확인한다.
  요청한 종류와 실제 실행된 VS Code 가 다르면 테스트가 실패한다.

## 라이선스

소스 코드와 문서는 MIT License를 따른다. Copyright (c) 2026 BJHM Labs. 자세한 내용은 [LICENSE](LICENSE)를 참고한다. 브랜드 이미지와 제품 아이콘은 MIT 적용 대상에서 제외하며 [BRAND.md](BRAND.md)에서 별도로 관리한다.
