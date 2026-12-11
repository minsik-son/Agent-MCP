<!-- Fable가 작성한 개발 기준 문서. 원본: https://claude.ai/artifact/R1oVZhUvxf5ND2CdQVtrVZ (2026-12-10 가져옴). 코드·PR은 이 문서의 ID(B-xx, ADR-x, PR-xx)로 참조합니다. -->

# Agent Gate 아키텍처 검증 및 구현 계획

> 2026-12-11: 제품 이름이 **Vestibule**로 바뀌었습니다. 이 문서의 "Agent Gate"는 Vestibule을 뜻합니다. 코드 식별자(`@agent-gate/core`, `agent-gate+jwt`, `x-agent-gate-pii`, `/agent-gate/connect` 등)는 호환성 때문에 그대로 둡니다.

Dec 9, 2026 · @Minsik Son

## A. 요약

저장소를 직접 읽고(`main`, PR #2 커밋 `a5a6651`) core 코드를 따로 실행해 확인했다. PR #2는 4건(B-03, B-04, B-12, B-20)을 고친 뒤 머지하고, 게이트웨이는 인증 PR(PR-11) 전까지 공개 배포하지 않는다.

1. **신원(ADR-1)**: 사업자의 기존 로그인에 위임한다. MVP는 서명된 handoff JWT(사업자 쪽 라우트 1개), 그다음 OIDC federation을 같은 인터페이스 뒤에 추가한다. Agent Gate는 최종 사용자 계정·비밀번호를 갖지 않는다.
2. **사업자 API 자격 증명(ADR-2)**: 게이트웨이가 호출마다 서명하는 60초짜리 사용자 assertion JWT(ES256, JWKS 공개)를 보낸다. 사용자별 장기 토큰은 보관하지 않는다. 식별자 파라미터는 subject에 묶어 에이전트가 못 바꾸게 한다.
3. **인가 서버(ADR-3, ADR-9)**: `oidc-provider` 9.x 기반의 `apps/auth`를 새로 둔다. 지역별 단일 issuer + Resource Indicators로 프로젝트를 구분하고, CIMD 우선·DCR 호환으로 연다. 기준 사양은 MCP **2026-07-28**이며 게이트웨이를 SDK v2로 옮긴다.
4. **동의(ADR-4, ADR-8)**: OAuth scope는 `tools.read`·`tools.write` 두 개만 두고, 툴 단위 선택·기간·이력은 서버의 동의 레코드에 둔다. MVP는 읽기 전용 툴만 서비스한다.
5. **지역(ADR-5, ADR-6)**: 몬트리올 단일 셀(Supabase `ca-central-1` + Fly.io `yul`)로 시작하고 호스트 이름에 지역을 넣는다. 콘솔의 us/kr 선택지는 실제 셀이 생길 때까지 막는다.

3·4주차 범위는 PR 16개(PR-03\~PR-18)다. 1인 개발 기준 4주 MVP는 6\~7주로 잡는 것이 현실적이다(필자 추정).

## B. 기존 구현 검증

치명 2건, 높음 7건, 중간 11건, 낮음 6건이다. 「실험」 표시는 `packages/core` 소스를 복사해 Node 22.23에서 직접 돌려 확인한 것이고, 나머지는 코드 읽기로 판단했다. 저장소의 테스트 스위트 자체는 돌리지 않았다.

| ID | 위치 | 문제 | 심각도 | 권고 조치 | 언제 |
| --- | --- | --- | --- | --- | --- |
| B-01 | `apps/gateway/src/app.ts` `POST /mcp/:slug` | 인증이 없어 켜진 툴을 누구나 호출한다. 지금은 자격 증명을 안 붙여 피해가 공개 엔드포인트로 한정되지만, ADR-2를 구현하는 순간 전체 노출이 된다. | 치명 | PR-11 전까지 게이트웨이를 인터넷에 배포하지 않는다. PR-11에서 401 + Protected Resource Metadata + 토큰 검증. | 배포 금지는 지금, 구현은 3주차 |
| B-02 | `packages/core/src/request.ts`, 설계 전반 | 식별자 파라미터를 에이전트가 정한다. 스펙에 `X-User-Id` 헤더나 `/users/{userId}` 경로가 있으면 다른 고객 ID를 넣어 호출할 수 있다(BOLA). 실험: `x-user-id: victim-123`이 그대로 요청에 실림. | 치명 | ADR-2·ADR-14: 서명된 assertion의 `sub`만 신원으로 쓰고, subject-bound 파라미터는 게이트웨이가 채우며 입력 스키마에서 뺀다. | 3주차 |
| B-03 | `packages/core/src/pii.ts` email 규칙 | 정규식이 2차 시간이다. 실험: `@` 없는 문자열 20,000자 0.2초, 40,000자 0.8초, 80,000자 3.0초. 1 MB 응답 하나로 이벤트 루프가 수 분 멈춘다. | 높음 | `@` 위치를 찾아 좌우로 확장하는 선형 스캐너로 교체. 문자열당 64 KB 초과분은 마스킹 없이 `[TRUNCATED]`로 자름. 회귀 테스트: 1 MB 문자열 50 ms 이내. | 지금(PR #2) |
| B-04 | `packages/core/src/openapi.ts` `RefResolver.deep` | `$ref`를 전부 펼쳐 넣어 폭발한다. 실험: 2.6 KB 스펙(12단계, 갈래 4개) → 86.7 MB 스키마, 힙 521 MB. 갈래 5개면 28.5초 동안 힙 4.6 GB를 쓴다(서버리스 함수의 메모리 한도를 넘는다). | 높음 | 툴 하나당 노드 2,000개·직렬화 64 KB 예산. 넘으면 해당 가지를 `{}`로 두고 경고. 스펙당 툴 200개 상한. | 지금(PR #2) |
| B-05 | `apps/gateway/src/upstream.ts` `assertPublicUrl` | 조회와 연결이 분리돼 DNS 리바인딩이 가능하다. 차단 목록도 빠진 대역이 있다. 실험상 통과: `64:ff9b::/96`, `2002::/16`, `::7f00:1`, `198.18.0.0/15`, `192.0.0.0/24`, `224.0.0.0/4`, `fec0::/10`. | 높음 | PR-03 `safeFetch`: undici `Agent`의 `connect.lookup` 안에서 검증하고 그 주소로만 연결. 차단 목록 대신 「전역 유니캐스트만 허용」으로 뒤집는다. | 3주차 첫 PR |
| B-06 | `projects.data_region`, 프로젝트 생성 폼 | ca/us/kr을 고를 수 있지만 저장 위치는 하나다. 고객에게 사실과 다른 저장 지역을 표시하게 된다. | 높음 | `ca`만 선택 가능. us는 「coming soon」 표시, kr은 제거. DB에 `check (data_region = 'ca')`. | 지금(PR-04) |
| B-07 | `apps/web/.../[id]/actions.ts` `uploadSpec` | 같은 이름의 툴은 method·path가 바뀌어도 `enabled`가 유지된다. 사업자 검토 없이 다른 작업이 공개된다. | 높음 | `security_hash`(method, path, access, binding)가 바뀌면 `enabled=false`, `needs_review=true`. | 3주차(PR-06) |
| B-08 | 게이트웨이의 `SUPABASE_SERVICE_ROLE_KEY` | 인터넷에 노출된 프로세스가 전 테넌트와 `auth` 스키마 전체 권한을 가진다. | 높음 | MVP는 유지하되 접근을 RPC 3개로 좁힌다(`gateway_load_project`, `gateway_load_consent`, `audit_insert_batch`). 이후 전용 최소 권한 역할로 교체(PR-25). | RPC는 3주차, 역할은 이후 |
| B-09 | `projects.upstream_base_url` | 소유 확인 없이 임의의 공개 URL을 부를 수 있어 오픈 프록시가 된다. `http://`도 허용된다. | 높음 | 프로덕션에서 `https`만 허용(PR-03). 프로젝트별 분당 호출 상한(PR-17). 도메인 소유 확인은 PR-24. | 3주차, 이후 |
| B-10 | `pii.ts` `maskPii` | 문자열 값만 본다. 실험: 숫자 `phone: 6045551234`, `card: 4111111111111111`, 객체 키 `jane@example.com`이 그대로 나간다. | 중간 | 키 이름 규칙, 숫자 값 처리, 키 마스킹(PR-13). | 3주차 |
| B-11 | `pii.ts` 규칙 | 오탐. 실험: `"1733789000000"`(epoch ms)와 `ORD-2026-000123-4567`이 카드로, `SKU 100-200-3000`이 전화로, `lot 123 456 789`가 SIN으로 잡힌다. | 중간 | Luhn(카드·SIN), SSN 영역 규칙, 전화는 형식+키 문맥, 필드 허용 목록(PR-13). | 3주차 |
| B-12 | `request.ts` `BLOCKED_HEADERS` | 차단 목록이 불완전하다. 실험: `x-forwarded-proto`가 통과한다. `forwarded`, `x-real-ip`, `te`, `upgrade`도 목록에 없다. | 중간 | 규칙으로 바꾼다: hop-by-hop 헤더, `x-forwarded-*`, `forwarded`, `x-real-ip`, `agent-gate-*`, `authorization`, `cookie`, `proxy-*`는 거부. 변환 단계에서 이런 헤더 파라미터는 툴 인자로 만들지 않고 경고. | 지금(PR #2) |
| B-13 | `request.ts` `buildUpstreamRequest` | 인자를 `input_schema`로 검증하지 않는다. `body`는 임의 JSON이 그대로 전달된다. | 중간 | Ajv 2020으로 검증, 실패 시 `ToolInputError`(PR-07). | 3주차 |
| B-14 | `apps/gateway/src/mcp.ts` `tools/list` | 스펙의 description(1,000자)과 파라미터 설명(무제한)이 그대로 에이전트에 간다. | 중간 | ADR-8의 정리 규칙과 콘솔 미리보기(PR-07). | 3주차 |
| B-15 | `apps/gateway/package.json` | `@modelcontextprotocol/sdk` 1.32.2(v1 계열)다. 현행 사양 2026-07-28은 v2 패키지(`@modelcontextprotocol/server` 2.5.0)에서 명시적으로 켜야 한다. | 중간 | PR-05에서 v2로 이전, `createMcpHandler` + `legacy: 'stateless'`. | 3주차(인증 전) |
| B-16 | `uploadSpec` | 스펙 저장·툴 upsert·삭제·base URL 갱신이 트랜잭션이 아니고, 뒤 두 단계는 오류를 무시한다. `version` 채번에 경합이 있다. | 중간 | Postgres 함수 `apply_spec()` 하나로 묶는다(PR-06). | 3주차 |
| B-17 | `audit_logs` | 프로젝트 삭제 시 `on delete cascade`로 로그가 사라진다. UPDATE·DELETE를 막는 장치가 없다. `error_message`가 자유 텍스트라 PII가 들어올 수 있다. 파티션이 없다. | 중간 | E절의 재설계(PR-14). | 4주차 |
| B-18 | `consents.scopes text[]` | 툴 이름을 저장해 이름 변경에 약하고, 동의 이력(증거)이 없다. | 중간 | `consent_tools` + `consent_events`(PR-10). | 3주차 |
| B-19 | `projects.owner_id` | 단일 소유자 모델이다. 팀·결제를 붙일 때 모든 RLS 정책을 다시 써야 한다. | 중간 | 테이블이 더 늘기 전에 `organizations` 도입(PR-04). | 지금 |
| B-20 | `apps/gateway/src/config.ts` | `ALLOW_PRIVATE_UPSTREAMS=true`가 프로덕션에서도 켜진다. | 중간 | `NODE_ENV=production`에서 true면 기동 실패. | 지금(PR #2) |
| B-21 | `mcp.ts` 오류 경로 | 사업자 API의 4xx/5xx 본문 전체를 에이전트에 돌려준다(마스킹은 됨). 스택 트레이스가 섞일 수 있다. | 낮음 | 2 KB로 자르고 JSON이 아니면 상태 코드만. | 3주차 |
| B-22 | `is_project_owner()` | SECURITY DEFINER 함수의 EXECUTE가 기본값대로 `anon`에게 열려 있다. | 낮음 | `revoke execute ... from public, anon`. | 지금(PR-04) |
| B-23 | `supabase/config.jsonc` | `minimum_password_length` 6(앱은 8), `enable_confirmations` false. | 낮음 | 운영 프로젝트 기준을 문서화: 확인 메일 on, 최소 8자, 유출 비밀번호 차단, TOTP MFA. | 3주차 |
| B-24 | `(auth)/actions.ts` `signUp` | `emailRedirectTo`를 요청의 `origin` 헤더로 만든다. | 낮음 | 환경 변수 `NEXT_PUBLIC_SITE_URL` 사용. | 지금 |
| B-25 | 게이트웨이 | rate limit과 동시성 제한이 없다. | 낮음 | PR-17의 인스턴스 내 토큰 버킷. | 4주차 |
| B-26 | `openapi.ts` | GET=read 고정이라 부작용 있는 GET과 조회용 POST가 잘못 분류된다. | 낮음 | 콘솔에서 access 수정(쓰기→읽기는 확인 문구). | 이후 |

### 유지

- 요청마다 서버를 새로 만드는 무상태 구조와 프로젝트별 엔드포인트. 2026-07-28 사양의 방향과 같다.
- 사업자 API 호출의 `redirect: "manual"`, 15초 타임아웃, 1 MB 응답 상한.
- 새 툴은 꺼진 상태로 시작하고, 감사 로그에는 마스킹 건수만 남기는 원칙.
- 전 테이블 RLS, `(select auth.uid())` 패턴, SECURITY DEFINER 함수의 `search_path = ''`.
- 콘솔의 `getClaims()` + `requireUser()` 이중 확인, `safeNext()`의 상대 경로 제한.
- 스펙 파서의 2 MB 제한, YAML `maxAliasCount`, Swagger 2.0 거절, 외부 `$ref` 미지원(SSRF 경로 차단), cookie 파라미터 제외.
- 경로 값 인코딩과 origin 이탈 검사. 실험에서 `../admin`은 `..%2Fadmin`으로 인코딩되고 `..`은 거절됐다.
- 빌드 없는 TypeScript 실행(`erasableSyntaxOnly`)과 CI 순서.

## C. 핵심 결정(ADR)

ADR-1\~8은 질문 1\~8에 대응하고, ADR-9\~15는 그 밖에 지금 정해야 하는 결정이다. 예시 호스트는 `mcp-ca.agentgate.example`(게이트웨이)와 `auth-ca.agentgate.example`(인가 서버)로 쓴다.

### ADR-1. 최종 사용자 신원: 사업자 로그인 위임

- **결정**: 인가 서버가 로그인 단계를 사업자에게 넘긴다. `IdentityConnector` 인터페이스 하나에 커넥터 두 개를 둔다. MVP는 `signed_handoff`, MVP 직후 `oidc`(PR-19).  (결정 기록 Q1에 따라 `oidc`도 MVP에 들어갔다.)
- **검토한 대안**: (a) OIDC federation만, (b) 사업자 서명 JWT, (c) Agent Gate가 최종 사용자 계정 보유, (d) SDK·위젯.
- **이유**: 직원 5\~50명 SaaS의 상당수는 OIDC IdP가 없다(세션 쿠키 기반 자체 로그인, Firebase Auth 등). handoff는 로그인된 페이지 하나와 JWT 서명 20줄이면 되고 모든 스택에서 동작한다. Auth0·Clerk·Cognito 같은 호스팅 IdP를 쓰는 사업자는 `oidc` 커넥터로 코드 없이 붙는다. (c)는 「Agent Gate 계정 X가 사업자 고객 Y」임을 증명하는 연결 단계가 결국 (a)나 (b)를 다시 요구하고, 비밀번호와 연락처를 우리가 보관하게 된다. (d)는 handoff를 포장한 것이므로 서버용 헬퍼 패키지로 나중에 낸다.
- **결과·트레이드오프**: 사업자가 코드를 조금 써야 한다(handoff). 대신 Agent Gate에는 `external_subject` 문자열 하나만 남는다.
- **되돌리기 비용**: 낮음. 커넥터는 인터페이스 뒤에 있고 `end_users` 스키마는 같다.

handoff 프로토콜(PR-09가 이대로 구현한다):

```text
1. 인가 서버 -> 302  {connect_url}?ag_request=<request_id>
   request_id: 32바이트 난수(base64url), 브라우저의 interaction 쿠키에 묶어 저장, 10분 유효
2. 사업자 서버(자기 로그인 세션 필수) -> JWT 서명 후
   302  https://auth-ca.agentgate.example/handoff/callback?token=<JWT>
3. JWT
   header: alg=HS256 (프로젝트 handoff secret 32바이트)  또는  alg=ES256 + kid (사업자 JWKS URL)
   claims: iss=<project slug>, aud=https://auth-ca.agentgate.example,
           sub=<사업자 시스템의 사용자 ID>, ag_request=<request_id>,
           iat, exp (iat+60초 이하), jti
4. 인가 서버 검증(하나라도 실패하면 거절하고 동의 화면으로 가지 않는다)
   서명 / aud 일치 / exp / jti 미사용(60초간 기록) /
   ag_request가 이 브라우저 쿠키의 진행 중 요청과 일치 / sub 길이 1~255
5. end_users upsert (project_id, external_subject=sub) -> 동의 화면
```

- 돌아오는 요청을 GET 리다이렉트로 둔 이유: interaction 쿠키가 `SameSite=Lax`라서 교차 사이트 POST에는 실리지 않는다.
- `ag_request`를 쿠키에 묶는 이유: 공격자가 자기 계정의 handoff 토큰을 피해자 브라우저에 심는 로그인 CSRF를 막는다.
- `sub`에는 이메일을 넣지 말라고 문서와 콘솔에 명시한다. `@`가 들어 있으면 콘솔에 경고를 띄운다(거절은 하지 않는다).

### ADR-2. 사업자 API 호출 자격 증명: 게이트웨이가 서명하는 사용자 assertion

- **결정**: 호출마다 게이트웨이가 ES256 JWT를 만들어 보낸다. 사업자는 JWKS로 검증하고 `sub`로 사용자를 찾는다. 사용자별 OAuth 토큰은 보관하지 않는다. 사업자 API가 별도 API 키를 요구하면 프로젝트 단위 정적 헤더를 함께 보낸다.
- **검토한 대안**: 사용자별 OAuth 토큰 보관·갱신, RFC 8693 토큰 교환, 프로젝트 API 키만, mTLS.
- **이유**: 사용자별 토큰 보관은 사업자에게 OAuth 서버가 있어야 하고(대상 고객 대부분 없음), 우리 DB가 전 고객의 장기 자격 증명 저장소가 된다. API 키만 쓰면 「누구의 요청인지」를 사업자가 검증할 수 없어 B-02가 그대로 남는다. mTLS는 중소 사업자가 운영하기 어렵다. 서명된 assertion은 저장할 사용자 비밀이 없고, 사업자 쪽 구현이 JWT 검증 미들웨어 15줄이다. MCP 사양의 토큰 전달 금지(클라이언트가 준 토큰을 뒤로 넘기지 않음)도 지킨다.
- **결과·트레이드오프**: 사업자가 미들웨어를 추가해야 한다. 게이트웨이가 서명 키를 갖는다(인가 서버 키와 분리).
- **되돌리기 비용**: 중간. 사업자 쪽 코드가 형식에 의존하므로 클레임 이름은 지금 고정한다.

```text
header: alg=ES256, kid=<key id>, typ=agent-gate+jwt
claims:
  iss        https://mcp-ca.agentgate.example
  aud        <upstream_base_url의 origin>   예: https://api.shop.example
  sub        <end_users.external_subject>
  client_id  <에이전트 클라이언트 ID>
  project    <slug>
  tool       <tool name>
  consent_id <uuid>
  iat, exp(iat+60), jti(=request_id)
JWKS: https://mcp-ca.agentgate.example/.well-known/jwks.json
전송 방식(projects.upstream_auth_mode)
  assertion_bearer (기본)  Authorization: Bearer <JWT>
  assertion_header         Agent-Gate-Assertion: <JWT>  + 정적 헤더(예: X-Api-Key)는 project_secrets에서
```

- **비밀 보관**: 앱 수준 봉투 암호화(envelope encryption). AES-256-GCM, 행마다 난수 nonce, KEK는 Fly secrets의 `AG_KEK_V1`, 행에 `key_version` 기록. 암호화·복호화는 `apps/auth`와 게이트웨이만 한다. 콘솔(Vercel)은 KEK를 갖지 않고 `apps/auth`의 내부 API로 저장을 요청한다. Supabase Vault는 DB 접근만으로 평문을 볼 수 있어 선택하지 않았다. SOC 2 준비 때 KEK를 클라우드 KMS로 옮긴다(스키마 변경 없음).
- **서명 키**: MVP는 Fly secrets에 JWKS(현재 키 + 다음 키)로 둔다. `AS_JWKS`는 `apps/auth`에만, `ASSERTION_JWKS`는 게이트웨이에만 넣는다.

### ADR-3. 인가 서버: `oidc-provider` 기반 `apps/auth`

- **결정**: `oidc-provider` 9.x(확인 시점 9.16.1)를 프로토콜 엔진으로 쓰는 새 앱 `apps/auth`(Express 5, 서버 렌더링 HTML)를 만든다. 지역별 단일 issuer, 프로젝트 구분은 `resource` 파라미터로 한다.
- **검토한 대안**: 직접 구현, Supabase Auth의 OAuth 2.1 서버, Better Auth의 OAuth provider 플러그인, 호스팅 서비스(WorkOS AuthKit, Stytch, Auth0), 프로젝트별 issuer.
- **이유**:
  - 직접 구현은 AI 코딩으로 가장 실수하기 쉬운 영역이다(코드 교환, 토큰 회전, redirect 검증).
  - Supabase Auth OAuth 서버는 베타이고, 사용자가 같은 프로젝트의 `auth.users`여야 한다. 사업자 계정과 전 테넌트의 최종 사용자가 한 테이블에 섞이고, 프로젝트별 audience 분리와 커스텀 신원 위임이 맞지 않는다.
  - 호스팅 서비스는 「자기 사용자」 모델이라 프로젝트별 신원 위임이 어색하고, MAU 과금이 우리 과금 지표와 겹친다.
  - `oidc-provider`는 RFC 8414, 7591, 7009, 8707, 9207을 구현하고 CIMD(draft-03)를 실험 기능으로 제공한다. 동의·로그인 화면은 interaction으로 우리가 그린다.
  - 프로젝트별 issuer는 격리가 더 강하지만 Provider 인스턴스를 테넌트마다 동적으로 만들어야 한다. 단일 issuer + audience 검증으로 같은 보장을 더 단순하게 얻는다.
- **결과·트레이드오프**: `resource` 없는 인가 요청은 프로젝트를 알 수 없어 `invalid_target`으로 거절한다. 사양상 클라이언트는 반드시 보내야 하지만, 안 보내는 클라이언트는 연결되지 않는다(MVP 수용 테스트에서 Claude, Claude Code, MCP Inspector로 확인). CIMD가 실험 기능이라 minor 버전에서 바뀔 수 있으므로 버전을 고정한다.
- **되돌리기 비용**: 중간. issuer URL과 MCP URL은 클라이언트에 저장되므로 바꾸면 전 사용자가 다시 연결해야 한다. 라이브러리 교체는 저장 어댑터 뒤라 가능하다.

필수 설정(PR-08의 완료 기준이 된다):

| 항목 | 값 |
| --- | --- |
| issuer | `https://auth-ca.agentgate.example` |
| 메타데이터 | `/.well-known/oauth-authorization-server`와 `/.well-known/openid-configuration` 둘 다 응답 |
| 메타데이터 필수 값 | `client_id_metadata_document_supported: true`, `token_endpoint_auth_methods_supported`에 `none` 포함, `code_challenge_methods_supported: [S256]`, `authorization_response_iss_parameter_supported: true`, `registration_endpoint`, `revocation_endpoint` |
| 클라이언트 등록 | CIMD 켬(`features.clientIdMetadataDocument`), DCR 켬(하위 호환, IP당 시간당 20회 제한, 30일 미사용 클라이언트 삭제) |
| PKCE | S256 필수 |
| Resource Indicators | 켬. `getResourceServerInfo`가 `resource` URL로 프로젝트를 찾고, 없으면 `invalid_target`. audience = MCP URL 그대로 |
| 액세스 토큰 | JWT(`at+jwt`), 수명 15분, 클레임 `iss`, `aud`, `sub`(= `end_users.id`), `client_id`, `scope`, `consent_id`, `jti` |
| 리프레시 토큰 | 불투명, 회전(재사용 감지 시 grant 전체 폐기), 절대 만료 = 동의 만료 시각 |
| 리프레시 발급 조건 | 클라이언트 metadata의 `grant_types`에 `refresh_token`이 있으면 발급(`offline_access` scope 유무와 무관) |
| redirect URI | 정확히 일치. loopback(`localhost`, `127.0.0.1`)은 포트 무시 |
| 저장 어댑터 | Postgres `oidc_payloads`. 토큰 id는 SHA-256 해시로 저장 |
| 외부 fetch | CIMD 문서·사업자 JWKS·OIDC discovery는 전부 PR-03의 `safeFetch`(5초, 64 KB) |

### ADR-4. 동의 모델: scope는 묶음, 툴 선택은 서버 레코드

- **결정**: OAuth scope는 `tools.read`와 `tools.write` 두 개다. 사용자가 고른 툴 목록, 기간, 이력은 `consents`, `consent_tools`, `consent_events`에 둔다. 게이트웨이는 호출마다 토큰의 `consent_id`로 허용 툴을 확인한다.
- **검토한 대안**: 툴 하나당 scope 하나, 카테고리 scope만, 읽기/쓰기 scope만(툴 선택 없음).
- **이유**: 툴별 scope는 scope 문자열이 길어지고 툴이 바뀔 때마다 클라이언트 재인가가 필요하다. 묶음만 쓰면 「어떤 도구를」 고르게 한다는 제품 약속과 Law 25의 구체적 동의 요구에 못 미친다. 두 층으로 나누면 프로토콜은 단순하고 동의는 세밀하다.
- **결과·트레이드오프**: 액세스 토큰만으로는 권한을 알 수 없어 게이트웨이가 동의 상태를 읽어야 한다(ADR-5의 30초 캐시).
- **되돌리기 비용**: 낮음. 동의 레코드에서 scope 문자열을 다시 만들 수 있다.

세부 규칙:

| 상황 | 처리 |
| --- | --- |
| 동의 화면 기본값 | 읽기 툴은 선택됨, 쓰기 툴은 선택 안 됨. 「Customize」에서 툴 단위로 켜고 끈다. 영어와 프랑스어 제공 |
| 기간 | 1일, 30일, 90일(기본), 1년. 사업자가 `projects.max_consent_days`로 상한 설정 |
| 만료 | 리프레시가 `invalid_grant`로 실패하고 클라이언트가 재인가한다. `consent_events`에 `expired` 기록 |
| 철회 주체 | 최종 사용자(연결 관리 페이지), 사업자(콘솔·API), 클라이언트(RFC 7009). 모두 `revoked_at` 설정 + grant 폐기 |
| 철회 반영 시간 | 30초 이내(게이트웨이 캐시 TTL) |
| 새 툴 추가 | 기존 동의에 자동 포함하지 않는다. 사용자가 연결 관리 페이지에서 권한을 갱신하거나 재인가할 때 보인다 |
| 툴의 `security_hash` 변경 | 툴이 꺼지고 사업자 재검토가 필요하다(B-07). 다시 켜질 때 read→write로 올라갔으면 해당 `consent_tools` 행을 삭제하고 `tool_dropped` 기록 |
| 설명만 변경 | 동의 유지. `tool_revisions`에 이력만 남긴다 |
| 같은 사용자·클라이언트의 재동의 | 기존 동의를 `superseded`로 닫고 새 행을 만든다(활성 동의는 하나) |

### ADR-5. 무상태 게이트웨이, 인스턴스 내 캐시, Fly.io

- **결정**: 무상태를 유지한다. 인스턴스 메모리에 TTL 캐시를 두고 Redis는 쓰지 않는다. Fly.io `yul`(몬트리올)에 게이트웨이 2대, 인가 서버 2대를 둔다.
- **검토한 대안**: Cloud Run(`northamerica-northeast1`), Cloudflare Workers, Redis 캐시, Postgres LISTEN/NOTIFY 무효화.
- **이유**: 게이트웨이는 DNS 고정(`node:dns`, undici `Agent`)이 필요하고 `oidc-provider`는 Node 서버가 필요해 Workers는 맞지 않는다. Cloud Run도 가능하지만 사업자가 허용 목록에 넣을 고정 egress IP를 얻으려면 VPC와 NAT 설정이 더 든다. Fly는 Dockerfile 하나, 지역 고정, 앱 단위 고정 egress IP로 1인 운영에 단순하다.
- **결과·트레이드오프**: 툴 끄기와 동의 철회가 최대 30초 늦게 반영된다(문서에 명시). 인스턴스별 rate limit은 근사치다.
- **되돌리기 비용**: 낮음. 컨테이너라 호스트를 옮기기 쉽다.

| 캐시 | 키 | TTL | 원본 |
| --- | --- | --- | --- |
| 프로젝트 + 켜진 툴 | slug | 30초(만료 후 60초까지 stale 허용) | RPC `gateway_load_project(slug)` 1회 |
| 동의 상태 + 허용 툴 ID | consent\_id | 30초 | RPC `gateway_load_consent(id)` |
| 인가 서버 JWKS | issuer | 10분, 모르는 `kid`면 즉시 재조회(분당 1회 제한) | `jose` `createRemoteJWKSet` |

캐시는 LRU 5,000개 상한이다. 캐시가 차 있으면 툴 호출 한 번의 DB 조회는 0회다.

### ADR-6. 데이터 지역: 지금은 단일 셀, URL에만 지역을 새긴다

- **결정**: MVP는 Supabase 프로젝트 하나(`ca-central-1`, 몬트리올)에 콘솔 데이터와 최종 사용자 데이터를 모두 둔다. 지역은 호스트 이름(`mcp-ca`, `auth-ca`)에 넣고 `projects.data_region`은 `ca`만 허용한다. 데이터 플레인 접근 코드는 `getCell(region)` 함수 하나를 거친다.
- **검토한 대안**: 지금부터 지역별 Supabase 프로젝트 분리, 단일 DB + 지역 컬럼만(호스트 이름에 지역 없음).
- **이유**: 고객이 없는 상태에서 다중 셀은 마이그레이션·배포·모니터링을 세 배로 만든다. 반대로 URL은 클라이언트에 영구 저장되므로 나중에 지역을 넣으면 전 사용자가 재연결해야 한다. 그래서 되돌리기 어려운 것(URL)만 지금 정한다. 몬트리올은 퀘벡 안이라 퀘벡 사업자의 저장 데이터가 주 밖으로 나가지 않는다.
- **결과·트레이드오프**: 미국 고객은 당분간 캐나다에 저장된다(미국 셀은 PR-28). 콘솔·사업자 인증·결제(컨트롤 플레인)는 계속 캐나다 하나에 둔다. 미래 셀에는 최종 사용자·동의·토큰·감사 로그·비밀만 간다.
- **되돌리기 비용**: URL 체계는 높음, 나머지는 낮음.

### ADR-7. PII 마스킹: 결정적 규칙의 층, LLM은 요청 경로 밖

- **결정**: 마스킹은 네 층의 결정적 규칙으로 한다. (1) 키 이름 규칙, (2) 프로젝트별 필드 정책(`mask`, `allow`, `drop`), (3) 검증기가 붙은 값 패턴, (4) 실패 시 차단. 토큰화(가역)는 쓰기 승인과 함께 PR-26에서, LLM은 스펙 업로드 때 필드 정책을 제안하는 용도로만 쓴다.
- **검토한 대안**: 정규식만(현재), 요청마다 LLM 분류, 외부 DLP API, 처음부터 토큰화.
- **이유**: 요청 경로의 LLM은 지연과 비용이 크고, PII를 또 다른 처리자에게 보내며, 같은 입력에 다른 결과를 낸다. 감사 대상 제품은 결과가 재현돼야 한다. 오탐의 대부분은 검증기와 키 문맥으로 사라진다(B-11의 네 사례 모두).
- **결과·트레이드오프**: 자유 텍스트 필드(메모, 메시지)는 미탐이 남는다. 콘솔에서 「비정형 필드」로 표시하고 사업자가 `drop`을 고를 수 있게 한다.
- **되돌리기 비용**: 낮음. 규칙은 `packages/core/pii` 안에 있다.

| 층 | 내용 |
| --- | --- |
| 키 이름 | 키가 `email`, `phone`, `mobile`, `tel`, `ssn`, `sin`, `card`, `pan`, `iban`, `dob`, `birth`, `address`, `postal`, `zip`, `password`, `secret`, `token`을 포함하면 값의 종류(문자열·숫자)와 무관하게 마스킹. 정책에 `allow`가 있으면 제외 |
| 필드 정책 | `projects.masking_policy`: 응답 경로 glob(예: `orders[*].tracking_number`) → `mask` / `allow` / `drop`. 스펙의 `x-agent-gate-pii` 확장도 같은 정책으로 읽는다 |
| 값 패턴 | 이메일(선형 스캐너), 카드(13\~19자리 + Luhn), SIN(9자리 + Luhn), SSN(영역 000·666·9xx 제외), 주민번호(생년월일 유효성), 전화(`+1` 또는 괄호·구분자 형식이고 13자리 이상 숫자열의 일부가 아닐 때) |
| 객체 키 | 키 문자열 자체도 값 패턴으로 검사 |
| 실패 처리 | 마스킹이 예외를 던지거나 200 ms를 넘으면 원문을 돌려주지 않고 툴 오류를 반환 |
| 기본 정책 | SIN, SSN, 카드, 주민번호는 `allow`로 풀 수 없다(Enterprise 계약 제외). 이메일·전화·주소는 사업자가 필드 단위로 `allow` 가능 |

품질 기준: `packages/core/src/pii.corpus.json`에 양성 60건, 음성 60건(B-11 사례 포함)을 두고 CI에서 재현율 95% 이상, 오탐 0건을 요구한다.

### ADR-8. 에이전트 안전: 읽기 전용 MVP, 쓰기는 URL 승인

- **결정**: (1) MVP 게이트웨이는 `access = 'read'` 툴만 서비스한다. (2) 툴 설명은 정리 규칙을 거쳐야 저장된다. (3) 응답은 JSON 구조로만 돌려주고 보이지 않는 문자를 제거한다. (4) 쓰기 승인은 PR-21에서 URL 방식 elicitation으로 Agent Gate 페이지에서 받는다.
- **검토한 대안**: form 방식 elicitation, 쓰기 툴을 확인 없이 허용, 응답에 「신뢰하지 말 것」 문구 삽입.
- **이유**: 응답을 통한 프롬프트 인젝션은 게이트웨이에서 완전히 막을 수 없다. 피해를 줄이는 방법은 인젝션이 할 수 있는 일을 줄이는 것이다. 읽기 전용, 사용자 본인 데이터로 한정(ADR-2), 모델이 대신 누를 수 없는 승인이 그 세 가지다. form 방식은 클라이언트가 그리는 화면이라 우리가 통제하지 못한다. 2026-07-28 사양에서 elicitation은 `input_required` 결과와 재시도로 동작하므로 무상태 게이트웨이와 맞는다.
- **결과·트레이드오프**: MVP 데모는 조회 시나리오만 보여 준다. 승인 페이지는 사용자가 사업자 로그인을 다시 거칠 수 있다.
- **되돌리기 비용**: 낮음.

| 위협 | 대응 |
| --- | --- |
| 설명을 통한 도구 오염 | 저장 전 정리: 제어 문자·zero-width·bidi 문자 제거, URL과 마크다운 링크 제거, 툴 설명 300자·파라미터 설명 120자 상한. 콘솔에 「에이전트가 보는 그대로」 미리보기 |
| 설명 바꿔치기(rug pull) | `text_hash` 변경을 `tool_revisions`와 `admin_events`에 기록. `security_hash` 변경은 ADR-4 규칙 |
| 응답 인젝션 | 결과를 JSON 텍스트 + `structuredContent`로 반환, 문자열 필드 4,000자 상한, 보이지 않는 문자 제거. PR-26에서 응답 스키마에 없는 필드 제거 옵션 |
| 쓰기 남용 | PR-21: `inputRequired.elicitUrl`로 `https://auth-ca.../approve/<id>` 안내. 승인은 인자 해시에 묶이고 10분, 1회용. elicitation 미지원 클라이언트에는 승인 링크를 담은 툴 오류 반환 |
| 열거·대량 조회 | 동의당 분당 60회, 프로젝트당 분당 600회 기본 상한(PR-17), 감사 로그의 `denied` 급증 알림(이후) |

### ADR-9. 프로토콜 버전: 2026-07-28을 기준으로, 2025 클라이언트도 수용

- **결정**: 게이트웨이를 SDK v2(`@modelcontextprotocol/server`, `@modelcontextprotocol/node` 또는 `/express`)로 옮기고 `createMcpHandler`로 2026-07-28을 서비스한다. `legacy: 'stateless'` 기본값으로 2025 계열 클라이언트도 같은 엔드포인트에서 받는다.
- **이유**: 현행 사양은 세션과 `initialize` 핸드셰이크를 없앴고 `server/discover`를 필수로 했다. 지금 구조가 이미 요청당 서버 생성이라 이전 비용이 작다. 인증 코드를 v1 위에 쌓은 뒤 옮기면 두 번 일한다.
- **구현 메모**: `tools/list` 결과에 `ttlMs: 30000`, `cacheScope: 'private'`(동의별로 목록이 다름)을 넣고 이름순 정렬을 유지한다.
- **되돌리기 비용**: 낮음.

### ADR-10. 조직 모델을 지금 넣는다

- **결정**: `organizations`, `organization_members`를 만들고 `projects.org_id`로 소유를 옮긴다. 가입 시 개인 조직을 자동 생성한다. 역할은 `owner`, `admin`, `member` 세 개만 두고 MVP는 owner만 쓴다.
- **이유**: 동의·감사·비밀 테이블이 늘어난 뒤 바꾸면 모든 RLS 정책과 헬퍼를 다시 쓴다(B-19). 결제도 조직에 붙는다.
- **되돌리기 비용**: 지금은 낮고, 미루면 높다.

### ADR-11. URL 체계는 한 번 정하고 바꾸지 않는다

| 용도 | URL |
| --- | --- |
| MCP 엔드포인트(= OAuth `resource`, 토큰 `aud`) | `https://mcp-ca.agentgate.example/mcp/<slug>` |
| Protected Resource Metadata | `https://mcp-ca.agentgate.example/.well-known/oauth-protected-resource/mcp/<slug>` |
| assertion JWKS | `https://mcp-ca.agentgate.example/.well-known/jwks.json` |
| 인가 서버 issuer | `https://auth-ca.agentgate.example` |
| 연결 관리(최종 사용자) | `https://auth-ca.agentgate.example/connections?project=<slug>` |

- `slug`는 생성 후 변경 불가로 만든다(DB 트리거). 프로젝트 삭제 후에도 slug를 재사용하지 않는다(`retired_slugs`).
- 커스텀 도메인은 PR-30에서 별도 `resource`로 추가한다. 기존 URL은 유지한다.

### ADR-12. 사업자 API 도메인 소유 확인

- **결정**: MVP는 `https` 강제와 호출 상한만 둔다. 셀프서비스 공개 전(PR-24)에 `https://<host>/.well-known/agent-gate-verification.txt` 또는 DNS TXT로 소유를 확인하고, 미확인 프로젝트는 일 1,000회로 제한한다.
- **이유**: 소유 확인이 없으면 게이트웨이 IP로 제3자 API를 두드리는 프록시가 된다(B-09). MVP 고객은 직접 온보딩하므로 뒤로 미뤄도 된다.
- **되돌리기 비용**: 낮음.

### ADR-13. 감사 로그: 월 파티션, 추가 전용, 비동기 배치 쓰기

- **결정**: `audit_logs`를 `created_at` 월 단위 범위 파티션으로 다시 만든다. UPDATE·DELETE는 트리거로 막고 보존 작업만 전용 함수로 지운다. 게이트웨이는 메모리 큐에 넣고 1초 또는 100건마다 배치로 쓴다. 큐가 5,000건을 넘으면 툴 호출을 503으로 거절한다.
- **이유**: 감사 로그가 판매 기능이므로 「로그 없이 호출만 성공」하는 상태를 만들지 않는다. 동기 쓰기는 호출마다 지연을 더한다.
- **결과·트레이드오프**: 인스턴스가 비정상 종료하면 최대 1초 분량을 잃는다. SOC 2 단계에서 내구성 있는 큐로 바꾼다.
- **되돌리기 비용**: 낮음.

### ADR-14. subject-bound 파라미터

- **결정**: 툴의 파라미터에 `bound: 'subject'`를 지정할 수 있다. 지정된 파라미터는 입력 스키마에서 빠지고 게이트웨이가 `external_subject`로 채운다. 스펙 업로드 때 이름이 `userId`, `user_id`, `customerId`, `customer_id`, `accountId`, `account_id`, `me`인 경로·헤더·쿼리 파라미터를 후보로 표시하고 사업자가 확정한다.
- **이유**: 사업자 API가 assertion을 검증하더라도 `/users/{userId}/orders`가 경로의 ID를 그대로 믿는 경우가 흔하다. 게이트웨이에서 한 번 더 막는다.
- **되돌리기 비용**: 낮음.

### ADR-15. 과금 지표의 정의

- **결정**: MAU = 한 달(UTC) 동안 `status = 'ok'`인 툴 호출이 1회 이상 있는 서로 다른 `end_user_id` 수. 호출 수 = `status in ('ok','error')`인 행 수(`denied` 제외). `usage_monthly`에 매일 집계한다(PR-23).
- **이유**: 지금 정의해야 감사 로그 컬럼과 인덱스가 맞는다.
- **되돌리기 비용**: 낮음(결제 전까지).

## D. 목표 아키텍처

구성 요소는 다섯 개이고 큐·Redis·별도 비밀 저장소는 MVP에 없다. 최종 사용자 데이터가 지나가는 것은 `apps/auth`와 `apps/gateway`뿐이다.

| 구성 요소 | 역할 | 배포 | 가진 비밀 |
| --- | --- | --- | --- |
| `apps/web` 콘솔 | 사업자 로그인, 프로젝트·툴·정책 설정, 동의·감사 조회 | Vercel, 함수 지역 `yul1` | Supabase publishable key만 |
| `apps/auth` 인가 서버 | OAuth 2.1 엔드포인트, handoff·OIDC 로그인, 동의 화면, 연결 관리, 비밀 저장 내부 API | Fly.io `yul`, 2대 | `AS_JWKS`, `AG_KEK_V1`, service role key |
| `apps/gateway` 게이트웨이 | MCP 엔드포인트, 토큰 검증, 동의 확인, 사업자 API 호출, 마스킹, 감사 | Fly.io `yul`, 2대, 고정 egress IP | `ASSERTION_JWKS`, `AG_KEK_V1`, service role key |
| `packages/core` | OpenAPI 변환, 요청 생성, PII, `safeFetch`, 암호화 유틸 | 라이브러리 | 없음 |
| Supabase Postgres | 모든 영속 데이터, 콘솔 사용자 인증(Supabase Auth) | `ca-central-1` | 암호문만 저장 |

```text
   사업자(브라우저)                에이전트 클라이언트(Claude 등)          최종 사용자(브라우저)
        |                              |            |                         |
        v                              | MCP        | OAuth                   | 로그인·동의·철회
 +--------------+                      v            v                         v
 | apps/web     |              +----------------+  +--------------------------------+
 | (Vercel yul1)|              | apps/gateway   |  | apps/auth  (oidc-provider)     |
 +------+-------+              | mcp-ca.*       |  | auth-ca.*                      |
        | RLS(사용자 JWT)       +--+----------+--+  +---+-----------------+----------+
        |    내부 API(비밀 저장)   |          |          |                 | 302 handoff
        |  ------------------------|----------|--------> |                 v
        v                          v          |          v          +----------------+
 +---------------------------------------+    |   (JWKS 조회)       | 사업자 웹앱    |
 | Supabase Postgres  ca-central-1       |<---+--------+           | connect_url    |
 | 컨트롤: orgs, projects, tools, specs  |    |                    +----------------+
 | 데이터: end_users, consents, oidc_*,  |    | HTTPS + assertion JWT
 |         audit_logs, project_secrets   |    v
 +---------------------------------------+  +----------------+
                                            | 사업자 API     |
                                            | (JWKS로 검증)  |
                                            +----------------+
```

### D-1. 사업자 온보딩 → 스펙 업로드 → 툴 공개

1. 사업자가 콘솔에 가입한다. 트리거가 `profiles`, 개인 `organizations`, `organization_members(owner)`를 만든다.
2. 프로젝트를 만든다(name, slug, `upstream_base_url`, 지역은 `ca` 고정). 콘솔이 MCP URL을 보여 준다.
3. OpenAPI 스펙을 올린다. 서버 액션이 `parseSpec` → `generateTools`(예산·정리 규칙 적용) → RPC `apply_spec()`을 호출한다. 한 트랜잭션에서 `api_specs` 새 버전, `tools` upsert(`operation_key` 기준), `tool_revisions` 기록, 사라진 툴 삭제가 일어난다.
4. 신원 연결을 설정한다. handoff면 `connect_url`을 입력하고 「Generate secret」을 누른다. 콘솔이 `apps/auth` 내부 API를 호출해 secret을 만들고 한 번만 보여 준다.
5. 사업자가 자기 서버에 두 가지를 넣는다: handoff 라우트(ADR-1)와 assertion 검증 미들웨어(ADR-2). 콘솔의 「Test connection」이 테스트 assertion으로 `GET {upstream_base_url}`의 지정 경로를 호출해 200을 확인한다.
6. subject-bound 파라미터 후보를 확정하고(ADR-14), 마스킹 정책을 검토하고, 읽기 툴을 켠다.
7. 프로젝트 상태가 `ready`가 되는 조건: 신원 연결 설정됨, 테스트 호출 성공, 켜진 툴 1개 이상.

### D-2. MCP URL 추가 → OAuth 발견 → 동의 → 토큰

1. 사용자가 Claude에 `https://mcp-ca.agentgate.example/mcp/<slug>`를 추가한다.
2. 클라이언트가 토큰 없이 MCP 요청을 보낸다. 게이트웨이가 `401`과 `WWW-Authenticate: Bearer resource_metadata="https://mcp-ca.agentgate.example/.well-known/oauth-protected-resource/mcp/<slug>", scope="tools.read"`를 돌려준다.
3. 클라이언트가 PRM을 읽는다: `resource`(MCP URL과 정확히 일치), `authorization_servers: ["https://auth-ca.agentgate.example"]`, `scopes_supported: ["tools.read"]`, `bearer_methods_supported: ["header"]`.
4. 클라이언트가 인가 서버 메타데이터를 읽고, CIMD(지원 시) 또는 DCR로 클라이언트 ID를 정한다.
5. 브라우저가 `/auth?response_type=code&client_id=…&redirect_uri=…&code_challenge=…&code_challenge_method=S256&resource=<MCP URL>&scope=tools.read&state=…`로 이동한다.
6. 인가 서버가 `resource`로 프로젝트를 찾는다. 없거나 `ready`가 아니면 오류. 클라이언트 metadata(CIMD면 `safeFetch`로 조회)와 redirect URI를 검증한다.
7. 로그인 interaction: 프로젝트의 커넥터로 위임한다(handoff면 ADR-1의 1\~5단계). 결과는 `end_users.id`.
8. 동의 interaction: 프로젝트 이름, 클라이언트 이름과 redirect 호스트(loopback이면 경고), 읽기 툴 목록, 기간 선택, 마스킹 안내를 보여 준다. 승인하면 한 트랜잭션에서 `consents`, `consent_tools`, `consent_events(granted)`를 쓰고 oidc-provider Grant를 만든다(`consents.oidc_grant_id`).
9. 인가 서버가 `redirect_uri?code=…&state=…&iss=https://auth-ca.agentgate.example`로 돌려보낸다.
10. 클라이언트가 `/token`에 `code`, `code_verifier`, `resource`를 보낸다. 응답: 액세스 토큰(JWT, 15분)과 리프레시 토큰(회전).
11. 클라이언트가 토큰으로 MCP 요청을 다시 보낸다.

### D-3. 툴 호출

각 단계의 실패는 표시한 HTTP 상태 또는 툴 오류로 끝나고, 4단계 이후의 실패는 모두 감사 로그에 남는다.

1. **요청 수신**: 본문 100 KB 상한, `request_id` 생성. 프로젝트 조회(캐시). 없으면 404.
2. **토큰 검증**: `Authorization: Bearer` 없음 → 401 + `WWW-Authenticate`. JWT 서명(JWKS), `iss`, `exp`, `aud == 이 MCP URL` 중 하나라도 실패 → 401.
3. **동의 확인**: `consent_id`로 동의 조회(캐시). 프로젝트 불일치, `revoked_at` 있음, 만료 → 401(`invalid_token`).
4. **메서드 처리**: `tools/list`는 「프로젝트에서 켜짐 ∩ 동의에 포함 ∩ `access = 'read'`」인 툴만 반환한다. `tools/call`은 5단계로 간다.
5. **툴 권한**: 툴이 위 교집합에 없으면 툴 오류 + 감사 `denied`(`tool_not_granted`). scope 부족이면 403 + `insufficient_scope`.
6. **한도**: 동의당·프로젝트당 토큰 버킷. 초과 시 툴 오류 + `denied`(`rate_limited`).
7. **인자 검증**: Ajv로 입력 스키마 검증. subject-bound 파라미터는 인자에서 무시하고 `external_subject`로 채운다.
8. **요청 생성**: `buildUpstreamRequest`. 헤더 규칙 적용(B-12).
9. **자격 증명 부착**: assertion JWT 서명(60초). `upstream_auth_mode`에 따라 헤더 설정. 정적 헤더가 있으면 복호화해 추가(복호화 결과는 5분 메모리 캐시).
10. **호출**: `safeFetch`(https, DNS 고정, 리다이렉트 미추종, 15초, 1 MB).
11. **응답 처리**: JSON 파싱 → 필드 정책(`drop`) → 마스킹 → 문자열 길이 상한 → 보이지 않는 문자 제거. 마스킹 실패는 오류로 처리한다.
12. **감사**: 큐에 한 행(`status`, `http_status`, `latency_ms`, `masked_counts`, 크기). 인자와 응답 값은 넣지 않는다.
13. **응답**: 2xx면 결과, 그 외에는 상태 코드와 2 KB로 자른 마스킹된 본문을 담은 툴 오류.

### D-4. 동의 철회

1. 진입점은 세 가지다. 최종 사용자: `auth-ca…/connections?project=<slug>`에서 handoff 로그인 후 목록에서 Revoke. 사업자: 콘솔의 Consents 화면 또는 `DELETE /v1/projects/<slug>/consents/<id>`(프로젝트 API 키). 클라이언트: `/token/revocation`.
2. `apps/auth`가 한 트랜잭션에서 `consents.revoked_at`, `revoked_by`를 쓰고 `consent_events(revoked)`를 추가한다.
3. oidc-provider Grant를 삭제해 리프레시 토큰과 발급된 토큰 기록을 폐기한다(`revokeByGrantId`).
4. 게이트웨이는 30초 안에 캐시가 만료돼 3단계 검사에서 401을 돌려준다. 클라이언트의 리프레시는 `invalid_grant`로 실패한다.
5. 사용자가 사업자 서비스에서 탈퇴하면 사업자가 `DELETE /v1/projects/<slug>/end-users/<external_subject>`를 호출한다. 해당 사용자의 모든 동의가 같은 절차로 철회된다.

### D-5. 열람·삭제 요청

Agent Gate는 사업자의 처리자(service provider)이므로 요청은 사업자를 거쳐 들어온다. 최종 사용자가 Agent Gate에 직접 요청하면 해당 사업자에게 전달한다.

1. 사업자가 콘솔 또는 `POST /v1/projects/<slug>/dsr`로 요청을 만든다(`kind: access | delete`, `external_subject`). `dsr_requests`에 `pending`으로 기록한다.
2. **열람**: 작업이 해당 사용자의 `end_users` 행, `consents`와 `consent_events` 전체, `audit_logs`(보존 기간 내)를 JSON 파일 하나로 만든다. 콘솔에서 24시간 유효한 링크로 내려받는다. 완료 시 `status = completed`.
3. **삭제**: D-4의 절차로 모든 동의를 철회한다. `end_users.external_subject`를 `deleted:<uuid>`로 바꾸고 `deleted_at`을 쓴다. `consent_events`와 `audit_logs`는 행을 유지하되 이제 어떤 사업자 사용자와도 연결되지 않는다.
4. 감사 로그 행 자체의 삭제를 요구받으면 `audit_purge_end_user(project_id, end_user_id)` 함수로 지우고 `admin_events`에 건수를 남긴다.
5. 처리 기한 목표는 접수 후 7일이다. 사업자의 법정 기한(PIPEDA·Law 25는 30일, CCPA는 45일) 안에 여유를 둔다.

## E. 데이터 모델

MVP 시점의 스키마는 테이블 18개이고 이후 4개가 더해진다. 기존 8개 중 3개(`projects`, `tools`, `end_users`)를 바꾸고 3개(`oauth_clients`, `consents`, `audit_logs`)는 비어 있으므로 다시 만든다. 아래 SQL 초안은 기존 마이그레이션 2개 위에 PostgreSQL 16에서 실제로 적용해 봤고, 테넌트 격리·slug 불변·지역 제약·추가 전용·파티션 RLS 검사가 통과했다(Supabase의 `auth` 스키마와 역할은 스텁으로 대체).

### 최종 스키마

| 테이블 | 핵심 컬럼 | 인덱스·제약 | 쓰기 주체 | 변경 |
| --- | --- | --- | --- | --- |
| `profiles` | id, display\_name, company\_name | PK | 본인 | 유지 |
| `organizations` | id, name, plan | PK | 서비스 롤 | 신규(PR-04) |
| `organization_members` | org\_id, user\_id, role | PK(org\_id, user\_id), (user\_id) | 서비스 롤 | 신규(PR-04) |
| `projects` | + org\_id, status, deleted\_at, upstream\_auth\_mode, max\_consent\_days, masking\_policy, upstream\_verified\_at | (org\_id), `data_region = 'ca'`, slug 불변 트리거 | 조직 멤버 | 변경(PR-04) |
| `retired_slugs` | slug, retired\_at | PK | 트리거 | 신규(PR-04) |
| `admin_events` | org\_id, project\_id, actor\_user\_id, action, target, detail | (org\_id, created\_at desc), 추가 전용 | 서비스 롤 | 신규(PR-04) |
| `api_specs` | project\_id, version, source, warnings | unique(project\_id, version) | 조직 멤버(`apply_spec`) | 유지 |
| `tools` | + operation\_key, security\_hash, text\_hash, needs\_review, tags, bound\_params, response\_schema | unique(project\_id, operation\_key), unique(project\_id, name), 부분 인덱스(enabled) | 조직 멤버 | 변경(PR-06) |
| `tool_revisions` | tool\_id, spec\_id, security\_hash, text\_hash, snapshot | (tool\_id, created\_at desc) | `apply_spec` | 신규(PR-06) |
| `project_identity_connectors` | project\_id, kind, connect\_url, handoff\_alg, handoff\_jwks\_url, oidc\_issuer, oidc\_client\_id | PK(project\_id) | `apps/auth` | 신규(PR-09) |
| `project_secrets` | project\_id, kind, name, key\_version, nonce, ciphertext | unique(project\_id, kind, name), 정책 없음 | `apps/auth` | 신규(PR-09) |
| `end_users` | project\_id, external\_subject, + deleted\_at | unique(project\_id, external\_subject) | `apps/auth` | 변경 |
| `oauth_clients` | client\_id, kind, client\_name, redirect\_hosts, verified, last\_seen\_at | unique(client\_id). project\_id 제거(전역) | `apps/auth` | 재작성(PR-08) |
| `consents` | project\_id, end\_user\_id, oauth\_client\_id, oidc\_grant\_id, scopes, status, expires\_at, revoked\_at, revoked\_by, policy\_version, locale | 부분 unique(end\_user\_id, oauth\_client\_id) where active, (project\_id, created\_at desc) | `apps/auth` | 재작성(PR-10) |
| `consent_tools` | consent\_id, tool\_id, security\_hash | PK(consent\_id, tool\_id), (tool\_id) | `apps/auth` | 신규(PR-10) |
| `consent_events` | project\_id, consent\_id, end\_user\_id, event, actor, detail | (consent\_id, created\_at), (project\_id, end\_user\_id, created\_at), 추가 전용 | `apps/auth` | 신규(PR-10) |
| `oidc_payloads` | kind, id(해시), payload, grant\_id, uid, expires\_at, consumed\_at | PK(kind, id), (grant\_id), (uid), (expires\_at), 정책 없음 | `apps/auth` | 신규(PR-08) |
| `audit_logs` | created\_at, project\_id, consent\_id, end\_user\_id, oauth\_client\_id, tool\_id, tool\_name, access, status, reason, http\_status, latency\_ms, upstream\_ms, response\_bytes, masked\_counts, request\_id | 월 범위 파티션, (project\_id, created\_at desc), (project\_id, end\_user\_id, created\_at desc), 추가 전용 | 게이트웨이 | 재작성(PR-14) |
| `dsr_requests` | project\_id, external\_subject, kind, status, requested\_by, completed\_at, result | (project\_id, created\_at desc) | `apps/auth` | 신규(PR-20) |
| `project_api_keys`, `usage_monthly`, `approvals` | PR-20, PR-23, PR-21에서 정의 |  |  | 이후 |

### RLS 원칙

1. 모든 테이블에 RLS를 켠다. 정책이 없는 테이블(`project_secrets`, `oidc_payloads`, `retired_slugs`)은 서비스 롤만 접근한다.
2. 콘솔 사용자는 `is_org_member(org_id)` 또는 `is_project_member(project_id)`로만 판정한다. 정책에서 테이블을 직접 조인하지 않는다.
3. 최종 사용자 관련 테이블(`end_users`, `consents`, `consent_*`, `audit_logs`)은 조직 멤버에게 SELECT만 준다. 쓰기는 `apps/auth`와 게이트웨이의 서비스 롤이다.
4. SECURITY DEFINER 함수는 `search_path = ''`를 지정하고 `public`·`anon`의 EXECUTE를 회수한다. 게이트웨이용 RPC는 `authenticated`도 회수한다.
5. 파티션 테이블은 파티션마다 RLS를 켠다(`audit_ensure_partition`이 처리). 켜지 않으면 API로 파티션을 직접 읽을 수 있다.

### 감사 로그 보존과 파티셔닝

- 파티션은 월 단위다. 매월 25일 `pg_cron`이 `audit_ensure_partition(다음 달)`을 실행한다. 마이그레이션이 4개월분을 미리 만든다.
- 보존 기간은 요금제를 따른다(Starter 30일, Growth 1년). 매일 03:00 UTC에 프로젝트별로 `audit_purge(project_id, now() - 보존 기간)`을 실행한다.
- 13개월이 지난 파티션은 통째로 DROP한다. 모든 요금제의 상한이 1년이기 때문이다.
- `reason`은 정해진 코드만 받는다(`^[a-z0-9_]{1,40}$`). 사업자 API의 오류 문구는 저장하지 않는다.
- 프로젝트를 지워도(소프트 삭제) 감사 로그는 보존 기간까지 남는다. FK를 걸지 않은 이유다.

### 비밀과 키의 위치

| 대상 | 위치 | 비고 |
| --- | --- | --- |
| handoff secret, OIDC client secret, 사업자 API 정적 헤더 | `project_secrets`(AES-256-GCM 암호문) | KEK는 Fly secrets `AG_KEK_V1` |
| 인가 서버 서명 키 | Fly secrets `AS_JWKS`(`apps/auth`만) | 현재 키 + 다음 키, 90일 주기 교체 |
| assertion 서명 키 | Fly secrets `ASSERTION_JWKS`(게이트웨이만) | 같은 주기 |
| 리프레시 토큰, 인가 코드 | `oidc_payloads`에 SHA-256 해시로 | 원문은 저장하지 않는다 |
| Supabase service role key | Fly secrets(`apps/auth`, 게이트웨이) | 콘솔에는 넣지 않는다 |

### 마이그레이션 SQL 초안

네 파일로 나눈다. 같은 내용을 `agent_gate_migrations_draft.sql`로 대화에 첨부했다.

```sql
-- 20261212000000_orgs_and_hardening.sql   (PR-04)
create type public.org_role as enum ('owner', 'admin', 'member');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  plan text not null default 'free' check (plan in ('free', 'starter', 'growth', 'enterprise')),
  created_at timestamptz not null default now()
);

create table public.organization_members (
  org_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.org_role not null default 'member',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id);

alter table public.projects
  add column org_id uuid references public.organizations (id) on delete restrict,
  add column status text not null default 'draft' check (status in ('draft', 'ready', 'suspended', 'deleted')),
  add column deleted_at timestamptz,
  add column upstream_auth_mode text not null default 'assertion_bearer'
    check (upstream_auth_mode in ('assertion_bearer', 'assertion_header')),
  add column max_consent_days integer not null default 365 check (max_consent_days between 1 and 365),
  add column masking_policy jsonb not null default '{"rules": []}',
  add column upstream_verified_at timestamptz;

-- Backfill: one personal organization per existing user.
do $$
declare
  r record;
  v_org uuid;
begin
  for r in select id from auth.users loop
    insert into public.organizations (name) values ('Personal') returning id into v_org;
    insert into public.organization_members (org_id, user_id, role) values (v_org, r.id, 'owner');
    update public.projects set org_id = v_org where owner_id = r.id;
  end loop;
end $$;

alter table public.projects alter column org_id set not null;
create index projects_org_id_idx on public.projects (org_id);

-- B-06: only the region that really exists can be stored.
alter table public.projects add constraint projects_region_available check (data_region = 'ca');

-- New sign-ups get a profile and a personal organization.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  insert into public.profiles (id, display_name)
  values (new.id, new.raw_user_meta_data ->> 'display_name');
  insert into public.organizations (name) values ('Personal') returning id into v_org;
  insert into public.organization_members (org_id, user_id, role) values (v_org, new.id, 'owner');
  return new;
end;
$$;

create or replace function public.is_org_member(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members
    where org_id = p_org_id and user_id = (select auth.uid())
  );
$$;

create or replace function public.is_project_member(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.projects p
    join public.organization_members m on m.org_id = p.org_id
    where p.id = p_project_id and m.user_id = (select auth.uid())
  );
$$;

-- Existing child-table policies call is_project_owner(); keep the name, change the rule.
create or replace function public.is_project_owner(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_project_member(p_project_id);
$$;

-- B-22
revoke execute on function public.is_org_member(uuid) from public, anon;
revoke execute on function public.is_project_member(uuid) from public, anon;
revoke execute on function public.is_project_owner(uuid) from public, anon;
grant execute on function public.is_org_member(uuid) to authenticated, service_role;
grant execute on function public.is_project_member(uuid) to authenticated, service_role;
grant execute on function public.is_project_owner(uuid) to authenticated, service_role;

drop policy "projects: read own" on public.projects;
drop policy "projects: insert own" on public.projects;
drop policy "projects: update own" on public.projects;
drop policy "projects: delete own" on public.projects;
create policy "projects: member read" on public.projects
  for select to authenticated using (public.is_org_member(org_id));
create policy "projects: member insert" on public.projects
  for insert to authenticated with check (public.is_org_member(org_id));
create policy "projects: member update" on public.projects
  for update to authenticated using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
-- No delete policy: projects are soft-deleted (status = 'deleted') by a server action.

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
create policy "organizations: member read" on public.organizations
  for select to authenticated using (public.is_org_member(id));
create policy "organization_members: member read" on public.organization_members
  for select to authenticated using (public.is_org_member(org_id));

-- ADR-11: slugs never change and are never reused.
create table public.retired_slugs (
  slug text primary key,
  retired_at timestamptz not null default now()
);
alter table public.retired_slugs enable row level security;

create or replace function public.projects_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.slug <> old.slug then
      raise exception 'project slug is immutable';
    end if;
    if new.status = 'deleted' and old.status <> 'deleted' then
      insert into public.retired_slugs (slug) values (old.slug) on conflict do nothing;
      new.deleted_at = now();
    end if;
    return new;
  end if;
  if exists (select 1 from public.retired_slugs where slug = new.slug) then
    raise exception 'project slug is retired';
  end if;
  return new;
end;
$$;
create trigger projects_guard before insert or update on public.projects
  for each row execute function public.projects_guard();

-- Console changes that matter for audits (SOC 2 evidence).
create table public.admin_events (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  project_id uuid,
  actor_user_id uuid,
  action text not null check (action ~ '^[a-z0-9_.]{1,60}$'),
  target text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index admin_events_org_created_idx on public.admin_events (org_id, created_at desc);
alter table public.admin_events enable row level security;
create policy "admin_events: member read" on public.admin_events
  for select to authenticated using (public.is_org_member(org_id));
```

```sql
-- 20261213000000_tool_identity.sql   (PR-06)
alter table public.tools
  add column operation_key text,
  add column security_hash text,
  add column text_hash text,
  add column needs_review boolean not null default false,
  add column tags text[] not null default '{}',
  add column bound_params jsonb not null default '[]',
  add column response_schema jsonb;

update public.tools set operation_key = method || ' ' || path where operation_key is null;
alter table public.tools alter column operation_key set not null;
alter table public.tools add constraint tools_project_operation_key unique (project_id, operation_key);

create table public.tool_revisions (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects (id) on delete cascade,
  tool_id uuid not null references public.tools (id) on delete cascade,
  spec_id uuid references public.api_specs (id) on delete set null,
  security_hash text not null,
  text_hash text not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);
create index tool_revisions_tool_idx on public.tool_revisions (tool_id, created_at desc);
alter table public.tool_revisions enable row level security;
create policy "tool_revisions: member read" on public.tool_revisions
  for select to authenticated using (public.is_project_member(project_id));
```

```sql
-- 20261214000000_auth_data_plane.sql   (PR-08, PR-09, PR-10)
-- The old oauth_clients, consents and audit_logs tables are empty: rebuild them.
drop table public.audit_logs;
drop table public.consents;
drop table public.oauth_clients;

alter table public.end_users add column deleted_at timestamptz;

create table public.project_identity_connectors (
  project_id uuid primary key references public.projects (id) on delete cascade,
  kind text not null check (kind in ('signed_handoff', 'oidc')),
  connect_url text check (connect_url ~ '^https?://'),
  handoff_alg text check (handoff_alg in ('HS256', 'ES256')),
  handoff_jwks_url text check (handoff_jwks_url ~ '^https://'),
  oidc_issuer text check (oidc_issuer ~ '^https://'),
  oidc_client_id text,
  updated_at timestamptz not null default now()
);
alter table public.project_identity_connectors enable row level security;
create policy "project_identity_connectors: member read" on public.project_identity_connectors
  for select to authenticated using (public.is_project_member(project_id));

-- Encrypted with AES-256-GCM by apps/auth. No policies: service role only.
create table public.project_secrets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('handoff_hs256', 'oidc_client_secret', 'upstream_header')),
  name text not null default '',
  key_version smallint not null,
  nonce bytea not null,
  ciphertext bytea not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (project_id, kind, name)
);
alter table public.project_secrets enable row level security;

-- Agent clients are global (a CIMD client_id is a URL shared by every project).
create table public.oauth_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  kind text not null check (kind in ('cimd', 'dcr', 'static')),
  client_name text,
  redirect_hosts text[] not null default '{}',
  verified boolean not null default false,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
alter table public.oauth_clients enable row level security;
create policy "oauth_clients: signed-in read" on public.oauth_clients
  for select to authenticated using (true);

create table public.consents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete restrict,
  end_user_id uuid not null references public.end_users (id) on delete restrict,
  oauth_client_id uuid not null references public.oauth_clients (id) on delete restrict,
  oidc_grant_id text unique,
  scopes text[] not null check (scopes <@ array['tools.read', 'tools.write']),
  status text not null default 'active' check (status in ('active', 'revoked', 'expired', 'superseded')),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by text check (revoked_by in ('user', 'business', 'client', 'system')),
  policy_version text not null,
  locale text not null default 'en',
  created_at timestamptz not null default now()
);
create unique index consents_one_active_idx on public.consents (end_user_id, oauth_client_id)
  where status = 'active';
create index consents_project_created_idx on public.consents (project_id, created_at desc);

create table public.consent_tools (
  consent_id uuid not null references public.consents (id) on delete cascade,
  tool_id uuid not null references public.tools (id) on delete cascade,
  security_hash text not null,
  primary key (consent_id, tool_id)
);
create index consent_tools_tool_idx on public.consent_tools (tool_id);

create table public.consent_events (
  id bigint generated always as identity primary key,
  project_id uuid not null,
  consent_id uuid not null,
  end_user_id uuid not null,
  event text not null check (event in ('granted', 'updated', 'revoked', 'expired', 'superseded', 'tool_dropped')),
  actor text not null check (actor in ('user', 'business', 'client', 'system')),
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index consent_events_consent_idx on public.consent_events (consent_id, created_at);
create index consent_events_project_user_idx on public.consent_events (project_id, end_user_id, created_at);

alter table public.consents enable row level security;
alter table public.consent_tools enable row level security;
alter table public.consent_events enable row level security;
create policy "consents: member read" on public.consents
  for select to authenticated using (public.is_project_member(project_id));
create policy "consent_tools: member read" on public.consent_tools
  for select to authenticated using (
    exists (select 1 from public.consents c where c.id = consent_id and public.is_project_member(c.project_id))
  );
create policy "consent_events: member read" on public.consent_events
  for select to authenticated using (public.is_project_member(project_id));

-- oidc-provider storage (sessions, interactions, codes, refresh tokens, grants, DCR clients).
-- No policies: service role only. `id` holds a SHA-256 hash, never the raw token.
create table public.oidc_payloads (
  kind text not null,
  id text not null,
  payload jsonb not null,
  grant_id text,
  user_code text,
  uid text,
  expires_at timestamptz,
  consumed_at timestamptz,
  primary key (kind, id)
);
create index oidc_payloads_grant_idx on public.oidc_payloads (grant_id) where grant_id is not null;
create index oidc_payloads_uid_idx on public.oidc_payloads (uid) where uid is not null;
create index oidc_payloads_expires_idx on public.oidc_payloads (expires_at);
alter table public.oidc_payloads enable row level security;
```

```sql
-- 20261215000000_audit_logs.sql   (PR-14; gateway_load_project is created in PR-11)
create sequence public.audit_logs_id_seq;

create table public.audit_logs (
  id bigint not null default nextval('public.audit_logs_id_seq'),
  created_at timestamptz not null default now(),
  project_id uuid not null,
  consent_id uuid,
  end_user_id uuid,
  oauth_client_id uuid,
  tool_id uuid,
  tool_name text not null,
  access public.tool_access,
  status public.audit_status not null,
  reason text check (reason is null or reason ~ '^[a-z0-9_]{1,40}$'),
  http_status integer,
  latency_ms integer,
  upstream_ms integer,
  response_bytes integer,
  masked_counts jsonb not null default '{}',
  request_id text not null,
  primary key (id, created_at)
) partition by range (created_at);

create index audit_logs_project_created_idx on public.audit_logs (project_id, created_at desc);
create index audit_logs_project_user_idx on public.audit_logs (project_id, end_user_id, created_at desc);
alter table public.audit_logs enable row level security;
create policy "audit_logs: member read" on public.audit_logs
  for select to authenticated using (public.is_project_member(project_id));

create or replace function public.audit_ensure_partition(p_month date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from date := date_trunc('month', p_month)::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_name text := 'audit_logs_' || to_char(v_from, 'YYYY_MM');
begin
  execute format(
    'create table if not exists public.%I partition of public.audit_logs for values from (%L) to (%L)',
    v_name, v_from, v_to
  );
  -- Partitions are reachable directly through the API: deny by default.
  execute format('alter table public.%I enable row level security', v_name);
end;
$$;
revoke execute on function public.audit_ensure_partition(date) from public, anon, authenticated;

select public.audit_ensure_partition((now() + make_interval(months => n))::date)
from generate_series(0, 3) as n;

-- Append-only tables. Retention and erasure go through audit_purge() only.
create or replace function public.forbid_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and current_setting('agent_gate.allow_purge', true) = 'on' then
    return old;
  end if;
  raise exception '% is append-only', tg_table_name;
end;
$$;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function public.forbid_mutation();
create trigger consent_events_append_only before update or delete on public.consent_events
  for each row execute function public.forbid_mutation();
create trigger admin_events_append_only before update or delete on public.admin_events
  for each row execute function public.forbid_mutation();

create or replace function public.audit_purge(p_project_id uuid, p_before timestamptz, p_end_user_id uuid default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
begin
  perform set_config('agent_gate.allow_purge', 'on', true);
  delete from public.audit_logs
  where project_id = p_project_id
    and created_at < p_before
    and (p_end_user_id is null or end_user_id = p_end_user_id);
  get diagnostics v_count = row_count;
  perform set_config('agent_gate.allow_purge', 'off', true);
  return v_count;
end;
$$;
revoke execute on function public.audit_purge(uuid, timestamptz, uuid) from public, anon, authenticated;

-- One round trip for the gateway (B-08): project + enabled tools.
create or replace function public.gateway_load_project(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id,
    'slug', p.slug,
    'name', p.name,
    'status', p.status,
    'upstream_base_url', p.upstream_base_url,
    'upstream_auth_mode', p.upstream_auth_mode,
    'masking_policy', p.masking_policy,
    'tools', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'description', t.description, 'method', t.method,
        'path', t.path, 'input_schema', t.input_schema, 'access', t.access,
        'binding', t.binding, 'bound_params', t.bound_params
      ) order by t.name)
      from public.tools t
      where t.project_id = p.id and t.enabled and not t.needs_review
    ), '[]'::jsonb)
  )
  from public.projects p
  where p.slug = p_slug and p.status = 'ready';
$$;
revoke execute on function public.gateway_load_project(text) from public, anon, authenticated;
```

주의할 점 세 가지:

- 추가 전용 트리거는 `audit_logs`, `consent_events`, `admin_events`에 건다. `audit_purge()`만 세션 설정으로 DELETE를 연다.
- PR-10부터 `consents`가 `on delete restrict`로 프로젝트를 참조하므로 프로젝트는 하드 삭제하지 않는다. `status = 'deleted'`로 바꾸면 트리거가 slug를 은퇴시킨다.
- `gateway_load_consent(uuid)`와 `audit_insert_batch(jsonb)`는 같은 형태(SECURITY DEFINER, 서비스 롤만 EXECUTE)로 PR-11과 PR-14에서 추가한다.

세 번째 파일은 PR 순서대로 나눠 넣는다. PR-08은 DROP 3개와 `oauth_clients`, `oidc_payloads`, PR-09는 `project_identity_connectors`, `project_secrets`, PR-10은 `end_users.deleted_at`과 `consents`, `consent_tools`, `consent_events`다. 네 번째 파일의 `gateway_load_project`는 PR-11에서 먼저 만든다.

## F. 보안·개인정보 모델

원칙은 하나다. Agent Gate는 최종 사용자에 대해 「사업자가 준 불투명 ID, 동의 기록, 호출 메타데이터」만 저장하고 응답 내용은 저장하지 않는다. 아래 규제 항목은 법률 자문이 아니며 출시 전 캐나다 개인정보 전문 변호사의 검토가 필요하다.

### 위협 모델(STRIDE)

| ID | 분류 | 위협 | 대응 | 구현 |
| --- | --- | --- | --- | --- |
| T-01 | Spoofing | 가짜 에이전트가 `Claude` 이름으로 동의를 받는다 | 동의 화면에 redirect 호스트와 client\_id 호스트를 크게 표시, loopback 경고, 검증된 클라이언트 배지(`oauth_clients.verified`) | PR-10 |
| T-02 | Spoofing | 공격자가 자기 handoff 토큰을 피해자 브라우저에 주입한다 | `ag_request`를 interaction 쿠키에 묶음, `jti` 1회용, 60초 | PR-09 |
| T-03 | Spoofing | 다른 프로젝트용 토큰을 재사용한다 | `aud` = MCP URL 정확히 일치, `consent.project_id` 재확인 | PR-11 |
| T-04 | Tampering | 에이전트가 식별자·인증 헤더를 조작한다(BOLA) | 서명된 assertion, subject-bound 파라미터, 헤더 거부 규칙, Ajv 검증 | PR-07, PR-12 |
| T-05 | Tampering | 스펙 변경으로 켜진 툴의 동작이 바뀐다 | `security_hash` 변경 시 끔 + 재검토, `tool_revisions` | PR-06 |
| T-06 | Repudiation | 누가 무엇을 허락·호출했는지 부인한다 | 추가 전용 `consent_events`, `audit_logs`, `admin_events` | PR-10, PR-14 |
| T-07 | Information disclosure | 응답의 타인 PII가 에이전트로 나간다 | ADR-7 마스킹, 실패 시 차단, 사용자 본인 데이터로 한정(ADR-2) | PR-12, PR-13 |
| T-08 | Information disclosure | 게이트웨이를 통해 내부망·메타데이터 주소를 읽는다(SSRF) | `safeFetch`: 연결 시점 주소 검증, https, 리다이렉트 미추종 | PR-03 |
| T-09 | Information disclosure | DB 유출로 토큰·비밀이 노출된다 | 리프레시 토큰은 해시, 비밀은 봉투 암호화, 서명 키는 DB 밖 | PR-08, PR-09 |
| T-10 | Information disclosure | 로그에 PII가 남는다 | 로거가 인자·응답 본문·토큰을 받지 않는 구조, `reason`은 코드만 | PR-14 |
| T-11 | Denial of service | 거대 응답·스펙·정규식으로 프로세스를 멈춘다 | B-03, B-04의 예산, 크기 상한, 마스킹 200 ms 예산 | PR #2, PR-13 |
| T-12 | Denial of service | DCR 남용, 호출 폭주 | DCR rate limit과 정리, 동의·프로젝트 단위 토큰 버킷 | PR-08, PR-17 |
| T-13 | Elevation of privilege | 프롬프트 인젝션이 쓰기 툴을 호출한다 | MVP는 읽기 전용, 이후 URL 승인(인자 해시에 묶음) | PR-11, PR-21 |
| T-14 | Elevation of privilege | 콘솔 사용자가 다른 조직 데이터에 접근한다 | RLS + `is_project_member`, 서비스 롤 키는 콘솔에 없음 | PR-04 |
| T-15 | Elevation of privilege | 게이트웨이 침해로 전 테넌트 DB에 접근한다 | MVP: RPC로 접근 축소. 이후 전용 최소 권한 역할 | PR-11, PR-25 |

### 테넌트 격리

- 격리 키는 `project_id`다. 서비스 롤로 실행하는 모든 쿼리는 `project_id` 조건을 포함해야 하고, 게이트웨이는 RPC 3개만 호출한다.
- 토큰의 `aud`, 동의의 `project_id`, 요청 경로의 slug 세 값이 같은 프로젝트를 가리키는지 호출마다 확인한다.
- 테스트로 고정한다: 프로젝트 A의 토큰으로 프로젝트 B의 `/mcp/<slug>`를 호출하면 401이다(PR-11 완료 기준).
- 캐시 키에는 항상 slug 또는 consent\_id가 들어간다. 사용자 간 공유되는 응답 캐시는 두지 않는다.

### 토큰

| 토큰 | 형식 | 수명 | 저장 | 철회 |
| --- | --- | --- | --- | --- |
| 인가 코드 | 불투명 | 60초, 1회용 | `oidc_payloads`(해시) | 사용 즉시 소멸 |
| 액세스 토큰 | JWT, ES256 | 15분 | 저장 안 함 | 동의 상태 확인으로 30초 내 무효 |
| 리프레시 토큰 | 불투명, 회전 | 동의 만료 시각까지 | `oidc_payloads`(해시) | grant 삭제. 재사용 감지 시 grant 전체 폐기 |
| assertion | JWT, ES256 | 60초 | 저장 안 함 | 해당 없음 |
| handoff 토큰 | JWT, HS256 또는 ES256 | 60초, 1회용 | `jti`만 60초 | 해당 없음 |
| 콘솔 세션 | Supabase Auth 쿠키 | Supabase 설정 | Supabase | 로그아웃 |

### 비밀 관리

- 비밀의 종류와 위치는 E절의 표를 따른다. 저장소에는 `.env.example`만 둔다.
- KEK와 서명 키는 90일마다 교체한다. JWKS에 다음 키를 먼저 올리고 24시간 뒤 서명 키를 바꾼다. 교체 기록은 `admin_events`에 남긴다.
- handoff secret은 생성 시 한 번만 보여 준다. 재발급하면 이전 값은 24시간 동안 함께 유효하다.
- CI에 `gitleaks`를 추가해 커밋된 비밀을 막는다(PR-17).

### PII 처리 원칙: 저장하지 않는 것

1. 사업자 API의 응답 본문(마스킹 전과 후 모두).
2. 툴 호출 인자의 값.
3. 최종 사용자의 이메일, 이름, 전화번호, IP 주소. `external_subject`에는 불투명 ID만 받는다.
4. 사업자 API의 오류 문구.
5. 액세스 토큰과 assertion 원문, 리프레시 토큰 원문.
6. handoff 토큰 원문(`jti`만 60초).

애플리케이션 로그(Fly 로그)도 같은 규칙을 따른다. 로그 함수는 `request_id`, slug, 툴 이름, 상태 코드, 지연 시간만 인자로 받는다.

### 규제별 제품 기능 체크리스트

역할: 사업자가 개인정보에 대한 책임 주체이고 Agent Gate는 처리를 위탁받은 서비스 제공자다. 캐나다 연방법은 변동 중이다. 2026년 6월 15일 PIPEDA 1부를 대체하는 Bill C-36(PPCDA)이 발의돼 1독회 단계이며, 국외 이전 전 위험 평가 의무가 들어 있다고 보도됐다(검색 결과 기준, 원문 미확인).

| 법 | 요구(요약) | 제품이 제공할 것 | PR |
| --- | --- | --- | --- |
| PIPEDA | 의미 있는 동의, 철회 가능 | 툴·기간·클라이언트를 명시한 동의 화면, 연결 관리 페이지, `consent_events` | PR-10, PR-15 |
| PIPEDA | 안전 조치, 위탁 처리 시 동등한 보호 | 암호화·격리·감사 로그, DPA 템플릿, 하위 처리자 목록(Supabase, Fly.io, Vercel) | PR-18 |
| PIPEDA | 침해 시 OPC 신고·당사자 통지, 침해 기록 24개월 보관 | 사고 대응 절차 문서, 사업자 통지 약속(72시간 내), 사고 기록부 | PR-18, PR-29 |
| PIPEDA | 열람 요청 30일 내 응답 | D-5의 내보내기 | PR-20 |
| BC PIPA | 합리적 목적, 동의, 열람·정정 | 위와 같은 기능으로 충족. BC 전용 기능은 없다 | — |
| Law 25 | 목적별로 분리된 명시적 동의, 민감 정보는 명시 동의 | 읽기·쓰기 분리, 쓰기 기본 미선택, 툴 단위 선택 | PR-10 |
| Law 25 | 기본값이 가장 높은 보호 수준 | 새 툴 자동 포함 없음, 기본 기간 90일, 마스킹 기본 켜짐 | PR-10, PR-13 |
| Law 25 | 퀘벡 밖 이전 전 영향평가(PIA) | 저장·처리 위치 문서(몬트리올), 하위 처리자와 위치 목록, PIA용 정보 패키지 | PR-18 |
| Law 25 | 열람·정정·삭제·이동권, 30일 | D-5. 내보내기는 구조화된 JSON | PR-20 |
| Law 25 | 사고 기록부, CAI 통지 | PIPEDA 항목과 공통 | PR-29 |
| Law 25 | 퀘벡 소비자 대상 프랑스어 제공 | 동의 화면·연결 관리 페이지의 프랑스어 | PR-10 |
| CCPA/CPRA | 서비스 제공자 계약 조건(목적 외 사용·판매·공유 금지) | DPA에 조항 포함. 데이터를 광고·모델 학습에 쓰지 않음을 명시 | PR-18 |
| CCPA/CPRA | 삭제·열람·정정 요청 지원(45일) | D-5, 최종 사용자 삭제 API | PR-20 |
| CCPA/CPRA | 합리적 보안 | F절 전체, SOC 2 | PR-29 |

사업자가 알아야 할 한 가지를 문서와 동의 화면에 적는다: 툴 결과는 최종 사용자가 고른 에이전트 제공자(예: 미국의 AI 서비스)로 전달된다. Agent Gate의 저장 위치와 별개의 이전이다.

### SOC 2를 위해 지금부터 남길 것

- 변경 관리: `main` 브랜치 보호, 모든 변경은 PR + CI 통과. PR 설명에 이 문서의 ID(B-xx, ADR-x, PR-xx)를 적는다.
- 접근 관리: Supabase, Fly.io, Vercel, GitHub 전부 MFA. 접근 권한 목록을 `docs/security/access.md`에 두고 분기마다 검토 기록을 남긴다.
- 감사 추적: `admin_events`(콘솔의 툴 켜기·끄기, 비밀 생성·교체, 정책 변경, 철회, 삭제)와 인프라 감사 로그 보관.
- 백업과 복구: Supabase PITR 켜기, 복구 연습 1회와 그 기록.
- 취약점 관리: Dependabot, CI의 `pnpm audit --prod`, `gitleaks`.
- 사고 대응: `docs/security/incident-response.md`와 사고 기록부(사고가 없어도 빈 기록부).
- 벤더 목록과 각 벤더의 SOC 2 보고서 링크: `docs/security/vendors.md`.
- 키·비밀 교체 기록: `admin_events`의 `secret.rotated`, `key.rotated`.

## G. 단계별 구현 계획

PR #2는 그대로 머지하지 않는다. 아래 4건을 같은 브랜치에 커밋한 뒤 머지하고, 나머지 지적은 후속 PR로 넘긴다. MVP 경계는 PR-18이다.

### PR #2에 추가할 수정

| 항목 | 바뀌는 파일 | 완료 기준 |
| --- | --- | --- |
| B-03 이메일 스캐너 | `packages/core/src/pii.ts`, `pii.test.ts` | `@` 없는 1 MB 문자열의 `maskText`가 50 ms 안에 끝난다. 기존 이메일 테스트가 그대로 통과한다 |
| B-04 `$ref` 예산 | `packages/core/src/openapi.ts`, `openapi.test.ts` | 갈래 4개·12단계 스펙에서 `generateTools`가 100 ms 안에 끝나고 툴 스키마가 64 KB 이하이며 경고가 1건 이상 나온다. 201개 작업 스펙은 `SpecError` |
| B-12 헤더 규칙 | `packages/core/src/request.ts`, `openapi.ts`, 테스트 | `x-forwarded-proto`, `forwarded`, `x-real-ip`, `agent-gate-assertion`, `authorization`, `cookie` 헤더 파라미터는 요청에 실리지 않고, 변환 단계에서 툴 인자로 만들어지지 않으며 경고가 남는다 |
| B-20 프로덕션 가드 | `apps/gateway/src/config.ts`, 테스트 | `NODE_ENV=production`이고 `ALLOW_PRIVATE_UPSTREAMS=true`면 `loadConfig`가 예외를 던진다 |

### MVP까지 (PR-03 \~ PR-18)

| PR | 제목 / 목적 | 바뀌는 파일·테이블 | 완료 기준 | 선행 |
| --- | --- | --- | --- | --- |
| PR-03 | `safeFetch`: 연결 시점 주소 검증 (B-05, B-09) | 신규 `packages/core/src/net/safe-fetch.ts`, `apps/gateway/src/upstream.ts` | 테스트용 DNS 스텁이 첫 조회에 공인 IP, 두 번째에 `127.0.0.1`을 주어도 사설 주소로 연결되지 않는다. B-05의 7개 대역이 모두 거절된다. 프로덕션 설정에서 `http://` URL은 거절된다 | PR #2 |
| PR-04 | 조직 모델, 지역 잠금, DB 하드닝 (B-06, B-19, B-22, B-24) | 마이그레이션 `20261212000000`, `apps/web`의 프로젝트 생성·목록, `(auth)/actions.ts` | 사용자 A가 사용자 B의 프로젝트를 SELECT하면 0행이다. `data_region='us'` INSERT가 실패한다. slug UPDATE가 실패한다. 생성 폼에 지역 선택은 `Canada`만 활성이다 | PR #2 |
| PR-05 | SDK v2 이전과 2026-07-28 서비스 (B-15) | `apps/gateway/package.json`, `app.ts`, `mcp.ts`, 테스트 | v2 클라이언트가 `versionNegotiation.mode: { pin: '2026-07-28' }`로 `tools/list`와 `tools/call`에 성공한다. 기존 2025 방식 테스트도 통과한다. `server/discover`가 응답한다. `tools/list` 결과에 `ttlMs`, `cacheScope`가 있다 | PR #2 |
| PR-06 | 원자적 스펙 적용과 툴 정체성 (B-07, B-16) | 마이그레이션 `20261213000000`, RPC `apply_spec`, `apps/web/.../actions.ts`, `packages/core/src/openapi.ts`(해시) | 같은 operationId의 path를 바꿔 다시 올리면 그 툴이 `enabled=false`, `needs_review=true`가 된다. 설명만 바꾸면 `enabled`가 유지되고 `tool_revisions`에 행이 생긴다. 중간 실패 시 `api_specs`에 행이 남지 않는다 | PR-04 |
| PR-07 | 설명 정리, 입력 검증, 미리보기 (B-13, B-14, B-21) | `packages/core/src/sanitize.ts`, `request.ts`(Ajv), 콘솔 툴 상세 | zero-width 문자와 URL이 든 설명이 저장 시 제거된다. 301자 설명은 300자로 잘린다. 스키마에 없는 인자나 타입이 틀린 인자는 `ToolInputError`다. 콘솔이 에이전트에게 보이는 이름·설명·스키마를 그대로 보여 준다 | PR-06 |
| PR-08 | `apps/auth` 골격 (ADR-3) | 신규 `apps/auth/*`, 마이그레이션 `20261214000000`의 `oidc_payloads`·`oauth_clients`, CI | 두 well-known 경로가 ADR-3 표의 필수 값을 모두 담아 응답한다. 개발용 로그인 스텁으로 PKCE 인가 코드 흐름이 끝까지 돈다. `resource` 없는 요청은 `invalid_target`이다. 리프레시 토큰을 두 번 쓰면 두 번째가 실패하고 grant가 폐기된다. DB에 저장된 값을 토큰으로 써서 `/token`을 호출하면 실패한다. CIMD 문서 URL이 사설 주소로 해석되면 거절된다 | PR-03, PR-04 |
| PR-09 | signed handoff 커넥터와 비밀 저장 (ADR-1, ADR-2) | `apps/auth/src/identity/*`, `apps/auth/src/crypto/envelope.ts`, 내부 API, `project_identity_connectors`, `project_secrets`, 콘솔 설정 화면 | ADR-1의 검증 6항목 각각에 대해 실패 테스트가 있다(잘못된 서명, 다른 `aud`, 만료, `jti` 재사용, 쿠키와 다른 `ag_request`, 빈 `sub`). 콘솔은 secret을 생성 직후 한 번만 보여 준다. `project_secrets.ciphertext`에서 평문이 검색되지 않는다 | PR-08 |
| PR-10 | 동의 화면과 동의 레코드 (ADR-4, B-18) | `apps/auth/src/consent/*`(en, fr), `consents`, `consent_tools`, `consent_events` | 승인 시 세 테이블에 행이 한 트랜잭션으로 생긴다. 쓰기 툴은 기본 미선택이다. 기간이 `max_consent_days`를 넘으면 거절된다. loopback redirect면 경고가 보인다. 같은 사용자·클라이언트의 재동의 후 활성 동의는 1개다. `Accept-Language: fr`이면 프랑스어로 렌더링된다 | PR-09 |
| PR-11 | 게이트웨이 인증과 동의 집행 (B-01, B-08) | `apps/gateway/src/auth.ts`, `cache.ts`, `app.ts`, `mcp.ts`, RPC `gateway_load_project`, `gateway_load_consent` | 토큰 없는 요청은 401과 `resource_metadata`가 든 `WWW-Authenticate`를 받는다. PRM의 `resource`가 요청 URL과 같다. 프로젝트 A 토큰으로 프로젝트 B를 호출하면 401이다. 철회 후 31초 뒤 호출은 401이다. `tools/list`는 동의한 읽기 툴만 준다. 동의하지 않은 툴 호출은 툴 오류다. 캐시가 찬 상태의 호출은 DB 조회 0회다 | PR-05, PR-10 |
| PR-12 | assertion과 subject-bound 파라미터 (B-02, ADR-14) | `apps/gateway/src/assertion.ts`, `mcp.ts`, `packages/core/src/request.ts`, `/.well-known/jwks.json`, 콘솔의 파라미터 확정 UI | 사업자 API 스텁이 JWKS로 assertion을 검증하고 `sub`, `aud`, `exp ≤ iat+60`을 확인한다. bound 파라미터는 `tools/list` 스키마에 없고, 인자로 다른 값을 보내도 요청에는 `external_subject`가 실린다. `assertion_header` 모드에서 정적 헤더가 복호화돼 실린다 | PR-11 |
| PR-13 | PII v2 (ADR-7, B-10, B-11) | `packages/core/src/pii/*`, `pii.corpus.json`, 콘솔 마스킹 정책 화면, `projects.masking_policy` | 코퍼스 재현율 95% 이상, 오탐 0건. B-10의 세 사례가 마스킹된다. B-11의 네 사례가 마스킹되지 않는다. 마스킹이 예외를 던지면 툴 오류가 반환되고 원문이 응답에 없다. `allow` 정책 필드는 그대로 나간다 | PR-12 |
| PR-14 | 감사 로그 기록과 조회 (ADR-13, B-17) | 마이그레이션 `20261215000000`, `apps/gateway/src/audit.ts`, RPC `audit_insert_batch`, 콘솔 Audit 화면 | 성공·거부·오류 호출 각각 1행이 2초 안에 생긴다. 행에 인자 값·응답 값·오류 문구가 없다. `audit_logs` UPDATE·DELETE는 실패한다. 큐가 5,000건이면 호출이 503이다. 콘솔에서 프로젝트·사용자·툴·상태로 거를 수 있다 | PR-11 |
| PR-15 | 철회와 연결 관리 (D-4) | `apps/auth/src/connections/*`, 콘솔 Consents 화면, 서버 액션 | 최종 사용자가 handoff 로그인 후 자기 동의만 보고 철회한다. 콘솔에서 철회하면 `revoked_by='business'`다. 철회 후 리프레시가 `invalid_grant`다. `/token/revocation`이 동작한다 | PR-11 |
| PR-16 | 데모 사업자 앱 | 신규 `apps/demo-shop`(로그인, 주문 API, OpenAPI 스펙, handoff 라우트, assertion 미들웨어) | 데모 앱의 스펙을 콘솔에 올리고 15분 안에 `ready` 상태가 된다. 사용자 A의 토큰으로는 사용자 A의 주문만 조회된다 | PR-12 |
| PR-17 | 배포와 기본 한도 (B-09, B-23, B-25) | `apps/gateway/Dockerfile`, `apps/auth/Dockerfile`, `fly.*.toml`(`yul`), CI 배포, `rate-limit.ts`, `gitleaks` | 두 앱이 `yul`에 2대씩 뜨고 `/healthz`가 200이다. 동의당 분당 61번째 호출이 거부되고 감사에 `rate_limited`가 남는다. 프로덕션 설정으로 `http://` upstream이 거절된다. 운영 Supabase Auth 설정(확인 메일, 최소 8자, 유출 비밀번호 차단, MFA)이 docs/security/supabase-settings.md와 일치한다 | PR-14, PR-15 |
| PR-18 | 랜딩, 문서, 수용 테스트 | `apps/web` 랜딩, `docs/quickstart.md`, `docs/security/*`, DPA 템플릿, 하위 처리자 목록 | 아래 수용 시나리오 7단계가 claude.ai와 Claude Code에서 통과하고 결과가 `docs/acceptance.md`에 기록된다 | PR-16, PR-17 |

### MVP 수용 시나리오

1. 새 사업자 계정으로 가입하고 데모 앱 스펙을 올려 읽기 툴 2개를 켠다.
2. claude.ai에 MCP URL을 커스텀 커넥터로 추가한다. 고급 설정은 비워 둔다.
3. 브라우저가 데모 앱 로그인을 거쳐 Agent Gate 동의 화면에 도착한다.
4. 읽기 툴 1개만 고르고 30일로 승인한다. Claude에 그 툴 하나만 보인다.
5. 주문 조회를 요청한다. 응답의 이메일·전화가 마스킹돼 있고 콘솔 감사 로그에 `ok` 1행과 마스킹 건수가 보인다.
6. 연결 관리 페이지에서 철회한다. 1분 뒤 같은 요청이 실패하고 Claude가 재연결을 요구한다.
7. Claude Code에서 같은 URL로 2\~6을 반복한다(loopback redirect).

### MVP 이후

| PR | 제목 / 목적 | 바뀌는 파일·테이블 | 완료 기준 | 선행 |
| --- | --- | --- | --- | --- |
| PR-19 | OIDC federation 커넥터 | `apps/auth/src/identity/oidc.ts`(`openid-client`), 콘솔 설정 | 테스트용 OIDC IdP(로컬 Keycloak)로 로그인해 `sub`가 `external_subject`가 된다. `state`·`nonce`·`iss` 불일치는 거절된다 | PR-09 |
| PR-20 | 관리 API, API 키, 열람·삭제 (D-5) | `project_api_keys`, `dsr_requests`, `apps/auth/src/api/v1/*`, 콘솔 | `DELETE /v1/projects/<slug>/end-users/<id>` 후 그 사용자의 활성 동의가 0개이고 `external_subject`가 `deleted:`로 시작한다. 열람 내보내기 JSON에 동의 이력과 감사 로그가 있다. 키는 해시로만 저장된다 | PR-15 |
| PR-21 | 쓰기 승인 (ADR-8) | `approvals`, `apps/auth/src/approve/*`, `apps/gateway/src/mcp.ts`, 동의 화면의 쓰기 그룹 | 쓰기 툴 호출이 `input_required`(URL)로 응답하고, 승인 후 재시도가 1회만 실행된다. 인자를 바꾼 재시도는 다시 승인을 요구한다. 10분 뒤 승인은 무효다. `Idempotency-Key` 헤더가 실린다 | PR-13, PR-15 |
| PR-22 | 툴별 한도와 공유 카운터 | `tools.rate_limit_per_min` 집행, Postgres 또는 Redis 카운터 | 인스턴스 2대에 나눠 보낸 호출의 합이 한도를 넘으면 거부된다 | PR-17 |
| PR-23 | 사용량 집계와 Stripe (ADR-15) | `usage_monthly`, 집계 작업, Stripe 연동, 콘솔 Billing | 테스트 데이터의 MAU·호출 수가 정의와 일치한다. 한도 초과 시 Free는 차단되고 유료는 초과분이 청구 항목이 된다 | PR-14 |
| PR-24 | 도메인 소유 확인 (ADR-12) | `projects.upstream_verified_at`, 콘솔 | 확인 전 프로젝트는 일 1,001번째 호출이 거부된다. 파일 또는 TXT 확인 후 해제된다 | PR-17 |
| PR-25 | 게이트웨이 최소 권한 DB 역할 (B-08) | 역할 `gateway_rw`, 직접 Postgres 연결 | 게이트웨이 자격 증명으로 `auth.users`와 `project_secrets` SELECT가 실패한다 | PR-14 |
| PR-26 | 토큰화, 응답 스키마 정리, LLM 정책 제안 | `packages/core/src/pii/tokenize.ts`, `tools.response_schema` 집행, 콘솔 | 토큰화된 값을 쓰기 인자로 되돌리면 원래 값이 사업자 API에 전달된다. 스키마에 없는 응답 필드가 제거된다. LLM에는 필드 이름과 설명만 전달된다 | PR-21 |
| PR-27 | 팀 권한과 초대 | `organization_members` 역할 집행, 초대 흐름 | `member`는 비밀 생성과 툴 켜기를 할 수 없다. 모든 변경이 `admin_events`에 남는다 | PR-04 |
| PR-28 | 미국 셀 | 두 번째 Supabase 프로젝트, `mcp-us`, `auth-us`, `getCell()` 구현, 지역 제약 완화 | `us` 프로젝트의 최종 사용자·동의·감사 행이 캐나다 DB에 0건이다 | PR-25 |
| PR-29 | SOC 2 준비 | KEK를 클라우드 KMS로, 내구성 있는 감사 큐, 접근 검토 기록, 복구 연습 | F절 목록의 각 항목에 증거 파일 또는 기록이 있다 | PR-25 |
| PR-30 | 공개 디렉터리와 커스텀 도메인 | 디렉터리 페이지, 프로젝트별 추가 `resource` | 커스텀 도메인의 PRM `resource`가 그 도메인 URL이고 기존 URL도 계속 동작한다 | PR-24 |

## H. 하지 말아야 할 것

지금 단계에서 과설계이거나 위험한 선택 18가지다. AI 코딩 에이전트가 제안하더라도 이 문서를 고치기 전에는 받아들이지 않는다.

**보안상 위험**

1. OAuth 엔드포인트(인가, 토큰, 회전, 철회)를 직접 구현하지 않는다. `oidc-provider`의 설정과 interaction만 작성한다.
2. 클라이언트가 보낸 액세스 토큰을 사업자 API로 그대로 전달하지 않는다.
3. 최종 사용자를 Supabase Auth(`auth.users`)에 넣지 않는다. 사업자 계정과 섞인다.
4. 최종 사용자의 이메일·이름·전화번호를 받거나 저장하지 않는다. `external_subject`에 이메일을 쓰지 않는다.
5. 사용자별 사업자 OAuth 토큰을 보관하지 않는다.
6. 서비스 롤 키와 KEK를 콘솔(Vercel)에 넣지 않는다.
7. 인증(PR-11) 전에 게이트웨이를 공개 주소에 배포하지 않는다.
8. 차단 목록으로 보안 규칙을 만들지 않는다(SSRF 대역, 헤더). 허용 조건을 정의한다.
9. 감사 로그와 애플리케이션 로그에 인자, 응답, 사업자 오류 문구를 남기지 않는다.
10. MVP에서 쓰기 툴을 서비스하지 않는다. form 방식 elicitation이나 프롬프트 문구로 승인을 대신하지 않는다.
11. 보안 라이브러리(`oidc-provider`, `jose`, MCP SDK)를 `^` 범위로 두지 않는다. 정확한 버전을 고정하고 업그레이드는 별도 PR로 한다.

**과설계**

12. Redis, 메시지 큐, Kubernetes, 서비스 분할을 MVP에 넣지 않는다. 앱 3개와 Postgres 하나로 간다.
13. 다중 지역 셀, 프로젝트별 issuer, 커스텀 도메인을 지금 만들지 않는다. URL 체계만 지금 정한다.
14. 요청 경로에 LLM을 넣지 않는다(마스킹, 인젝션 탐지).
15. 실제 셀이 없는 지역을 선택지로 보여 주지 않는다.
16. DB 스키마 직결, GraphQL, Swagger 2.0 변환, 외부 `$ref` 해석으로 범위를 넓히지 않는다.
17. HIPAA·GLBA 대상 고객을 받지 않는다. 가입 약관에 금지 데이터 유형을 적는다.
18. 완료 기준의 실패 테스트를 다음 PR로 미루지 않는다. 각 PR은 「거절되어야 할 입력이 거절되는」 테스트를 포함해야 머지한다.

## I. 가정과 미해결 질문

### 가정

1. 운영 데이터가 아직 없다. `oauth_clients`, `consents`, `audit_logs`를 DROP 후 재작성해도 된다.
2. 제품 도메인이 정해지지 않았다. 문서의 `agentgate.example`은 자리 표시다.
3. Claude는 인가·토큰 요청에 `resource`를 보낸다. 사양상 필수이고 Claude 문서가 PRM의 `resource` 일치를 요구하는 점에서 추정했으며, PR-08에서 실제 요청으로 확인한다.
4. 동의별로 다른 `tools/list`를 `cacheScope: 'private'`로 돌려주는 것은 2026-07-28 사양과 맞는다. 사양은 목록이 연결(세션)마다 달라지지 않아야 한다고만 한다.
5. `oidc-provider`의 CIMD는 실험 기능이고 draft-03을 구현한다. MCP 사양은 draft-00을 참조한다. Claude는 CIMD 조건이 안 맞으면 DCR로 넘어가므로, CIMD가 어긋나도 DCR로 연결된다.
6. `oidc-provider`에서 `localhost` loopback의 포트 무시와 토큰 id 해시 저장이 설정 또는 어댑터 수준에서 가능하다. PR-08에서 확인하고, 안 되면 이 문서의 ADR-3 표를 고친다.
7. Fly.io `yul`, Vercel `yul1`, Supabase `ca-central-1`은 모두 몬트리올 지역이다. 계약 전에 각 콘솔에서 지역을 다시 확인한다.
8. 규제 항목은 필자의 요약이고 Bill C-36 내용은 원문을 확인하지 않았다.
9. 저장소의 테스트 스위트는 실행하지 않았다. B절의 실험은 `packages/core` 소스 복사본으로 했다.

### 창업자가 답해야 결정이 바뀌는 질문

| # | 질문 | 기본 추천 | 답이 다르면 |
| --- | --- | --- | --- |
| Q1 | 첫 유료 고객 후보 3곳의 로그인 방식은 무엇인가(자체 세션, Auth0·Clerk 등)? | handoff를 먼저 만든다 | 3곳 중 2곳 이상이 호스팅 IdP면 PR-19를 PR-16 앞으로 옮긴다 |
| Q2 | 사업자가 자기 API에 JWT 검증 미들웨어를 추가하는 것을 받아들이는가? | 필수로 요구한다. 15줄 스니펫과 데모 앱을 제공한다 | 거부가 많으면 「API 키만」 모드는 만들지 않고, 사업자 앞단에 두는 검증 프록시를 검토한다 |
| Q3 | 사용자 본인의 이메일·전화·주소를 에이전트에게 보여 줄 것인가? | 기본은 마스킹, 사업자가 필드 단위로 `allow` | 기본을 `allow`로 하려면 동의 화면에 그 사실을 명시하는 문구가 필요하다 |
| Q4 | 첫 데모에 쓰기 작업(예약 변경, 주문 취소)이 꼭 필요한가? | 필요 없다. 조회만으로 데모한다 | 필요하면 PR-21을 PR-16 앞으로 옮기고 MVP가 1\~2주 늘어난다 |
| Q5 | 제품 도메인은 무엇이고 언제 확정하는가? | 확정 전에는 외부 사용자를 연결하지 않는다 | 도메인을 바꾸면 모든 연결을 다시 맺어야 한다 |
| Q6 | 첫 고객에 퀘벡 사업자나 미국 사업자가 있는가? | 캐나다 단일 셀. 미국 고객은 캐나다 저장에 동의할 때만 받는다 | 미국 저장을 요구하는 계약이 생기면 PR-28을 PR-23 앞으로 옮긴다 |
| Q7 | 첫 유료 계약 전에 변호사 검토(DPA, 개인정보 처리방침, 동의 문구)를 받을 예산이 있는가? | 1회 검토를 받는다 | 없으면 Enterprise·핀테크 대상 영업은 검토 후로 미룬다 |

## 출처

직접 열어 읽은 문서:

- [MCP Authorization, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
- [MCP Client Registration, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)
- [MCP 2026-07-28 Key Changes](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- [Claude: Authentication for connectors](https://claude.com/docs/connectors/building/authentication)
- [MCP TypeScript SDK v2: Supporting protocol revision 2026-07-28](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)
- [oidc-provider](https://github.com/panva/node-oidc-provider) 9.16.1의 npm 패키지 README와 `lib/helpers/defaults.js`
- [Agent-MCP 저장소](https://github.com/minsik-son/Agent-MCP), 브랜치 `claude/project-thread-yrk0zd`, 커밋 `a5a6651`

검색 결과 요약만 본 문서(원문 미확인):

- [Supabase Auth OAuth 2.1 Server](https://supabase.com/docs/guides/auth/oauth-server): 베타 상태, DCR 지원
- [Gowling WLG: Understanding Bill C-36](https://gowlingwlg.com/insights-resources/articles/2026/understanding-bill-c36): 2026년 6월 15일 발의, 1독회

패키지 버전은 2026-12-09 npm 레지스트리 기준이다: `oidc-provider` 9.16.1, `@modelcontextprotocol/server` 2.5.0, `@modelcontextprotocol/express` 2.0.2, `jose` 6.3.1.

## 결정 기록 (창업자 답변)

- **2026-12-10, I절 Q4**: 첫 데모에 쓰기 작업(예약 변경·주문 취소)이 **필요하다**. 따라서
  - PR-21(쓰기 승인)을 MVP에 포함하고 PR-16(데모 앱) **앞**으로 옮긴다. 새 MVP 순서: … PR-13 → PR-14 → PR-15 → **PR-21** → PR-16 → PR-17 → PR-18.
  - ADR-8의 「읽기 전용 MVP」와 H절 10번의 「MVP에서 쓰기 툴을 서비스하지 않는다」는 이 결정으로 바뀐다. 단, 쓰기 툴은 PR-21의 URL 승인(`input_required`) 흐름을 거칠 때만 서비스하고, form elicitation이나 프롬프트 문구로 승인을 대신하지 않는다는 원칙은 그대로다.
  - MVP 수용 시나리오에 「쓰기 툴 1개(예: 주문 취소)를 동의하고, 호출 시 승인 페이지를 거친 뒤 1회만 실행되며 감사 로그에 남는다」를 추가한다.
  - 일정은 1~2주 늘어난다(문서 추정 기준 7~9주).
- **2026-12-10, I절 Q1**: 첫 고객은 **Auth0·Clerk·Google 같은 외부 로그인 서비스(호스팅 IdP)** 를 쓴다고 보고 설계한다. 따라서
  - PR-19(OIDC federation 커넥터)를 MVP에 포함하고 PR-16 **앞**으로 옮긴다. PR-09의 signed handoff는 같은 커넥터 인터페이스와 비밀 저장을 만드는 기반으로 그대로 두되, 데모의 기본 로그인 경로는 OIDC다.
  - PR-16 데모 앱은 OIDC로 로그인한다(개발용 IdP 테넌트 하나: Auth0 또는 Clerk 무료 개발 환경, CI에서는 로컬 Keycloak 등 테스트 IdP).
  - 최종 MVP 순서: PR-03 → PR-04 → PR-05 → PR-06 → PR-07 → PR-08 → PR-09 → **PR-19** → PR-10 → PR-11 → PR-12 → PR-13 → PR-14 → PR-15 → **PR-21** → PR-16 → PR-17 → PR-18.

## 구현 메모

- **PR-06 (2026-12-10)**: `security_hash`·`text_hash`는 `packages/core`가 아니라 DB 함수(`tool_security_hash`, `tool_text_hash`)가 `apply_spec()` 안에서 계산한다. RPC는 API로 직접 호출할 수 있으므로 호출자가 보낸 해시를 믿지 않기 위해서다. core는 `operationKey`(`op:<operationId>`, 없거나 중복이면 `METHOD /path`)만 만든다. PR-06 이전 행은 `METHOD /path`로 채워지고, 첫 업로드 때 이름으로 한 번 이어 붙는다(동작이 같으면 켜짐 유지, 다르면 꺼짐+재검토).
- **PR-08 (2026-12-10)**: `oidc-provider` 9.16.1에서 확인한 것(H-6 항목 포함).
  - loopback redirect의 포트 무시는 `application_type: native` 클라이언트에만 적용된다(RFC 8252와 같음). web 클라이언트는 정확히 일치. ADR-3 표의 「loopback은 포트 무시」는 native 클라이언트 기준으로 읽는다. Claude Code가 어떤 `application_type`으로 등록하는지는 PR-18 수용 테스트에서 확인한다.
  - 토큰 id 해시 저장은 어댑터 수준에서 된다. 다만 Session은 interaction uid로도 찾고 그때 세션 id를 돌려줘야 하므로, 세션 id만 서버 비밀(쿠키 키에서 파생, DB 밖)로 AES-GCM 봉인해 payload에 둔다. 나머지(코드, 리프레시 토큰, grant, interaction)는 해시만 저장한다.
  - `tools.read`·`tools.write`는 OpenID scope가 아니라 resource server scope로 둔다(`scopes`에 넣으면 동의가 끝나지 않는다). 메타데이터 `scopes_supported`에는 따로 넣는다.
  - CIMD 문서 크기 상한은 라이브러리 기본값 5 KB를 그대로 쓴다(64 KB보다 엄격). 가져오기는 PR-03 `safeFetch`(5초).
  - 인가 코드를 재사용하면 라이브러리가 그 코드로 발급된 토큰을 폐기한다(추가 방어).
  - 리프레시 토큰은 브라우저 세션과 무관하게 grant 만료까지 산다(`expiresWithSession: false`). grant는 PR-10 전까지 30일.
  - DCR IP당 시간당 20회 제한은 인스턴스 메모리 기준이다. 30일 미사용 클라이언트 정리는 PR-17(배포·한도)에서 예약 작업으로 넣는다.
- **PR-09 (2026-12-10)**: signed handoff와 비밀 저장.
  - 마이그레이션은 이미 머지된 `20261214000000` 대신 새 파일 `20261214010000_identity_connectors.sql`에 넣었다. handoff 커넥터는 `connect_url`·`handoff_alg`(ES256이면 JWKS URL) 없이 저장되지 않도록 CHECK를 더했다. 콘솔은 비밀 값 대신 `project_secret_status()`로 존재·생성 시각만 읽는다.
  - interaction 쿠키는 `/interaction/<uid>` 경로로 묶여 있어 `/handoff/callback`에는 실리지 않는다. 그래서 콜백은 토큰을 믿지 않은 채 `ag_request`로 uid만 찾아 `/interaction/<uid>/handoff`로 다시 보내고, 거기서 쿠키 확인과 6항목 검증을 한다. 다른 브라우저(로그인 CSRF)는 쿠키가 없어 거절된다.
  - 봉투 암호화는 행의 (project, kind, name, key_version)을 AAD로 묶어 다른 행으로 옮긴 암호문을 거절한다.
  - 콘솔 → `apps/auth` 내부 API는 사용자의 Supabase access token으로 인증하고, `apps/auth`가 조직 멤버십을 직접 확인한다.
  - ES256(JWKS URL) 경로는 단위 수준으로만 구현했고, HTTP 흐름 테스트는 HS256으로 했다(테스트 JWKS 서버가 공인 https 주소여야 해서). PR-16 데모 앱에서 ES256도 확인한다.
  - `sub`에 `@`가 있을 때의 콘솔 경고는 최종 사용자 목록 화면(PR-15)에서 붙인다. 지금은 설정 화면에 안내 문구만 둔다.
- **PR-19 (2026-12-10)**: OIDC federation 커넥터(`apps/auth/src/identity/oidc.ts`, `openid-client` 6.9.1 고정).
  - 테스트용 IdP는 로컬 Keycloak 대신 **두 번째 `oidc-provider` 인스턴스**를 썼다(개발 환경에 Docker가 없음). 실제 IdP 대상 확인(Auth0 또는 Clerk 개발 테넌트)은 PR-16 데모 앱에서 한다.
  - 콜백 주소는 모든 프로젝트가 같은 `<issuer>/oidc/callback` 하나다. handoff와 같은 방식으로, 콜백은 `state`로 interaction uid만 찾아 `/interaction/<uid>/oidc`로 다시 보내고 거기서 쿠키를 확인한다. `state` 기록에는 uid, project, PKCE verifier, nonce, 설정 해시가 들어 있고 1회용(10분)이다.
  - 검사: `state`(서버 기록과 쿠키의 uid), `nonce`(ID 토큰), `iss`(RFC 9207 응답 파라미터와 ID 토큰), `aud`, 서명. 실패 테스트는 state(모르는 값, 같은 브라우저의 다른 로그인, 다른 브라우저), nonce, iss, 재사용, IdP 거절. ID 토큰 자체의 `iss` 불일치는 `openid-client`가 검사하며 별도 HTTP 테스트는 없다.
  - scope는 `openid`만 요청한다. ID 토큰 `sub`가 `external_subject`가 되므로 issuer를 바꾸면 모든 사용자가 새 신원이 된다(콘솔에 경고).
  - 토큰 엔드포인트 인증은 IdP가 지원하면 `client_secret_basic`, 아니면 `client_secret_post`. `private_key_jwt`와 비밀 없는 공개 클라이언트는 아직 지원하지 않는다. client secret은 `project_secrets`(`oidc_client_secret`)에 암호화해 두고 콘솔에 다시 보여 주지 않는다.
  - issuer는 저장할 때 discovery 문서를 읽어 확인하고(safeFetch), 메타데이터는 10분 캐시한다. `ALLOW_PRIVATE_FETCH`(운영에서 거부)는 이제 로컬 테스트 IdP용으로 http도 허용한다.
  - 마이그레이션 `20261215000000_oidc_connector.sql`: oidc 커넥터는 `oidc_issuer`·`oidc_client_id` 없이 저장되지 않는다.
- **PR-10 (2026-12-10)**: 동의 화면과 동의 레코드.
  - 마이그레이션 `20261216000000_consents.sql`(문서의 `20261215000000`은 PR-19가 먼저 썼으므로 PR-14의 감사 로그는 그 뒤 번호를 쓴다). 저장은 RPC `grant_consent()` 하나가 한 트랜잭션으로 한다: 기간·툴·scope 검사 → 기존 활성 동의 `superseded` + 이벤트 → `consents` → `consent_tools`(그때의 `security_hash`) → `consent_events(granted)`. 서비스 롤만 실행할 수 있다. 로컬 Postgres 16에서 실패 3종(기간 초과, 꺼진 툴, scope 없는 쓰기 툴) 뒤 세 테이블이 모두 0행이고, 성공 시 1·1·1행, 재동의 시 활성 1개임을 확인했다.
  - oidc-provider Grant는 동의 기간과 같은 `expiresIn`으로 만들고(타입 정의엔 없지만 `BaseToken` 생성자가 받는다), 그 id를 `consents.oidc_grant_id`에 둔다. RPC가 실패하면 Grant를 지운다. 대체된 동의의 Grant와 토큰은 바로 폐기한다.
  - 액세스 토큰의 `consent_id`는 `extraTokenClaims`에서 RPC `active_consent_for_grant()`로 넣는다. 활성 동의가 없으면 `invalid_grant`로 토큰을 주지 않는다(철회·만료 뒤 리프레시가 실패하는 근거).
  - 쓰기 툴은 클라이언트가 `tools.write`를 요청했을 때만 보이고 기본 미선택이다. 쓰기 툴을 하나도 고르지 않으면 `tools.write`를 Grant에서 `rejectResourceScope`로 거절 처리한다(안 하면 동의 화면이 다시 뜬다).
  - 언어는 `Accept-Language`에서 en/fr 중 더 높은 쪽, 없으면 en. 고른 언어를 `consents.locale`에 남긴다. 문구 버전은 `POLICY_VERSION`(`consent/screen.ts`).
  - 아직 없는 것: 툴 단위 「Customize」 접기 UI(지금은 체크박스를 모두 펼쳐 보인다), 동의 목록·철회 화면(PR-15), 만료 시 `expired` 이벤트 기록(PR-15의 정리 작업).
- **PR-11 (2026-12-10)**: 게이트웨이 인증과 동의 집행.
  - 마이그레이션 `20261217000000_gateway_rpcs.sql`: `gateway_load_project(slug)`, `gateway_load_consent(id)`(둘 다 SECURITY DEFINER, 서비스 롤만 실행). 게이트웨이는 이제 테이블을 직접 읽지 않는다. 로컬 Postgres 16에서 대체·철회된 동의, 삭제된 최종 사용자는 null, `authenticated`는 실행 거부를 확인했다.
  - `gateway_load_project`는 문서 초안과 달리 `draft` 프로젝트도 준다. 콘솔에 `ready` 전환(D-1 7단계)이 아직 없어서다. 그 전환이 생기면 `ready`만으로 좁힌다.
  - 토큰 검사: ES256, `typ: at+jwt`(ID 토큰 혼동 방지), `iss` = `AUTH_ISSUER`, `aud` = `${GATEWAY_PUBLIC_URL}/mcp/<slug>`, `consent_id`·`client_id` 필수. 동의는 `project_id`와 토큰 `sub`(= `end_user_id`)가 모두 맞아야 한다. JWKS는 `${AUTH_ISSUER}/jwks`(oidc-provider 기본 경로)를 10분 캐시, 모르는 kid는 분당 1회 재조회.
  - 캐시: 프로젝트 30초 + 실패 시 60초 stale, 동의 30초(stale 없음), LRU 5,000. 철회 후 10초엔 여전히 통과, 31초엔 401임을 가짜 시계로 테스트한다.
  - `tools/list`·`tools/call`은 「켜짐 ∩ 동의 ∩ 읽기」만. 쓰기 툴은 동의에 있어도 PR-21(호출별 승인) 전까지 내놓지 않는다. 동의하지 않은 툴 호출은 API를 부르지 않고 툴 오류를 돌려준다(감사 기록은 PR-14).
  - 새 환경 변수: 게이트웨이 `GATEWAY_PUBLIC_URL`, `AUTH_ISSUER`(운영에서 둘 다 https 필수), 선택 `AUTH_JWKS_URL`. 사업자 API에 사용자 assertion을 붙이는 일은 PR-12다. 그 전까지 게이트웨이를 공개 배포하지 않는다는 원칙은 그대로다.
- **PR-12 (2026-12-10)**: 사용자 assertion과 subject-bound 파라미터.
  - `apps/gateway/src/assertion.ts`: ADR-2 형식 그대로(`typ: agent-gate+jwt`, `iss` = `GATEWAY_PUBLIC_URL`, `aud` = `upstream_base_url`의 origin, `sub` = `external_subject`, `client_id`·`project`·`tool`·`consent_id`, 60초, `jti` = 요청마다 새 UUID). 키는 `ASSERTION_JWKS`(첫 키로 서명, 모든 키를 `/.well-known/jwks.json`에 공개, 비공개 멤버 제거). 운영에서 없으면 기동 거부, 개발은 기동마다 임시 키. `request_id`는 PR-14 감사 로그가 생기면 같은 값으로 맞춘다.
  - 봉투 암호화(`Envelope`)를 `packages/core/src/crypto`로 옮겼다(apps/auth는 재수출). 게이트웨이는 RPC `gateway_load_upstream_headers`(마이그레이션 `20261218000000_upstream_headers.sql`)로 암호문만 읽고 직접 연다. 복호화 결과는 5분 캐시. 정적 헤더는 `assertion_header` 모드에서만 붙이고, 게이트웨이가 정하는 헤더(Host, Cookie, `agent-gate-*` 등)는 저장도 전송도 거부한다. 그 모드에서는 `Authorization`이 비므로 API 키용으로 허용한다. 프로젝트당 정적 헤더는 하나다.
  - subject-bound(ADR-14): `tools.bound_params` = `[{ arg, bound: "subject" }]`. 경로·쿼리·헤더 파라미터만 묶을 수 있고, 스펙 재업로드로 사라진 인자는 무시한다. 묶인 인자는 `toAgentTool`(콘솔 미리보기와 게이트웨이가 같은 함수)에서 스키마·required에서 빠지고, `buildUpstreamRequest`가 에이전트가 보낸 값을 버린 뒤 `external_subject`로 채운다. 묶음 변경은 `security_hash`에 넣지 않았다(호출을 더 좁히는 방향이라 재검토를 강제하지 않음).
  - 콘솔: 툴마다 「User ID parameters」(이름이 `userId` 등이면 제안 표시, 사업자가 버튼으로 확정), 프로젝트에 「How your API knows the user」(전송 방식, API 키 헤더 저장, 검증 방법 안내). 정적 헤더 값은 apps/auth 내부 API `PUT …/upstream-auth`가 암호화해 저장한다.
  - 새 환경 변수: 게이트웨이 `ASSERTION_JWKS`, `AG_KEK_V1`(apps/auth와 같은 값). 둘 다 운영 필수.
- **PR-13 (2026-12-10)**: PII v2 (ADR-7, B-10, B-11).
  - `packages/core/src/pii/`: `detect.ts`(값 패턴), `keys.ts`(키 이름), `policy.ts`(필드 정책·`x-agent-gate-pii`), `index.ts`(`maskPii`). 패턴은 한 번에 모든 후보 구간을 찾고 겹치면 앞·긴 것을 남긴다. 숫자는 글자·숫자·「구분자+글자」에 붙어 있으면 후보가 아니다(`ORD-2026-000123-4567`).
  - 문서와 다르게 정한 점: (1) 키 이름은 「포함」이 아니라 단어 단위로 맞춘다(`hotel`≠`tel`, `business`≠`sin`). 5자 이상 키워드만 앞뒤 붙은 형태(`useremail`, `phonenumber`)도 잡는다. (2) SIN·SSN은 자유 텍스트에서 구분자 있는 형식만 잡는다(구분자 없는 9자리는 주문번호와 구별이 안 됨). 키 이름(`sin`, `ssn`)이면 형식과 무관하게 가린다. 주민번호도 하이픈 형식만. (3) 카드는 Luhn에 더해 발급사 접두사(2221–2720, 3x, 4, 51–55, 6)를 본다. epoch ms(1로 시작)가 여기서 빠진다. (4) 카드·SIN·SSN·주민번호 키라도 값에 숫자가 없으면 가리지 않는다(`card_brand: "visa"`).
  - 정책: 경로 문법은 `a.b`, `[*]`, `*`, `**`. 규칙은 `tool`로 툴 한정 가능. 여러 규칙이 겹치면 drop > mask > allow. `allow` 아래에서는 키 이름 규칙과 이메일·전화 패턴이 꺼지고 카드·SIN·SSN·주민번호는 그대로 가린다. 스펙의 `x-agent-gate-pii`는 업로드 때 `source: "spec"` 규칙으로 바뀌어 이전 스펙 규칙을 대체한다(콘솔 규칙은 유지).
  - 실패 처리: 256 노드마다 시간을 재고 200 ms를 넘거나 예외가 나면 `PiiMaskingError`. 게이트웨이는 응답 대신 툴 오류를 돌려주고 로그에는 오류 이름만 남긴다. 저장된 정책이 깨져 있으면 규칙 없음(가장 많이 가림)으로 동작한다.
  - 마이그레이션 `20261219000000_masking_policy.sql`: `masking_policy` 모양·크기 CHECK. 감사 로그 카운트 종류에 `iban`, `dob`, `address`, `secret`, `field`가 추가됐다(PR-14에서 그대로 저장).
  - 남은 것: 「비정형 필드」 표시(자유 텍스트 필드 안내)는 콘솔에 아직 없다. PR-26 토큰화 때 함께 본다.
- **PR-14 (2026-12-10)**: 감사 로그 기록과 조회 (ADR-13, B-17).
  - 마이그레이션 `20261220000000_audit_logs.sql`(문서의 `20261215000000`은 PR-19가 먼저 씀). E절 초안대로 월 파티션·추가 전용·`audit_purge`·`audit_insert_batch`(서비스 롤만, 한 번에 500행까지). 초안과 다른 점: (1) `oauth_client_id uuid` 대신 토큰에 있는 `client_id` 텍스트를 저장한다. (2) 그달 파티션이 없어도 배치를 잃지 않도록 DEFAULT 파티션을 둔다. (3) TRUNCATE도 막는다. (4) 게이트웨이 시계는 하루 안쪽일 때만 믿는다. pg_cron이 있으면 매월 25일 다음 달 파티션을 만든다(Supabase에서 확장을 켜야 함). 요금제별 보존 작업은 요금제가 생기는 PR-23에서 건다.
  - 로컬 Postgres 16 확인: 배치 2행 기록, UPDATE·DELETE·TRUNCATE 실패, `reason`에 자유 문구를 넣으면 거부, `authenticated`는 RPC 실행 불가, `audit_purge`만 삭제 가능, 파티션 5개 모두 RLS 켜짐.
  - `apps/gateway/src/audit.ts`: 메모리 큐, 1초 또는 100건마다 배치, 실패하면 앞에 남겨 두고 최대 30초까지 늦추며 다시 시도. 큐가 5,000건이면 `/mcp` 요청이 503(`Retry-After: 5`). 종료 신호에 남은 행을 쓴다.
  - 기록 지점은 `tools/call` 하나다. 결과마다 정확히 1행: `ok`, `denied`(`tool_not_granted`, `unknown_tool`), `error`(`upstream_http_error`, `upstream_timeout`, `masking_failed`, `invalid_arguments` 등 고정 코드). 인자가 틀린 호출은 사업자 API를 부르지 않았지만 에이전트 쪽 실패라 `error`로 둔다(ADR-15 호출 수에 들어감, PR-23에서 다시 볼 것). 에이전트가 보낸 툴 이름은 식별자 형식일 때만 저장한다. 401/403(토큰·동의 단계)은 사용자를 특정할 수 없어 기록하지 않는다(D-3의 「4단계 이후」).
  - `request_id`는 호출마다 새로 만들고, 그 호출의 assertion `jti`와 같은 값이다. 사업자 API 로그와 감사 로그를 이 값으로 맞춰 볼 수 있다(PR-12 메모의 약속).
  - 콘솔 `/dashboard/projects/[id]/audit`: 사용자 ID(사업자의 user ID), 툴, 결과로 거르고 50행씩 이전 페이지로 넘긴다.
- **PR-15 (2026-12-10)**: 철회와 연결 관리 (D-4).
  - 마이그레이션 `20261221000000_revoke_consent.sql`: RPC `revoke_consent(project, consent, actor, end_user?)`는 활성 동의만 `revoked`로 바꾸고 `consent_events(revoked)`를 한 트랜잭션에 쓴 뒤 grant id를 돌려준다. 프로젝트나 사용자가 다르면 아무것도 바꾸지 않고 null. `revoke_consent_by_grant`는 `/token/revocation`용. 둘 다 서비스 롤만. 로컬 Postgres 16에서 다른 사용자·다른 프로젝트·두 번째 철회가 모두 null, 철회 뒤 `gateway_load_consent`가 null, `authenticated` 실행 거부를 확인했다.
  - 철회는 세 진입점 모두 `apps/auth/src/connections/revoke.ts` 하나로 간다: DB 철회 → oidc-provider Grant와 그 아래 토큰 삭제. 리프레시는 `invalid_grant`, 게이트웨이는 30초 캐시가 끝나면 401.
  - 최종 사용자: `/connections?project=<slug>`. 프로젝트의 신원 연결(handoff·OIDC)을 interaction 밖에서 다시 쓴다. 로그인 요청 id가 `conn_`으로 시작하면 공용 콜백(`/handoff/callback`, `/oidc/callback`)이 `/connections/...`로 돌려보내고, 시작할 때 심은 쿠키(`ag_conn_req`)로 같은 브라우저인지 확인한다. 로그인 후 세션은 15분, 서버 쪽 기록(`oidc_payloads`, 해시 키), 쿠키는 `/connections` 경로·HttpOnly·SameSite=Lax. 철회 폼에는 세션별 CSRF 토큰이 있고, 세션의 `end_user_id`로만 철회할 수 있다. 화면은 영어·프랑스어. 동의 화면의 「언제든 끌 수 있다」 문구에 이 페이지 링크를 붙였다.
  - 사업자: 콘솔 `/dashboard/projects/[id]/consents`(활성·전체, 사용자 ID로 거르기) → 내부 API `DELETE /internal/projects/:id/consents/:consentId` → `revoked_by='business'`, `admin_events(consent.revoked)`.
  - 클라이언트: `/token/revocation`(이미 켜져 있던 oidc-provider 기능)에서 리프레시 토큰을 철회하면 oidc-provider가 grant를 지우며 `grant.revoked`를 내보낸다. 이를 받아 `revoked_by='client'`로 기록한다. 같은 이벤트가 리프레시 토큰 재사용 감지에서 나오면 `system`이다. 액세스 토큰은 JWT라 oidc-provider가 철회를 받지 않는다(15분 뒤 만료, 동의 상태로 30초 내 차단).
- **PR-21 (2026-12-10)**: 쓰기 작업 승인 (ADR-8). 결정 기록(Q4)에 따라 쓰기 툴은 이 흐름을 거칠 때만 서비스한다.
  - 마이그레이션 `20261222000000_approvals.sql`: 테이블 `approvals`(RLS 켜고 정책 없음, 서비스 롤만). RPC `approval_request`는 동의가 활성이고 `tools.write`가 있으며 툴이 그 동의에 `write`로 들어 있고 켜져 있을 때만 만든다. 같은 (동의, 툴, 인자 해시)의 대기 중 승인이 있으면 재사용하고, 동의당 대기 20개를 넘으면 `too_many_pending`. 유효 시간 10분. `approval_consume`은 승인된·미사용·미만료 승인을 한 번만 `used_at`으로 바꾼다. `approval_decide`는 본인·대기 중·미만료·활성 동의일 때만 결정한다. 로컬 Postgres 16에서 재사용, 읽기 툴 거부, 승인 전 소비 null, 다른 사용자 결정 거부, 두 번째 소비 null, 만료 승인 소비 거부, `authenticated`의 테이블 접근 거부를 확인했다.
  - 설계와 다른 점: (1) 승인 페이지가 인자를 보여 줘야 하므로 인자를 봉투 암호화(`kind = approval_args`, `name = 승인 id`)로 DB에 두고, 결정 즉시(또는 만료 후 pg_cron 15분 작업이 있으면 그때) 지운다. 원문은 저장하지 않는다. (2) 재시도 확인에 `requestState` 대신 (동의, 툴, 인자 해시)로 찾는다. 해시는 `sha256("agent-gate/approval/v1\n" + 툴 id + "\n" + 정규화 JSON)`이고, 서버가 넣는 사용자 ID 파라미터는 뺀다. (3) 승인 페이지 경로는 `/approve/<id>`가 아니라 `/connections/approve/<id>`다. 「Your connections」의 로그인과 세션(쿠키 경로 `/connections`)을 그대로 쓰기 위해서다. 파일도 `apps/auth/src/approve/*` 대신 `connections/routes.ts`에 있다. (4) `Idempotency-Key`는 승인 id다.
  - 게이트웨이: 쓰기 툴은 토큰과 동의 모두 `tools.write`일 때만 목록에 나온다. 호출하면 먼저 소비할 승인을 찾고, 없으면 승인을 만들어 URL elicitation을 지원하는 2026-07-28 클라이언트에는 `input_required`(`elicitUrl`)를, 그 밖에는 링크를 담은 툴 오류를 돌려준다(실험 결과 2025 클라이언트에는 SDK가 `input_required`를 돌려줄 수 없다). 사용자가 elicitation에서 거절하면 `approval_declined`. 감사 이유에 `approval_required`, `approval_declined`, `approval_limit`를 더했다. PRM `scopes_supported`에 `tools.write`를 더했다.
  - 승인 페이지: 링크를 연 브라우저가 로그인돼 있지 않으면 사업자 로그인을 거친 뒤 같은 페이지로 돌아온다. 세션의 `end_user_id`가 승인의 주인과 다르면 403이고 내용을 보이지 않는다. 툴 이름·설명·클라이언트 이름·인자(이스케이프)를 보이고 Approve/Deny 폼(세션 CSRF)을 둔다. 결정·만료·사용된 승인은 410. 영어·프랑스어. 동의 화면의 쓰기 그룹 안내에 「변경마다 승인을 기다린다」를 더했다.
- **PR-16 (2026-12-10)**: 데모 사업자 앱 `apps/demo-shop`(Maple Tea Co.). 사용법은 `docs/demo-shop.md`.
  - 사업자가 붙이는 것만 담았다: 자체 로그인, handoff connect URL(HS256 비밀 또는 ES256 개인 JWKS, ES256이면 `/.well-known/jwks.json` 공개), `x-agent-gate-pii` 표시가 있는 OpenAPI 3.1 스펙(`/openapi.json`, 읽기 3개·쓰기 1개), assertion 검증 미들웨어(`typ`·`iss`·`aud`=자기 origin·ES256·120초·`jti` 1회). 다른 고객의 주문 id는 404로 없는 것처럼 답하고, 취소는 `Idempotency-Key`별로 처음 응답을 되돌려준다. 고객 데이터는 모두 가짜(`example.com`, `555`).
  - 완료 기준의 「A의 토큰으로는 A의 주문만」은 프로세스 안 수용 테스트(`apps/demo-shop/src/e2e.test.ts`)로 확인한다: 데모 스펙 → `parseSpec`·`generateTools`(경고 0) → 실제 게이트웨이 → 실제 assertion → 데모 API. 응답에서 이메일·전화·주소가 마스킹되고, 쓰기 툴은 승인 후에만 실행된다.
  - PR-09에서 미뤘던 ES256 handoff를 이 테스트에서 apps/auth의 `verifyHandoff`(6항목)로 확인했다(로컬 JWKS URL, safeFetch의 사설망 허용).
  - 아직 못 한 것: 「콘솔에 올리고 15분 안에 ready」는 Supabase가 있는 환경에서 사람이 따라 하는 절차로 남겼다(`docs/demo-shop.md`). 실제 Auth0/Clerk 테넌트로 OIDC 커넥터를 확인하는 일(PR-19 메모)은 테넌트가 필요해 배포 뒤(PR-17·18)로 넘긴다.
- **PR-17 (2026-12-10)**: 배포 준비와 기본 한도 (B-09, B-23, B-25). 절차는 `docs/deploy.md`.
  - **지역 변경**: Fly.io가 몬트리올(`yul`)을 폐지해(지역 통합, 현재 목록에 없음) Fly 앱은 토론토(`yyz`)에 둔다. 모두 캐나다 안이고 DB는 그대로 Supabase `ca-central-1`(몬트리올)이다. ADR-5·ADR-6과 F절의 「몬트리올 단일 셀」은 「캐나다 단일 셀(DB 몬트리올, 앱 토론토)」로 읽는다. 퀘벡 Law 25 자료(PR-18)에는 처리 위치를 토론토로 적는다.
  - `apps/gateway/Dockerfile`, `apps/auth/Dockerfile`: 저장소 루트에서 빌드, 운영 의존성만 설치, 빌드 단계 없이 TypeScript를 그대로 실행, 테스트 파일 제거, `node` 사용자. 로컬 Docker에서 두 이미지를 빌드하고 운영 설정으로 띄워 `/healthz` 200을 확인했다.
  - `fly.gateway.toml`, `fly.auth.toml`: `yyz`, 상시 2대(`min_machines_running = 2`, 자동 중지 끔), `/healthz` 검사, rolling 배포. 도메인은 아직 `agentgate.example` 자리표시자다.
  - CI: gitleaks(푸시·PR 범위의 커밋 검사, PR-16 테스트의 가짜 비밀 하나는 `.gitleaksignore`), 두 이미지 빌드, 그리고 `main` 푸시 때 저장소 변수 `FLY_DEPLOY=true`와 비밀 `FLY_API_TOKEN`이 있을 때만 도는 배포(auth → gateway 순).
  - 한도: `apps/gateway/src/rate-limit.ts` 토큰 버킷(동의당 분당 60, 프로젝트당 600, 환경 변수로 조정). 둘 중 하나라도 비면 아무것도 차감하지 않고 툴 오류 + 감사 `denied`/`rate_limited`. 인스턴스별이라 2대면 최대 2배(PR-22에서 공유 카운터).
  - 게이트웨이도 운영에서 Supabase 설정이 없으면 기동을 거부한다(전에는 메모리 데모 저장소로 떴다). auth는 이미 그랬다.
  - B-23: `docs/security/supabase-settings.md`에 운영 기준(확인 메일, 최소 8자, 유출 비밀번호 차단(Pro 요금제 필요), TOTP MFA, URL, 키 위치)을 적고, 로컬 `supabase/config.jsonc`도 같은 값으로 맞췄다(유출 비밀번호 검사는 로컬에 없음). 콘솔의 MFA 입력 단계는 아직 없다.
  - 아직 못 한 것: 실제 Fly 앱 생성·비밀 설정·첫 배포와 운영 Supabase 설정 확인은 계정이 있는 사람이 해야 한다(완료 기준의 「yul에 2대씩 뜨고 /healthz 200」, 「운영 설정이 문서와 일치」).
- **PR-18 (2026-12-11)**: 랜딩, 문서, 수용 기록.
  - 콘솔 랜딩(`apps/web/src/app/page.tsx`)을 단계·기능·FAQ·CTA로 다시 썼고, 공개 `/security` 페이지(저장하는 것·안 하는 것, 보호 방식, 하위 처리자와 위치, DPA·72시간 통지)를 더했다. 둘 다 F절의 사실만 쓴다.
  - 동의 화면에 F절이 요구한 국외 이전 문구(「결과는 <클라이언트>로 보내지며 캐나다 밖에 보관될 수 있다」, en/fr)를 넣었다.
  - 문서: `docs/quickstart.md`(사업자용, 스펙·로그인 연결·assertion 검증 코드·런칭 체크리스트), `docs/security/`(`subprocessors.md`, `incident-response.md`(72시간 통지, 사고 기록부), `access.md`(접근 목록·분기 검토), `pia-package.md`(Law 25 영향평가용 정보), 기존 `supabase-settings.md`), `docs/legal/dpa-template.md`(**변호사 검토 전 초안**, CCPA 서비스 제공자 조항 포함), `.github/dependabot.yml`.
  - `docs/acceptance.md`: 수용 시나리오 7단계마다 지금 CI에서 통과하는 자동 테스트를 대응시켰다. claude.ai·Claude Code 실제 실행은 공개 배포(https)가 있어야 해서 아직 비어 있다. 완료 기준의 「claude.ai와 Claude Code에서 통과」는 배포 후 이 표를 채워야 끝난다.
