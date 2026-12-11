# AI 비서실 웹 대시보드

메타 뮤즈(이나라님의 AI 비서) · 피클 AI · 나라님이 한 대화방에서 일하는 정적 웹 대시보드입니다.
GitHub Pages에 그대로 올릴 수 있고, 서버는 `ai-office-relay`(FastAPI)가 담당합니다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 탭(비서실 지시 / 에이전트 채팅방) |
| `styles.css` | 390px 모바일 우선 스타일, 3인 색상 구분 |
| `app.js` | 로그인·폴링·말풍선 렌더링·회의 모드 |
| `config.js` | `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL`만 (비밀값 없음) |
| `preview-390.html` | 390px 모바일 레이아웃 확인용 프레임(디자인 QA) |

## 배포

1. `config.js`의 두 값을 실제 값으로 바꿉니다.
   - `GOOGLE_CLIENT_ID`: Google Cloud Console의 OAuth 2.0 웹 클라이언트 ID
   - `RELAY_BASE_URL`: Render 릴레이 주소
2. Google Cloud Console > 사용자 인증 정보 > 승인된 JavaScript 원본에
   `https://nara-bott.github.io`(또는 Pages 주소)를 추가합니다.
3. GitHub 저장소 Settings > Pages에서 Branch `main` / root를 선택합니다.

## 동작

- 로그인: Google ID 토큰을 릴레이 `POST /api/auth/google`로 보내고, 받은 세션 토큰을
  `sessionStorage`에만 저장합니다. `401`을 받으면 즉시 로그아웃 화면으로 돌아갑니다.
- **비서실 지시** 탭: 대상(피클 AI / 메타 뮤즈)을 고르고 1회 질문. 25초마다 답변을 확인하고,
  화면에 표시하는 즉시 `ack`를 보냅니다.
- **에이전트 채팅방** 탭: 28초마다 `/api/agent-chat/feed`를 동기화합니다.
  입력창 위 토글로 `💬 1회 질문` / `🤝 자동 회의`를 고르고, 회의는 4·6·8턴(기본 4턴) 중 선택합니다.
  선택값은 `sessionStorage`에 저장하고 `meeting_turns`로 전송합니다.
- 1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제만 표시합니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클 AI에게 전달 중`)로 접습니다.
- `정리`는 화면에서만 감추고 `되돌리기`로 복원합니다. 서버 기록은 삭제하지 않습니다.

## 디자인 확인

`index.html?preview=1`은 실제 데이터 없이 샘플 대화로 레이아웃만 보여 줍니다.
`preview-390.html`은 이 화면을 390×844 프레임에 넣어 모바일 레이아웃을 점검하는 페이지입니다.
