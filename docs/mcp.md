# MCP로 움직임 공방 연결하기

[처음으로](../README.md) · [웹 편집기](editor.md) · [명령줄과 테스트](development.md)

Model Context Protocol(MCP)을 지원하는 AI 도구에서 로컬 서버를 실행합니다. 서버는 표준 입출력(stdio)으로 요청을 받습니다. `npm start`와 별개로 작동합니다.

## 서버 등록

[저장소를 내려받은 뒤](../README.md#처음이라면-토리로-시작하세요) `motion-workshop` 폴더에서 다음 명령을 실행하세요.

```sh
node -p "process.execPath"
node -p "require('node:path').resolve('mcp/server.js')"
```

첫 줄은 Node.js 실행 파일, 둘째 줄은 서버 파일의 절대 경로를 출력합니다. 사용하는 앱 한 곳에 한 번만 등록하세요.

### Claude Code

macOS와 Linux의 터미널에서 실행합니다. `--scope user`로 등록하면 다른 프로젝트에서도 사용할 수 있습니다.

```sh
claude mcp add --scope user motion-workshop -- "$(command -v node)" "$PWD/mcp/server.js"
claude mcp get motion-workshop
```

### Codex

macOS와 Linux의 터미널에서 실행합니다.

```sh
codex mcp add motion-workshop -- "$(command -v node)" "$PWD/mcp/server.js"
codex mcp get motion-workshop
```

설정 파일을 직접 사용한다면 `~/.codex/config.toml`에 아래 항목을 추가합니다. 두 경로는 앞에서 출력한 값으로 바꿉니다.

```toml
[mcp_servers.motion-workshop]
command = "/path/to/node"
args = ["/path/to/motion-workshop/mcp/server.js"]
```

### Antigravity(agy)와 JSON 설정을 쓰는 앱

MCP 설정 파일(예: `mcp_config.json`)을 엽니다. 기존 `mcpServers`가 있으면 그 안에 `motion-workshop` 항목만 추가합니다.

```json
{
  "mcpServers": {
    "motion-workshop": {
      "command": "/path/to/node",
      "args": ["/path/to/motion-workshop/mcp/server.js"]
    }
  }
}
```

Windows에서는 `C:/Program Files/nodejs/node.exe`처럼 실제 설치 경로를 씁니다. JSON에 역슬래시를 넣으려면 두 번 씁니다.

## 연결 확인

1. MCP 목록을 새로 고칩니다. 기존 대화에 도구가 보이지 않으면 새 대화를 엽니다.
2. 아래 문장을 붙여 넣습니다.
3. 토리의 팔, 꼬리, 눈, 반짝이가 나오면 연결된 서버가 작업 파일을 읽은 것입니다.

> motion-workshop의 new_project를 호출해 sample을 tori로 지정해 줘.
> 현재 프로젝트의 outputs 폴더에 tori.json을 만들어 줘. 이미 있으면 덮어쓰지 말고 status로 부위 이름을 보여 줘.
> preview로 한 바퀴를 8장으로 나눠 보여 줘.

![토리의 움직임을 한 바퀴에서 여덟 번 뽑은 미리보기](tori-motion.png)

| 증상 | 점검할 곳 |
| --- | --- |
| 설정에 있지만 호출되지 않음 | 클라이언트가 받은 도구 목록에서 `new_project`와 `preview`를 찾습니다. 설정 조회만으로는 호출을 확인할 수 없습니다. |
| `node`를 찾지 못함 | `command`에 첫 번째 명령으로 얻은 Node.js 22 이상 실행 파일의 전체 경로를 넣습니다. |
| 파일을 찾지 못함 | `project`와 `image`에 절대 경로를 넣습니다. AI와 서버가 모두 접근할 수 있는 폴더를 고릅니다. |
| 터미널에서 서버가 입력을 기다림 | `node mcp/server.js`는 MCP 요청을 기다립니다. 직접 실행했다면 Ctrl+C로 끝내고 앱에서 연결합니다. |

상대 경로는 서버가 시작한 폴더를 기준으로 풉니다. 서버 환경 변수 `MW_WORKDIR`로 기준 폴더를 바꿀 수 있습니다. 이 설정은 파일 접근 권한을 제한하지 않습니다.

## 내 그림으로 요청하기

`art/mascot.png`를 직접 사용할 수 있는 캐릭터 이미지로 바꿉니다. MCP와 명령줄은 PNG를 받습니다.

> motion-workshop으로 art/mascot.png를 불러와 줘. 원본은 보존하고 outputs/mascot.json에 작업해 줘.
> 부위 미리보기에서 팔과 꼬리의 위치를 읽어 줘. 팔은 어깨를 중심으로 흔들고 꼬리는 몸 뒤에서 움직이게 해 줘.
> 실제로 잘린 영역과 한 바퀴의 움직임을 보여 줘. 팔이 몸에서 떨어지거나 선이 남는지 확인해 줘.
> 수정 전후를 비교한 뒤 512px, 24fps 투명 WebP로 내보내 줘.

공방은 부위 위치를 스스로 찾지 않습니다. 연결한 AI나 사람이 미리보기를 보고 위치를 정합니다.
새 표정을 그려야 한다면 연결한 AI에 이미지 편집 기능이 필요합니다. 별도 그림 생성 API 키는 공방에 입력하지 않습니다.

## 도구 14개

| 도구 | 쓰는 때 |
| --- | --- |
| `new_project` | `image`로 PNG를 열거나 `sample: "tori"`로 시작합니다. |
| `status` | 부위 이름, 움직임, 프레임, 진행 중인 작업을 읽습니다. |
| `preview` | `parts`로 좌표와 선택 영역을 봅니다. `motion`으로 한 바퀴를 나눠 봅니다. |
| `set_parts` | 부위의 모양, 돌림축, 움직임, 앞뒤 순서를 지정합니다. |
| `check_layers` | 움직일 때 생기는 선 끝과 작은 점을 부위별로 표시합니다. |
| `refine_layers` | 자르기와 외곽선을 다듬어 점수가 낮아진 변경만 남깁니다. |
| `get_layer` | 한 부위의 원본, 안내 그림과 검사 점수를 받습니다. 몸은 `part: "몸"`입니다. |
| `submit_layer` | 다시 그린 PNG를 합성한 뒤 원본과 비교합니다. |
| `start_job` | 새 모습(`frame`), 가려진 곳(`fill`), 부위 전체(`layer`) 중 하나를 그릴 재료를 만듭니다. |
| `job_info` | 작업 번호로 안내와 후보 파일 위치를 찾습니다. |
| `review_job` | 후보의 색과 위치, 바뀐 범위를 비교합니다. |
| `adopt_candidate` | 검토한 후보 하나를 작업 파일에 적용합니다. |
| `remove_frame` | 부위에 추가한 프레임을 지웁니다. |
| `export_animation` | `webp`, `sheet`, `svg`, `frames` 중 하나로 저장합니다. |

## 검사 결과로 다시 그리기

1. `check_layers`에서 빨간 점은 튀어나온 선 끝, 파란 점은 작은 흔적입니다. 이 검사에서는 점수가 낮을수록 좋습니다.
2. `refine_layers`로 잘린 부분을 다듬습니다. 같은 프레임 수로 다시 검사합니다.
3. 문제가 남으면 `get_layer`로 해당 부위를 받습니다. 원본 캔버스 크기의 투명 PNG에 그 부위만 다시 그립니다.
4. `submit_layer`에 그림 경로를 넘깁니다. `adopt: true`를 쓰면 검사를 통과하고 점수가 개선된 후보만 반영합니다.
5. `preview`에서 실제 동작을 다시 봅니다. 검사 점수만으로 표정이나 움직임의 자연스러움을 판단할 수 없습니다.

여러 후보를 비교할 때는 `start_job`을 사용합니다. 작업 파일 옆 `<이름>.jobs/<작업번호>/`에 `cand-1.png`부터 저장합니다.
`review_job`으로 비교 그림을 본 뒤 `adopt_candidate`로 선택합니다. 경고가 있으면 적용 전에 바뀐 영역을 확인하세요.

작업 JSON을 웹 편집기의 **저장한 작업 불러오기**로 열어 직접 다듬을 수 있습니다.
원본과 후보를 외부 AI에 보내기 전에는 이미지 사용 권한과 서비스의 데이터 처리 정책을 확인하세요.
