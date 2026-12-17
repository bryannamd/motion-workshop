# 움직임 공방 · Motion Workshop

캐릭터 그림 한 장으로 반복 애니메이션을 만듭니다. 팔의 돌림축을 어깨에 놓고, 꼬리를 몸 뒤로 보내고, 눈을 깜빡이게 할 수 있습니다.

[English quick start](docs/quickstart.en.md) · [MCP 연결과 프롬프트](docs/mcp.md) · [편집 가이드](docs/editor.md) · [개발과 테스트](docs/development.md)

| 원본 PNG | 움직이는 WebP |
| :---: | :---: |
| <img src="web/samples/tori.png" width="224" alt="한쪽 팔을 든 초록 공룡 토리"> | <img src="docs/tori.webp" width="224" alt="토리가 팔과 꼬리를 흔들고 눈을 깜빡이는 2초 반복 애니메이션"> |

[원본 받기](web/samples/tori.png) · [완성본 받기](docs/tori.webp) · [한 바퀴를 여덟 장으로 보기](docs/tori-motion.png)

## 처음이라면 토리로 시작하세요

[Node.js](https://nodejs.org/) 22 이상과 Git이 필요합니다. 기본 기능은 별도 패키지 설치나 그림 생성 API 키 없이 실행됩니다.

```sh
git clone https://github.com/bryannamd/motion-workshop.git
cd motion-workshop
node --version
```

| 하고 싶은 일 | 시작 방법 |
| --- | --- |
| 그림을 보며 직접 편집하기 | `npm start`로 [웹 편집기](docs/editor.md)를 엽니다. |
| Claude Code, Codex, Antigravity에서 요청하기 | [MCP 서버를 등록](docs/mcp.md)합니다. 웹 서버는 따로 띄우지 않아도 됩니다. |
| 앱이나 게임에 넣을 파일 만들기 | 아래 명령을 저장소 폴더에서 실행합니다. |

### 첫 번째 WebP 만들기

```sh
node bin/motion-workshop.js new outputs/tori.json --sample tori
node bin/motion-workshop.js preview outputs/tori.json --mode motion --frames 8
node bin/motion-workshop.js export outputs/tori.json --format webp --size 256 --fps 24
```

1. 첫 명령이 팔, 꼬리, 눈, 반짝이 설정을 담은 `outputs/tori.json`을 만듭니다.
2. `outputs/tori.preview-motion.png`에서 움직임을 여덟 장으로 비교합니다.
3. `outputs/tori.webp`를 브라우저로 엽니다. 256×256픽셀, 초당 24프레임으로 2초 동안 재생한 뒤 반복합니다.

다시 내보낼 때는 마지막 명령만 실행하세요. 기존 작업 파일은 그대로 유지됩니다.

### 내 캐릭터를 움직이려면

1. `npm start`를 실행하고 터미널에 표시된 주소를 엽니다. 기본 주소는 [127.0.0.1:5173](http://127.0.0.1:5173)입니다.
2. **+ 내 그림**에서 투명 배경 PNG를 고릅니다.
3. **+ 부위 직접 그리기**를 누르고 팔 둘레에 점을 찍습니다. **완료**를 누릅니다.
4. **부위 편집**에서 돌림축을 어깨로 옮깁니다. 움직임을 **흔들기**로 바꿉니다.
5. **작업 저장**으로 편집용 JSON을 보관합니다. **움직이는 WebP**로 재생용 파일을 받습니다.

[편집 화면과 자르기 요령](docs/editor.md)

### AI에게 맡기려면

[Model Context Protocol(MCP) 연결 방법](docs/mcp.md)에 따라 도구를 등록한 뒤 대화에 붙여 넣으세요.

> motion-workshop으로 토리 샘플을 새 작업에 불러와 줘. 한 바퀴를 여덟 장으로 보여 줘.
> 팔과 몸 사이에 틈이 생기는지 검사해 줘. 256px, 24fps의 투명 WebP로 저장하고 파일 위치를 알려 줘.

공방은 부위를 자르고 움직임을 합성합니다. 새 그림이 필요하면 연결한 AI가 그린 후보를 공방이 원본과 비교합니다.
웹 편집기의 AI 도우미는 연습용 후보만 만듭니다.

## 어디에 쓸 파일인가요?

| 용도 | 형식 | 만드는 곳 |
| --- | --- | --- |
| 앱이나 웹에 바로 표시 | 투명 애니메이션 WebP | 웹, 명령줄, MCP |
| 게임에서 프레임별 재생 | 스프라이트 시트 PNG와 좌표·재생 시간 JSON | 웹, 명령줄, MCP |
| 웹에서 CSS로 재생 | SVG | 웹, 명령줄, MCP |
| 프레임을 개별 편집 | PNG 여러 장과 `frames.json` | 명령줄, MCP |
| 영상 공유 | 브라우저가 지원하는 MP4 또는 WebM | 웹 |

## 문제가 생기면

- **MCP 도구가 보이지 않아요.** [연결 확인](docs/mcp.md#연결-확인)에서 실행 경로와 도구 목록을 점검하세요.
- **팔과 몸이 함께 움직여요.** [부위 자르기](docs/editor.md#부위-자르기)에서 실제로 잘리는 영역을 확인하세요.
- **출력 파일을 찾을 수 없어요.** 명령줄과 MCP는 결과에 저장 경로를 표시합니다. 웹 편집기는 브라우저의 다운로드 폴더를 사용합니다.

작업 JSON에는 그림이 포함됩니다. 예제의 `outputs/` 폴더는 Git에서 제외됩니다. AI에 전달하는 파일은 연결한 서비스의 데이터 처리 정책을 따릅니다.

## 라이선스

코드는 [MIT](LICENSE)입니다. 샘플 캐릭터 [토리](web/samples/)는 [CC0](https://creativecommons.org/publicdomain/zero/1.0/)로 제공합니다.
