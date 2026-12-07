# Source Hover

Python 함수·메서드 이름에 마우스를 올리면, 정의된 함수의 전체 소스(위 설명 주석·데코레이터 포함)를
VS Code 기본 Hover 팝업에 그대로 보여준다. 모듈 최상위 클래스·상수·변수는 정의 위치 주변의 원본 소스를
그대로 보여준다(30줄 이하 파일은 전체). 대문자 이름 상수는 원본 위에 선언문과 인라인 주석을 따로 요약해 보여준다. Eclipse Source Hover 와 비슷한 기능이다.

현재 Python 언어만 지원하며, 일반 Python 파일(.py)과 Jupyter Notebook(.ipynb)의 Python 코드 셀을 지원합니다.

- 정의 위치는 Pylance 의 정의 탐색 결과(`vscode.executeDefinitionProvider`)를 그대로 사용한다.
- 함수 범위는 Python 전용 스캐너(`src/pythonExtractor.ts`)로 찾는다. 상수·변수·클래스는 선언을 해석하지 않고 줄 위치로만 범위를 정한다. 별도 인덱싱은 하지 않는다.
- 줄 수 제한이 없다. VS Code 는 Hover 마크다운 한 덩어리가 100,000자를 넘으면 잘라내므로,
  긴 함수는 여러 코드 블록으로 나눠 끝까지 표시한다.

## 설치 및 제거

Stable 과 Insiders 는 확장 폴더가 따로 있다. **실제로 쓰는 VS Code 의 명령**으로 설치해야 한다.
`code` 는 Stable, `code-insiders` 는 Insiders 에 설치한다.

| VS Code | 확장 폴더 | 설치 | 제거 |
|---|---|---|---|
| Stable | `%USERPROFILE%\.vscode\extensions` | `code --install-extension source-hover-0.1.4.vsix` | `code --uninstall-extension bjhm-labs.source-hover` |
| Insiders | `%USERPROFILE%\.vscode-insiders\extensions` | `code-insiders --install-extension source-hover-0.1.4.vsix` | `code-insiders --uninstall-extension bjhm-labs.source-hover` |

- 설치 확인: `code --list-extensions --show-versions` 또는 `code-insiders --list-extensions --show-versions` 에서 `bjhm-labs.source-hover@0.1.4`
- 기존 `local.source-hover`는 별도 확장이므로 함께 활성화하면 Hover가 중복될 수 있다. 필요하면 이전 확장을 비활성화한다.
- 설치·제거 후 해당 VS Code 에서 `Developer: Reload Window` 를 실행한다.
- GUI 로 설치할 때는 사용하는 VS Code 의 확장 보기 `...` 메뉴 → `Install from VSIX...`.

## Jupyter Notebook

Jupyter Notebook(`.ipynb`)의 Python 코드 셀에서 이름에 마우스를 올리면, 같은 셀·같은 노트북의 다른 셀·import 한 외부 `.py` 파일에 정의된 함수, 메서드, 클래스, 상수, 변수의 원본 소스를 보여준다. 상수 요약, 한글 주석, 구문 강조, 가로 스크롤 모드도 일반 Python 파일과 같다.

- 정의 위치는 일반 파일과 같은 정의 탐색 결과를 쓰고, 정의가 있는 셀 문서에서 원본을 바로 읽는다. 노트북 파일(JSON)을 해석하거나 셀들을 하나로 합치지 않는다.
- 상수·변수·클래스 미리보기는 정의가 있는 셀 하나를 기준으로 한다.
- 저장하지 않은 셀 수정 내용이 바로 반영되며, 셀 추가·이동·삭제에도 대응한다. 마크다운 셀과 Python 이외 언어 셀은 대상이 아니다.
- Pylance 시그니처 숨김(`sourceHover.showSignature`)도 원본을 보여줄 때만 똑같이 적용된다.
- `sourceHover.showFilePath`가 true이면 노트북 정의 위치를 `노트북.ipynb, cell 셀번호:줄` 형식으로 표시한다.

제약:

- 노트북 Hover에서 Ctrl+C를 누르면 VS Code가 셀 복사로 처리하여, Hover에서 선택한 글자 대신 셀 전체가 복사될 수 있다. VS Code 기본 Hover 복사 버튼도 노트북에서는 원본 들여쓰기를 보존하지 못할 수 있다. 일반 Python 파일(.py)의 기존 복사 기능은 그대로다.
- 같은 이름이 여러 셀에서 재정의되어 정의 위치가 모호하면 원본을 표시하지 않고 기존 Pylance Hover로 폴백한다.
- 셀에 작성된 코드를 보여줄 뿐, 실제 커널의 실행 상태나 셀 실행 순서는 추적하지 않는다.
- 기존 VS Code Hover 크기 및 렌더링 제약은 그대로다.

## 설정

- `sourceHover.enabled` (기본 true)
- `sourceHover.showDeclarations` (기본 true, 실험 기능): 함수·메서드 외에 모듈 최상위 상수, 변수, 클래스에 마우스를 올리면 정의 이동(Go to Definition) 위치 주변의 원본 소스를 보여준다. 30줄 이하 파일은 전체를, 긴 파일은 정의 위 5줄부터 아래 25줄까지 보여주며 여러 줄 정의는 끝까지 포함한다. 원본 줄을 그대로 보여주며 팝업을 정의 위치로 자동 스크롤하지는 못한다. 지역 변수, 매개변수, 반복문 변수, 속성, 클래스 변수, 별칭 import, 정의가 여러 곳인 이름, `.pyi` 타입 스텁은 기존 Pylance Hover가 표시된다. false이면 함수와 메서드만 표시한다.
- `sourceHover.showConstantSummary` (기본 true): 설정 파일처럼 상수가 여러 개 모여 있고 주석이 오른쪽에 정렬된 경우에도 대상 상수의 의미를 바로 볼 수 있도록, 모듈 최상위 상수(예: `SEARCH_TOP_K`)에 마우스를 올리면 원본 미리보기 위에 선언문과 인라인 주석을 두 줄로 따로 보여준다(예: `SEARCH_TOP_K = 10` 아래에 `# BM25·벡터 검색 …`). 구문 강조되며 긴 주석은 자동 줄바꿈된다. 이 영역에서만 정렬용 공백을 빼며 아래 원본은 그대로다. 요약과 원본은 서로 다른 블록이라 따로 복사된다. `showDeclarations`가 false이면 표시하지 않는다. 제약: 상수 여부는 Python 대문자·밑줄 명명 규칙(`UPPER_CASE`)으로만 판단한다. 여러 줄 선언에는 요약이 없다. 선언 위나 별도 줄에 작성된 주석은 요약 대상이 아니다(같은 줄의 인라인 주석만). 클래스, 함수, 일반 변수에는 표시하지 않는다.
- `sourceHover.showFilePath` (기본 false): true이면 함수 소스 위에 정의 파일의 경로와 줄 번호를 표시한다. 설정 변경은 VS Code를 다시 시작하지 않아도 다음 Hover부터 반영된다.
- `sourceHover.showSourceFirst` (기본 true): 원본 소스를 다른 Hover 내용보다 위에 표시하도록 우선한다. VS Code는 Provider 순서를 보장하지 않으며 Pylance 재시작 직후에는 시그니처가 먼저 보일 수 있다. 순서는 이후 복구될 수 있다. 끄는 설정을 완전히 적용하려면 창을 새로고침한다.
- `sourceHover.showSignature` (기본 false, 실험 기능): Source Hover가 원본 소스(함수, 또는 상수·변수·클래스 미리보기)를 보여줄 때는 Pylance의 축약 Hover(예: `(function) def name(...)`, `(constant) NAME: int`)를 생략한다. Source Hover가 원본을 보여주지 않는 위치(지원하지 않는 이름, 모듈, 정의 자신)에서는 Pylance Hover가 그대로 표시된다. true이면 둘 다 표시한다. Pylance가 확장 API로 제공하는 언어 클라이언트를 사용하며, 이를 제공하지 않는 Pylance 버전에서는 기존처럼 시그니처가 함께 표시된다. Pylance 재시작 직후 첫 Hover에는 시그니처가 보일 수 있다.
- `sourceHover.wrapLongLines` (기본 true): 긴 줄을 자동 줄바꿈하고 Python 구문을 강조한다. false이면 줄바꿈 없이 가로 스크롤을 제공하지만 구문 강조는 없다. 팝업 안으로 마우스를 옮겨 가로 스크롤바를 사용한다.

