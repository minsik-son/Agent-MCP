# Fable 설계·검증 요청 프롬프트

> 사용법: 아래 `---` 사이 전체를 복사해 Fable에 붙여넣으세요. Fable의 답은 `docs/architecture.md`로 저장해 이후 개발 기준으로 씁니다.

---

당신은 멀티테넌트 SaaS, OAuth/ID 보안, 개인정보 규제(캐나다·미국)를 깊이 아는 수석 아키텍트입니다. 아래 제품의 **이미 만든 부분을 검증**하고, **전체 목표 설계와 단계별 구현 계획**을 세워 주세요. 이 답은 그대로 개발 기준 문서가 되고, AI 코딩 에이전트(Claude Code)가 이 문서를 따라 PR 단위로 구현합니다. 그래서 모호한 권고보다 **결정과 이유, 구체적 스키마·흐름·완료 기준**이 필요합니다.

코드는 공개 저장소 https://github.com/minsik-son/Agent-MCP 에 있습니다(`main` = 1주차, 브랜치 `claude/project-thread-yrk0zd` = 2주차 PR #2). 저장소를 읽을 수 있으면 직접 확인하고, 읽을 수 없으면 아래 요약을 기준으로 판단하되 그 사실을 밝혀 주세요.

## 1. 제품 맥락

**이름(가칭)**: Agent Gate

**문제**: 많은 웹서비스(특히 중소 SaaS·커머스)는 AI 에이전트(Claude, ChatGPT, Cursor 등)가 쓸 수 있는 공식 경로(API/MCP)가 없습니다. 그래서 사용자는 에이전트에 비밀번호를 넘기거나 크롤링에 의존합니다. 사업자는 MCP 서버를 직접 만들 인력과 보안 설계 역량이 부족합니다.

**해결**: 사업자가 OpenAPI 스펙을 올리면 원격 MCP 서버가 자동으로 생기고, 그 위에 다음이 기본으로 붙습니다.
1. **최종 사용자 동의**: 사업자의 고객(최종 사용자)이 "어떤 에이전트에게, 어떤 도구를, 얼마 동안" 허락할지 OAuth 동의 화면에서 고르고, 언제든 철회
2. **PII 마스킹**: 응답이 에이전트로 가기 전에 이메일·전화번호·SIN·SSN·카드번호 등을 가림
3. **감사 로그**: 어떤 에이전트가 누구 데이터로 어떤 도구를 호출했는지 기록(값이 아닌 마스킹 건수만)
4. 이후: 쓰기 작업(결제·삭제) 사용자 승인, 공개 커넥터 디렉터리, 팀 권한

**대상**: 1차 유료 고객 = 직원 5~50명 B2B SaaS·커머스·예약 서비스(개발자 1~3명). 사용자 = 에이전트로 업무를 자동화하는 그들의 고객. 장기 = 개인정보 책임이 큰 중견기업·핀테크(컴플라이언스 도구로).

**시장**: 창업자는 밴쿠버 거주. **캐나다(BC·온타리오) → 미국** 순으로 진입, 한국은 별도 시장. 데이터 저장 지역(ca/us/kr)을 처음부터 선택 가능하게 설계하려 함.

**규제**: PIPEDA, BC PIPA, 퀘벡 Law 25(명시적 동의, 퀘벡 밖 이전 시 영향평가), CCPA/CPRA, 기타 미국 주법, 업종법(HIPAA·GLBA는 초기에 회피). 동의 범위·기간 관리, 열람·삭제 요청 처리, 감사 로그 자체가 판매 포인트.

**경쟁**: Speakeasy(OpenAPI→MCP 생성, 페이로드 마스킹 없음), Composio(프리빌트 커넥터, 사업자가 자기 API를 여는 도구 아님), Arcade(사용자별 인가, 서버 직접 작성), Cloudflare(빌딩 블록, 동의 UX 없음), Mintive(사내 직원용). 차별점 = **최종 사용자 동의 + PII 마스킹 + 감사 로그를 한 번에**.

**수익**: 기본 구독 + 사용량. 주 과금 지표는 **연결된 최종 사용자 수(MAU)**, 보조로 호출 수. 가안: Free $0(사용자 100, 호출 1만) / Starter $49(사용자 1천, 호출 10만, 마스킹, 로그 30일) / Growth $299(사용자 1만, 쓰기 승인, 로그 1년, 지역 저장) / Enterprise 연 $20k~(SSO, SOC 2, DPA, 전용 배포). 12개월 이후 SOC 2 목표.

