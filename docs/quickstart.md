# Agent Gate quickstart

Open your API to AI assistants in about an hour. You need an OpenAPI 3.x spec, a way
for your customers to sign in (your own login or an OpenID Connect provider such as
Auth0 or Clerk), and a few lines of code on your API.

A complete working example is the demo store in `apps/demo-shop` (see `docs/demo-shop.md`).

## 1. Create a project

Sign up at the console and create a project. The **slug** becomes part of your MCP URL,
`https://mcp-ca.agentgate.example/mcp/<slug>`, and cannot change later.

## 2. Upload your OpenAPI spec

On the project page, upload your spec (JSON or YAML, up to 2 MB).

- Each operation becomes a tool. `GET` operations are **read** tools; everything else is
  a **write** tool that runs only after the customer approves each call.
- Tools start **off**. Check the agent preview ("what the agent sees") and turn on the ones you want.
- Set the **API base URL** (the spec's first server is suggested). In production it must be `https://`.
- Mark personal fields in your response schemas so they are always masked:

  ```yaml
  email:
    type: string
    x-agent-gate-pii: mask   # mask | allow | drop
  ```

  Agent Gate also masks emails, phone numbers, card numbers, SINs, SSNs and similar
  values it detects, even without marks. You can add rules under **Personal data masking**.

- If a path or query parameter is the user's own id (`userId`, `customerId`, …), confirm it
  under **User ID parameters**. Agent Gate then fills it from the signed-in customer and
  ignores whatever the agent sends.

## 3. Connect your sign-in

Under **End-user sign-in**, choose one:

### Signed handoff (any login)

Agent Gate sends the customer's browser to your **connect URL** with `?ag_request=<id>`.
Your page makes sure they are signed in, then signs a short JWT and redirects back:

```ts
import { SignJWT } from "jose";

app.get("/agent-gate/connect", requireLogin, async (req, res) => {
  const token = await new SignJWT({ ag_request: String(req.query.ag_request) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("<your project slug>")
    .setAudience("https://auth-ca.agentgate.example")
    .setSubject(req.user.id) // your customer id; never an email
    .setIssuedAt()
    .setExpirationTime("60s")
    .setJti(crypto.randomUUID())
    .sign(new TextEncoder().encode(process.env.AGENT_GATE_HANDOFF_SECRET));
  res.redirect(303, `https://auth-ca.agentgate.example/handoff/callback?token=${token}`);
});
```

Create the handoff secret in the console (it is shown once). If you prefer not to share a
secret, use ES256 and give Agent Gate your public JWKS URL instead.

### OpenID Connect (Auth0, Clerk, Okta, Cognito, …)

Create an application in your provider with the redirect URL
`https://auth-ca.agentgate.example/oidc/callback`, then enter its issuer URL, client id
and client secret in the console. The ID token's `sub` becomes the customer's identity.

## 4. Check who is asking, on your API

Every call from Agent Gate carries a signed **user assertion**, by default as
`Authorization: Bearer <JWT>`. Verify it and use `sub` as the signed-in customer:

```ts
import { createRemoteJWKSet, jwtVerify } from "jose";

const jwks = createRemoteJWKSet(new URL("https://mcp-ca.agentgate.example/.well-known/jwks.json"));

export async function agentGateUser(req) {
  const token = req.headers.authorization?.replace(/^Bearer /, "");
  const { payload } = await jwtVerify(token, jwks, {
    issuer: "https://mcp-ca.agentgate.example",
    audience: "https://api.your-company.example", // your API's origin
    typ: "agent-gate+jwt",
    algorithms: ["ES256"],
    maxTokenAge: "120s",
  });
  return payload.sub; // the id your sign-in gave Agent Gate
}
```

The assertion also carries `client_id` (which assistant), `tool`, `consent_id` and a
unique `jti` that matches the request id in your Agent Gate audit log. If your API
needs its own API key, switch **How your API knows the user** to the
`Agent-Gate-Assertion` header and store the key there; it is encrypted and sent with every call.

Write tools also send an `Idempotency-Key` header. Honour it so a retried call is not applied twice.

## 5. Share your MCP URL

Give customers the **MCP server URL** from the project page. In Claude, ChatGPT or
Cursor they add it as a custom connector; their browser goes through your sign-in and
lands on the consent screen, where they choose tools and a time period.

- Customers manage or turn off connections at `https://auth-ca.agentgate.example/connections?project=<slug>`.
- You see every call under **Audit log** and can turn off any connection under **Consents**.
- Default limits: 60 calls per minute per connection, 600 per project.

## Checklist before launch

- [ ] Only the tools you mean to offer are on, and their descriptions read well in the agent preview.
- [ ] Personal fields in responses are marked or covered by masking rules.
- [ ] Your API rejects calls without a valid assertion, and only returns the `sub` customer's data.
- [ ] Your handoff never puts an email in `sub`.
- [ ] Your privacy policy names Agent Gate as a service provider (see `docs/legal/dpa-template.md`).
