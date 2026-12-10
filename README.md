# Agent Gate (Agent-MCP)

기존 웹서비스의 API를 AI 에이전트용 **원격 MCP 서버**로 열어 주고, 최종 사용자가 **동의·철회**하며, 응답의 **개인정보를 마스킹**하고, 모든 호출을 **감사 로그**로 남기는 플랫폼입니다. 1차 시장은 캐나다 → 미국입니다.

## 구성

```
apps/
  web/        Next.js 16 (App Router) 사업자 콘솔 · 이후 OAuth 동의 화면
  gateway/    원격 MCP 게이트웨이 (Express 5 + MCP TypeScript SDK v2, 2026-07-28 + 2025 호환)
  auth/       OAuth 2.1 인가 서버 (oidc-provider 9, Express 5): 에이전트 등록(CIMD·DCR), 최종 사용자 로그인·동의
packages/
  core/       공용 타입, PII 마스킹 (웹·게이트웨이 공용)
supabase/
  migrations/ Postgres 스키마 + RLS
```

요청 흐름: 에이전트 → `gateway /mcp/<project-slug>` → (3주차) OAuth 토큰·동의 범위 확인 → OpenAPI 정의대로 사업자 API 호출 → PII 마스킹 → (4주차) 감사 로그 기록 → 응답.

## 사용 흐름 (2주차 기준)

1. 콘솔에서 프로젝트를 만들고 OpenAPI 3 스펙(JSON/YAML)을 올립니다. API 작업 하나가 MCP 툴 하나가 되며, 처음에는 모두 꺼져 있습니다.
2. 에이전트에 허용할 툴을 켭니다("Turn on all read-only tools"로 조회용만 한 번에 켤 수 있음).
3. 프로젝트의 MCP URL을 Claude 등에 등록하면, 켜진 툴만 보이고 호출 시 사업자 API를 대신 호출합니다. 응답의 이메일·전화번호 등은 마스킹됩니다.

게이트웨이는 연결 시점에 주소를 검사해 공인 주소(global unicast)로만 연결하고(DNS 리바인딩 방지), 프로덕션에서는 `https://` API만 허용합니다. 로컬에서 테스트 API를 쓰려면 `apps/gateway/.env`에 `ALLOW_PRIVATE_UPSTREAMS=true`를 넣으세요.

## 로컬 실행

필요: Node 22.18+ (게이트웨이는 TypeScript를 Node로 바로 실행), pnpm 10, Docker(Supabase 로컬 스택용)

```bash
pnpm install

# 1) Supabase 로컬 스택 + 마이그레이션 적용
npx supabase start          # 출력되는 API URL / publishable key / service_role key 를 메모
npx supabase db reset       # supabase/migrations 적용

# 2) 환경 변수
cp apps/web/.env.example apps/web/.env.local          # URL, publishable key
cp apps/gateway/.env.example apps/gateway/.env        # URL, service_role key (서버 전용)
cp apps/auth/.env.example apps/auth/.env              # 인가 서버 (개발용 로그인 스텁 켜짐)

# 3) 실행 (각각 다른 터미널)
pnpm dev:web        # http://localhost:3000
pnpm dev:gateway    # http://localhost:8787  (Supabase 미설정 시 demo 프로젝트만 제공)
pnpm dev:auth       # http://localhost:8788  (/.well-known/oauth-authorization-server)
```

게이트웨이 확인:

```bash
curl http://localhost:8787/healthz
npx @modelcontextprotocol/inspector   # Streamable HTTP, URL: http://localhost:8787/mcp/demo
```

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `pnpm typecheck` | 전체 타입 검사 |
| `pnpm lint` | 웹 ESLint |
| `pnpm test` | core·gateway·auth 테스트 (Vitest) |
| `pnpm build` | 전체 빌드 |

## 데이터 모델

| 테이블 | 용도 | 쓰기 주체 |
| --- | --- | --- |
| `profiles` | 사업자 계정 프로필 (가입 시 자동 생성) | 본인 |
| `organizations`, `organization_members` | 조직과 멤버(owner/admin/member). 가입 시 개인 조직 자동 생성 | 서비스 롤 |
| `projects` | 에이전트에 여는 API 하나 = 프로젝트 하나. 조직 소유(`org_id`), 지역은 현재 `ca`만, slug 불변·재사용 금지, 소프트 삭제 | 조직 멤버 |
| `api_specs` | 업로드된 OpenAPI 원문 | 소유자 |
| `tools` | OpenAPI 작업 하나 = MCP 툴 하나, on/off·민감도·호출 한도, 인자→HTTP 매핑(`binding`) | 소유자 |
| `tool_revisions` | 툴 정의가 바뀐 기록(스펙 업로드 시 `apply_spec`이 기록) | `apply_spec` |
| `oauth_clients` | 연결된 에이전트 클라이언트(전역, CIMD URL 또는 DCR) | 서비스 롤(`apps/auth`) |
| `oidc_payloads` | 인가 서버 저장소. 코드·토큰·세션 id는 SHA-256 해시로만 저장 | 서비스 롤(`apps/auth`) |
| `end_users` | 사업자의 최종 사용자 (외부 식별자만 저장) | 서비스 롤 |
| `consents` | (PR-10에서 다시 만듦) 사용자 × 에이전트별 허용 툴, 만료, 철회 | 서비스 롤 |
| `audit_logs` | (PR-14에서 다시 만듦) 툴 호출 기록, 마스킹 건수(값은 저장 안 함) | 서비스 롤 |

모든 테이블에 RLS가 켜져 있고, 사업자는 자기 조직 프로젝트의 행만 봅니다. 콘솔 변경 이력은 `admin_events`에 남깁니다.

## MVP 로드맵

- [x] **1주차**: 프로젝트 골격, 인증, 사업자 콘솔 기본 화면, DB 스키마
- [x] 2주차: OpenAPI 파서 → MCP 툴 변환, 원격 MCP 엔드포인트에 생성된 툴 연결 (PII 마스킹도 미리 연결)
- [ ] 3주차: OAuth 2.1 동의 화면, 토큰 발급·철회, PII 마스킹 미들웨어 연결
- [ ] 4주차: 감사 로그 화면, 데모 서비스 연결, Claude에서 실제 호출 테스트, 랜딩 페이지