**원래 4주 MVP 계획**: 1주차 골격·인증·콘솔·DB / 2주차 OpenAPI→MCP 툴, 원격 엔드포인트 / 3주차 OAuth 동의·토큰 발급·철회, PII 마스킹 / 4주차 감사 로그, 데모 서비스, Claude 실제 연결 테스트, 랜딩. MVP 제외: DB 스키마 직결, 쓰기 승인, 결제, 공개 디렉터리, 팀 권한.

**개발 방식**: 창업자 1인이 AI 코딩 에이전트로 개발("바이브코딩"). 그래서 단순하고, 한 언어(TypeScript)이며, 실수하기 어려운 구조가 중요합니다.

## 2. 이미 만든 것 (PR #1, main에 머지됨)

pnpm 모노레포, Node 22, TypeScript.

```
apps/web        Next.js 16 App Router + Tailwind v4. 사업자 콘솔
apps/gateway    Express 5 + 공식 MCP TypeScript SDK 1.32, Streamable HTTP
packages/core   공용 타입, PII 마스킹, (2주차) OpenAPI 변환
supabase/       Postgres 마이그레이션 + RLS
.github/        CI: typecheck → lint → test → build
```

**웹(콘솔)**
- Supabase Auth 이메일/비밀번호 로그인·가입, 이메일 확인 라우트(`/auth/confirm`), 로그아웃
- `src/proxy.ts`(Next 16에서 middleware 대체)가 세션 쿠키를 갱신하고 `/dashboard`를 보호. `getClaims()`로 JWT 검증
- 서버 컴포넌트에서는 `requireUser()`(`supabase.auth.getUser()`)로 확인
- 화면: 랜딩, 로그인/가입, 프로젝트 목록·생성(이름, slug, API base URL, 데이터 지역)·상세(MCP URL 표시)
- Next 16 Cache Components는 꺼 둠(모든 콘솔 페이지가 세션을 읽어 동적)
- UI 문구는 영어

**DB 스키마(요약)**
- `profiles`(auth.users 1:1, 가입 트리거로 생성)
- `projects`(owner_id → auth.users, name, slug 전역 unique·URL용, upstream_base_url, data_region enum ca/us/kr)
- `api_specs`(project_id, version, source_format, source 원문 text, title, spec_version)
- `tools`(project_id, spec_id, name, description, method, path, input_schema jsonb, access read/write, sensitivity low/medium/high, enabled 기본 false, rate_limit_per_min)
- `oauth_clients`(project_id, client_id unique, client_name, redirect_uris)
- `end_users`(project_id, external_subject = 사업자 시스템의 사용자 ID, unique(project_id, external_subject))
- `consents`(project_id, end_user_id, oauth_client_id, scopes text[] = 허용한 툴 이름, expires_at, revoked_at)
- `audit_logs`(bigint identity, project_id, consent_id, end_user_id, oauth_client_id, tool_name, status ok/denied/error, http_status, latency_ms, masked_counts jsonb, error_message, request_id)
- RLS: 모든 테이블 활성. 사업자는 자기 프로젝트 행만(`is_project_owner()` SECURITY DEFINER 헬퍼). api_specs·tools는 소유자 CRUD, end_users·consents·audit_logs·oauth_clients는 소유자 읽기만, 쓰기는 서비스 롤(게이트웨이/OAuth 서버)

**게이트웨이**
- `POST /mcp/:slug` 프로젝트별 엔드포인트, **무상태**(요청마다 MCP Server + transport 새로 생성, 세션 ID 없음). GET/DELETE는 405. `/healthz`
- 서비스 롤 키로 Supabase 조회(RLS 우회, 코드에서 프로젝트 범위 지정)
- `createMcpExpressApp`의 DNS 리바인딩 보호(host 허용 목록)
- **인증 없음**(3주차 TODO)

**PII 마스킹(core)**: 정규식 규칙. email, 카드(13~19자리, 끝 4자리 남김), 한국 주민번호, SSN, SIN, 북미·한국 전화번호. JSON을 깊게 돌며 문자열 값만 마스킹하고 종류별 건수 반환. Luhn 검사 없음, 키 이름 기반 판단 없음.

## 3. 개발 중인 것 (PR #2, 리뷰 대기)