줄바꿈 해제 모드에서 HTML 특수 문자는 안전하게 이스케이프하여 표시하며 복사 시 탭을 포함한 원래 문자를 유지한다. 구문 강조 모드에서는 VS Code가 복사한 탭을 공백 4개로 바꿀 수 있다. 긴 소스는 여러 블록으로 나뉠 수 있다.

이 설정은 Source Hover가 추가하는 경로만 제어한다. Pylance 등 다른 확장의 함수 시그니처나 Hover 내용은 그대로 표시될 수 있다.

`sourceHover.showSignature`의 Pylance 연동은 Pylance가 현재 확장 API로 내보내는 언어 클라이언트를 사용하며, 이는 문서화된 공개 API가 아니다. 이후 Pylance 버전에서 바뀌면 Source Hover는 Pylance Hover를 함께 표시하는 기존 동작으로 돌아가며, 자동완성·정의 이동·진단 등 다른 Pylance 기능에는 영향이 없다.

측정 로그: 출력 창 `Source Hover` 의 로그 수준을 Trace 로 바꾸면 Hover 마다 정의 탐색·전체 시간을 기록한다.

기본 구문 강조 모드에서는 VS Code 가 코드 블록을 직접 그리므로, 미리보기 안의 특정 줄에 배경색을 직접 칠해 강조할 수 없다. 상수 요약은 이를 대신하는 방식이다.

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
- 기본 모드에서는 팝업 폭에서 자동 줄바꿈된다. `sourceHover.wrapLongLines`를 false로 설정하면 줄바꿈 없이 가로 스크롤할 수 있다.

### 제약사항

- 조절한 크기는 VS Code 메모리에만 있다. **VS Code 를 다시 시작하거나 `Developer: Reload Window` 를 실행하면 기본 크기로 초기화된다.**
  새 창도 기본 크기로 시작한다.
- VS Code가 크기를 결정한다. 확장은 초기 팝업 크기 비율을 지정하거나 조절한 크기를 영구 저장하지 않는다. 구문 강조 모드에는 VS Code의 가로 크기 제한이 있으며 높이는 내용과 사용 가능한 공간에 제한된다.

## 개발

```
npm install
npm run compile
npm run test:stable    # Stable 과 그 확장 폴더(Pylance)로 별도 창을 띄워 실제 검증 (결과: test-results/stable/)
npm run test:insiders  # Insiders 와 그 확장 폴더로 검증 (결과: test-results/insiders/)
npm test               # = test:stable
npm run test:signature:stable     # Pylance 시그니처 숨김 검증 (:insiders 도 있음)
npm run test:declarations:stable  # 상수·변수·클래스 미리보기 검증 (:insiders 도 있음)
npm run test:notebook:stable      # Jupyter Notebook 검증 (Jupyter 확장 필요, 셀은 실행하지 않음)
npm run package        # VSIX 생성
```

- 테스트 창은 `.vscode-test/user-data-<종류>` 전용 사용자 데이터로 실행하므로 사용자 설정을 바꾸지 않는다.
- Windows에서는 PATH의 `code.cmd` 또는 `code-insiders.cmd`를 사용한다. 다른 환경에서는 `SOURCE_HOVER_VSCODE_STABLE` 또는 `SOURCE_HOVER_VSCODE_INSIDERS`에 실행 파일 경로를 지정한다. `SOURCE_HOVER_EXTENSIONS_DIR`로 별도의 확장 폴더를 선택할 수 있다.
- 확장은 설치본이 아니라 개발 폴더(`--extensionDevelopmentPath`)의 빌드 결과로 실행된다.
- `results.json` 의 `appName`·`vscode`·`editionMatches` 로 실제로 실행된 VS Code 종류를 확인한다.
  요청한 종류와 실제 실행된 VS Code 가 다르면 테스트가 실패한다.

## 라이선스

소스 코드와 문서는 MIT License를 따른다. Copyright (c) 2026 BJHM Labs. 자세한 내용은 [LICENSE](LICENSE)를 참고한다. 브랜드 이미지와 제품 아이콘은 MIT 적용 대상에서 제외하며 [BRAND.md](BRAND.md)에서 별도로 관리한다.
