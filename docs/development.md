# 명령줄과 개발 가이드

[처음으로](../README.md) · [MCP 도구 목록](mcp.md#도구-14개) · [웹 편집기](editor.md)

## 토리로 파일 형식 비교하기

[첫 번째 WebP 만들기](../README.md#첫-번째-webp-만들기)에서 만든 `outputs/tori.json`을 사용합니다.

```sh
node bin/motion-workshop.js status outputs/tori.json
node bin/motion-workshop.js check outputs/tori.json --frames 8
node bin/motion-workshop.js export outputs/tori.json --format sheet --size 256 --fps 12
node bin/motion-workshop.js export outputs/tori.json --format frames --size 256 --fps 12
node bin/motion-workshop.js export outputs/tori.json --format svg
```

| 생성 파일 | 내용 |
| --- | --- |
| `tori.check.png` | 움직일 때 튀어나온 선 끝과 작은 점, 원본과 다른 외곽선 |
| `tori.sheet.png`, `tori.sheet.json` | 5×5칸 중 24칸을 쓰는 시트와 프레임별 좌표 및 시간 |
| `tori.frames/` | 24개 PNG와 재생 순서 및 시간을 담은 `frames.json` |
| `tori.svg` | 원래 크기의 그림과 CSS 애니메이션 |

토리는 한 바퀴가 2초입니다. 12fps로 내보내면 24프레임의 `duration` 합계가 2,000ms입니다.
시트에서 마지막 빈칸을 재생하지 않도록 `frames` 배열을 순서대로 읽으세요.

`--out`으로 저장 위치를 바꿀 수 있습니다. `frames`에는 전용 폴더를 지정하세요. 같은 폴더에 다시 내보내면 이전 출력에서 남은 `frame-NNN.png`를 정리합니다.
`svg`는 `--fps`와 `--size`를 사용하지 않습니다.

## PNG로 새 작업 만들기

`art/mascot.png`를 사용할 그림의 실제 경로로 바꿉니다. 흰 배경을 유지하려면 `new`에 `--keep-white`를 붙입니다.

```sh
node bin/motion-workshop.js new outputs/mascot.json --image art/mascot.png
node bin/motion-workshop.js preview outputs/mascot.json --mode parts
```

`outputs/mascot.preview-parts.png`의 눈금으로 좌표를 읽습니다. 아래는 팔을 타원으로 지정한 예입니다.
그림에 맞게 중심, 반지름, 기울기, 어깨 위치를 바꿔 `outputs/parts.json`으로 저장합니다.

```json
[
  {
    "name": "팔",
    "shape": { "cx": 130, "cy": 290, "rx": 26, "ry": 62, "angle": -30 },
    "motion": "wave",
    "pivot": [160, 330],
    "z": "front"
  }
]
```

```sh
node bin/motion-workshop.js parts outputs/mascot.json --set-file outputs/parts.json
node bin/motion-workshop.js preview outputs/mascot.json --mode parts
node bin/motion-workshop.js preview outputs/mascot.json --mode motion
node bin/motion-workshop.js check outputs/mascot.json
```

`refine`은 점수가 개선되면 작업 파일을 갱신합니다. 비교용 원본을 보관하려면 먼저 JSON을 복사합니다.
연결한 AI가 [레이어를 다시 그리는 과정](mcp.md#검사-결과로-다시-그리기)은 명령줄에서도 실행할 수 있습니다.

```sh
node bin/motion-workshop.js refine outputs/mascot.json
node bin/motion-workshop.js layer get outputs/mascot.json --part 팔
```

안내에 따라 팔만 그린 투명 PNG를 `outputs/arm.png`로 준비합니다. 다음 명령으로 비교합니다.

```sh
node bin/motion-workshop.js layer submit outputs/mascot.json --part 팔 --image outputs/arm.png
```

결과를 프로그램에서 읽으려면 `--json`을 붙입니다. 전체 명령은 `node bin/motion-workshop.js --help`에서 확인합니다.

## 검사 기준과 코드 위치

- [core/check.js](../core/check.js)는 프레임마다 선 끝, 작은 점과 원본 외곽선 차이를 검사합니다. 점수가 낮을수록 흠이 적습니다.
- [web/js/review.js](../web/js/review.js)의 `THRESHOLDS`는 새 그림 후보의 바깥 변화, 새 색, 경계, 배경과 남은 영역을 검사합니다.
- [core/api.js](../core/api.js)는 [명령줄](../bin/motion-workshop.js)과 [MCP 서버](../mcp/server.js)가 공유합니다.
- [core/export.js](../core/export.js)는 웹 화면 없이 파일을 만듭니다. [web/js](../web/js/)에는 움직임, 자르기, 메우기와 합성 코드가 있습니다.

샘플 목록은 [presets.json](../web/samples/presets.json)에 있습니다. 웹에서 작업을 저장한 뒤 `layers`와 `whole`을 참고하세요.
MCP에서 선택할 수 있는 샘플은 `core/api.js`의 `SAMPLES`에 따로 정의합니다.

## 설정과 테스트

Node.js 22 이상에서 `npm test`를 실행합니다. 기본 테스트는 별도 패키지 없이 동작합니다.
웹 서버의 기본값은 `127.0.0.1:5173`입니다. 포트가 겹치면 [환경 변수 예제](../.env.example)를 참고해 `MW_PORT`를 바꿉니다.
웹의 연습용 생성기는 `MOCK_PROVIDER=off`로 끌 수 있습니다.

브라우저 테스트만 Playwright와 Chromium이 필요합니다. 테스트용 복제본에서 실행하세요.

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run test:e2e
```

Playwright가 없으면 브라우저 테스트가 생략됩니다. 실행 로그에서 생략 여부를 확인하세요.

오류를 제보할 때는 Node.js 버전, 운영체제, 재현 순서, 기대한 결과와 실제 결과를 적습니다.
가능하면 토리 샘플로 재현하세요. 작업 JSON, `.jobs` 폴더와 로그에서 원본 이미지나 개인 경로를 공개하지 않도록 주의하세요.