- **core/openapi**: JSON/YAML 파싱(OpenAPI 3.x만, Swagger 2.0 거절, 2 MB 제한), 로컬 `$ref` 해석(순환은 `{}`로 단순화, 외부 ref 미지원). 작업 하나 → 툴 하나. 경로·쿼리·헤더 파라미터 + JSON 본문(`body`)을 평평한 입력 스키마로 합치고, 각 인자가 HTTP 어디로 가는지 `binding` 저장. GET=read, 나머지=write. 이름은 operationId 정리(없으면 `method_path`), 중복 시 `_2`. cookie 파라미터·비JSON 본문은 경고와 함께 건너뜀
- **core/request**: 툴 인자 → HTTP 요청 복원. 에이전트가 `Authorization`, `Cookie`, `Host`, `X-Forwarded-*` 등 헤더를 못 넣게 차단. 경로 값 `.`/`..` 거절, base URL origin 이탈 거절
- **콘솔**: 스펙 업로드(파일/붙여넣기) → api_specs 새 버전 저장, tools를 `(project_id, name)` upsert(기존 켜짐 상태 유지, 새 툴은 꺼짐, 사라진 툴 삭제). 툴 목록·토글, "읽기 전용 모두 켜기", base URL 수정. 스펙의 첫 서버 URL로 빈 base URL 자동 채움
- **게이트웨이**: 요청마다 프로젝트와 켜진 툴을 DB에서 읽어 MCP 저수준 `Server`로 `tools/list`·`tools/call` 처리. 켜진 툴이 없으면 연결 확인용 `gateway_status`만. 호출 시 사업자 API를 fetch(15초 타임아웃, 1 MB 응답 제한, 리다이렉트 미추종) → 응답 PII 마스킹 → 반환. 4xx/5xx는 MCP 툴 오류로. **SSRF 방지**: DNS 조회 결과가 사설·루프백·링크로컬(169.254 메타데이터)·ULA면 거절(조회 IP 고정은 안 함 → DNS 리바인딩 틈 TODO). 로컬 개발용 `ALLOW_PRIVATE_UPSTREAMS`
- 사업자 API 호출 시 **어떤 자격 증명도 붙이지 않음**(3주차 TODO), 감사 로그 기록 안 함(4주차 TODO)
- 게이트웨이·core는 빌드 없이 Node 22.18+ 타입 제거로 TS 직접 실행(`erasableSyntaxOnly`)

## 4. 앞으로 만들 것 (원래 계획 + 아직 정하지 못한 것)

- 3주차: MCP 인가 사양에 맞는 OAuth 2.1(Claude 등 클라이언트가 원격 MCP에 연결하는 방식), 동의 화면, 토큰 발급·철회, 마스킹 연결(이미 됨)
- 4주차: 감사 로그 기록·조회 화면, 데모 사업자 API 1개, Claude에서 실제 연결 테스트, 랜딩
- 이후: 쓰기 작업 승인 흐름, 툴별 호출 한도, 사용량 계량·결제(Stripe), 팀 권한, 지역별 데이터 저장, 열람·삭제 요청 처리, 공개 디렉터리, SOC 2 준비, 커스텀 도메인

**제가 가장 확신하지 못하는 핵심 질문들** (반드시 결정해 주세요)
1. **최종 사용자 신원**: 게이트웨이는 "이 요청이 사업자의 어느 고객 것인지"를 어떻게 아나요? 후보: (a) 사업자가 OIDC/OAuth IdP 역할 — Agent Gate 인가 서버가 사업자 로그인으로 위임(federation), (b) 사업자가 서명한 JWT/토큰 교환(RFC 8693), (c) Agent Gate가 최종 사용자 계정을 직접 보유, (d) 사업자 쪽에 끼워 넣는 SDK/위젯. 중소 사업자가 실제로 붙일 수 있는 난이도 기준으로 골라 주세요.
2. **사업자 API 호출 자격 증명**: 게이트웨이가 사용자 대신 사업자 API를 부를 때 무엇을 보내나요? (사용자별 OAuth 토큰 보관·갱신, 프로젝트 API 키 + 서명된 사용자 assertion 헤더, mTLS 등) 비밀 보관 방식(Supabase Vault, KMS 등)까지.
3. **Agent Gate 자체 OAuth 서버**: 직접 구현 vs 라이브러리(oidc-provider, Supabase Auth의 OAuth 서버 기능, 기타). 요구: OAuth 2.1 + PKCE, Protected Resource Metadata(RFC 9728), Authorization Server Metadata(RFC 8414), Dynamic Client Registration(RFC 7591) 또는 Client ID Metadata Documents, Resource Indicators(RFC 8707), 프로젝트별 resource/audience 분리, 토큰 철회. 최신 MCP 인가 사양을 기준으로 확인해 주세요.
4. **동의 모델**: 툴 단위 scope가 맞나요, 묶음(읽기/쓰기/카테고리)이 맞나요? 기간·철회·재동의, 툴이 추가·변경될 때 기존 동의 처리.
5. **무상태 게이트웨이**: 요청마다 DB 2회 조회. 캐시 전략, 확장성, 배포 대상(Fly.io/Cloud Run/Workers), 지역별 배포.
6. **데이터 지역**: 지역별 Supabase 프로젝트 분리 vs 단일 DB + 지역 컬럼. 콘솔·인증은 어디에 두나요?
7. **PII 마스킹 품질**: 정규식의 오탐(주문번호가 전화번호·카드로 잡힘)과 미탐. Luhn, 필드 이름 기반 규칙, 사업자별 허용 목록, 토큰화(가역) vs 마스킹, LLM 분류 도입 시점.
8. **에이전트 안전**: 스펙의 description이 에이전트를 조종하는 도구 오염(tool poisoning), 사업자 API 응답을 통한 프롬프트 인젝션, 쓰기 작업 확인(MCP elicitation 활용 여부).

