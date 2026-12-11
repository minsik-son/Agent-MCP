# Vestibule (구 Agent Gate) — 작업 가이드

- **설계 기준은 `docs/architecture.md`** 입니다. 새 작업은 그 문서 G절의 PR 순서와 완료 기준을 따르고, H절(하지 말 것)을 어기는 제안은 문서를 먼저 고치기 전에는 받아들이지 않습니다.

- 모노레포: pnpm workspace (`apps/web`, `apps/gateway`, `packages/core`). Node 22.
- 변경 후 `pnpm typecheck && pnpm lint && pnpm test && pnpm build` 가 통과해야 합니다.
- `apps/web` 은 Next.js 16 입니다. 학습 데이터와 API가 다를 수 있으니 `apps/web/AGENTS.md` 와
  `node_modules/next/dist/docs/` 를 먼저 확인하세요. `middleware.ts` 대신 `src/proxy.ts` 를 씁니다.
- Supabase 접근: 서버에서는 `@/lib/supabase/server` 의 `createClient()`, 로그인 확인은 `@/lib/auth` 의 `requireUser()`.
- DB 변경은 `supabase/migrations/` 에 새 파일로 추가하고, 새 테이블에는 반드시 RLS 정책을 붙입니다.
- `apps/gateway` 와 `packages/core` 는 빌드 없이 Node의 타입 제거로 실행됩니다. 상대 import에는 `.ts` 확장자를 붙이고,
  enum·생성자 매개변수 프로퍼티 같은 비지움 문법은 쓰지 마세요(`erasableSyntaxOnly`).
- 게이트웨이는 서비스 롤 키를 쓰므로 RLS를 우회합니다. 프로젝트·사용자 범위 검사를 코드에서 직접 하세요.
- 개인정보 원문은 로그·DB에 남기지 않습니다(감사 로그에는 마스킹 건수만).
- UI 문구는 영어(북미 시장), 문서·주석은 한국어/영어 모두 괜찮습니다.