## 5. 요청하는 답의 형식

한국어로, 기술 용어는 영어 병기. 마크다운. 아래 순서와 번호를 지켜 주세요(이후 코드·PR에서 번호로 참조합니다).

**A. 요약** — 10줄 이내. 가장 중요한 결정 5개.

**B. 기존 구현 검증** — 표: `ID | 위치(파일/테이블) | 문제 | 심각도(치명/높음/중간/낮음) | 권고 조치 | 언제(지금/3주차/이후)`. 보안(인증·SSRF·RLS·비밀·PII 유출), 설계, 확장성, 규제 관점. 문제없는 결정은 "유지" 목록으로 짧게.

**C. 핵심 결정(ADR)** — 4장의 질문 1~8 각각과 그 밖에 필요한 결정마다: `결정 / 검토한 대안 / 이유 / 결과·트레이드오프 / 되돌리기 비용`.

**D. 목표 아키텍처** — 구성 요소(콘솔, 인가 서버, 게이트웨이, DB, 비밀 저장소, 큐 등)와 배포 위치. 텍스트 다이어그램(mermaid 가능). 다음 흐름을 단계별 시퀀스로: (1) 사업자 온보딩→스펙 업로드→툴 공개, (2) 최종 사용자가 Claude에 MCP URL 추가→OAuth 발견→동의→토큰, (3) 툴 호출(검증→동의 확인→자격 증명 부착→호출→마스킹→감사→응답), (4) 동의 철회, (5) 열람·삭제 요청.

**E. 데이터 모델** — 최종 스키마(테이블·핵심 컬럼·인덱스·RLS 원칙). 현재 스키마에서 바뀌는 점은 마이그레이션 SQL 초안으로. 감사 로그 보존·파티셔닝, 비밀 저장 위치 포함.

**F. 보안·개인정보 모델** — 위협 모델(STRIDE 수준 표), 테넌트 격리, 토큰 수명·저장·철회, 비밀 관리, PII 처리 원칙(무엇을 절대 저장하지 않는지), 규제별로 제품이 제공해야 할 기능 체크리스트(PIPEDA·Law 25·CCPA), SOC 2를 위해 지금부터 남겨야 할 것.

**G. 단계별 구현 계획** — PR 단위로 쪼갠 순서. 각 항목: `PR 제목 / 목적 / 바뀌는 파일·테이블 / 완료 기준(테스트 가능한 문장) / 선행 PR`. 첫 단계는 "PR #2를 그대로 머지할지, 무엇을 고친 뒤 머지할지"부터. MVP(첫 유료 고객 데모 가능) 경계를 명확히 표시하고, 이후 단계(결제·지역·팀·디렉터리·SOC 2)를 이어서.

**H. 하지 말아야 할 것** — 이 단계에서 과설계이거나 위험한 선택 목록.

**I. 가정과 미해결 질문** — 당신이 가정한 것, 창업자가 답해야 결정이 바뀌는 질문(최대 7개, 각 질문에 당신의 기본 추천 포함).

답은 길어도 좋지만, 각 결정은 AI 코딩 에이전트가 추가 질문 없이 구현할 수 있을 만큼 구체적이어야 합니다.

---
