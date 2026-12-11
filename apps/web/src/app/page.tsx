import Link from "next/link";
import { SiteFooter, SiteHeader } from "./site";

const CLIENTS = ["Claude", "ChatGPT", "Cursor", "VS Code", "Any remote MCP client"];
const BADGES = ["Data stays in Canada", "PIPEDA", "Quebec Law 25", "English and French"];

const STEPS = [
  {
    title: "Upload your OpenAPI spec",
    body: "Each operation becomes an MCP tool. You choose which tools are on, and preview exactly what an agent will see.",
  },
  {
    title: "Connect your sign-in",
    body: "A 20-line handoff from your existing login, or Auth0, Clerk or any OpenID Connect provider. No new accounts for your customers.",
  },
  {
    title: "Share one URL",
    body: "Customers add your MCP URL to their AI assistant, sign in with you, pick what it may do, and they're connected.",
  },
];

const WITHOUT = [
  "Customers paste their password into an AI tool, or the agent scrapes your site",
  "Every response goes to the agent as is, emails and card numbers included",
  "An agent can cancel or delete things nobody approved",
  "No record of which agent did what, for whom",
];

const WITH = [
  "Customers sign in with you and choose which tools, for how long",
  "Personal information is masked before anything leaves your API",
  "Changes wait for the customer to approve that exact action",
  "Every call is in an append-only audit log",
];

const FAQ = [
  {
    q: "Do you store my customers' data?",
    a: "No response content and no argument values. Vestibule keeps the opaque customer id you give it, consent records, and call metadata such as tool name, status and masking counts.",
  },
  {
    q: "What does my team need to build?",
    a: "A sign-in handoff page (or an OpenID Connect provider you already have) and a check for the signed assertion on your API. The quickstart walks through both.",
  },
  {
    q: "Which AI assistants work?",
    a: "Any client that supports remote MCP servers with OAuth, including Claude, ChatGPT and Cursor. New MCP features arrive without changes on your side.",
  },
  {
    q: "What does it cost?",
    a: "Vestibule is free during the beta. Paid plans will be priced by connected customers and calls.",
  },
];

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main className="flex flex-1 flex-col">
        {/* Hero: centered headline, two CTAs, product visual below (dev tool landing pattern). */}
        <section className="relative overflow-hidden border-b border-line">
          <div className="hero-glow pointer-events-none absolute inset-0" aria-hidden="true" />
          <div className="bg-grid pointer-events-none absolute inset-0" aria-hidden="true" />
          <div className="relative mx-auto flex w-full max-w-6xl flex-col items-center px-6 pt-20 pb-16 text-center sm:pt-28">
            <Link
              href="/signup"
              className="inline-flex items-center gap-2 rounded-full border border-line bg-surface/80 px-3 py-1 text-xs text-muted hover:text-fg"
            >
              <span className="rounded-full bg-accent-soft px-2 py-0.5 font-medium text-accent">Beta</span>
              Free for Canadian SaaS and commerce teams
              <span aria-hidden="true">→</span>
            </Link>
            <h1 className="mt-8 max-w-4xl text-4xl font-semibold tracking-tighter text-balance sm:text-6xl lg:text-7xl">
              Let AI agents in. <span className="text-subtle">Keep your customers in charge.</span>
            </h1>
            <p className="mt-6 max-w-2xl text-lg text-muted text-pretty">
              Vestibule turns your existing API into a secure MCP server for Claude, ChatGPT and Cursor, with customer
              consent, personal information masking and audit logs built in.
            </p>
            <div className="mt-10 flex flex-wrap justify-center gap-3">
              <Link href="/signup" className="rounded-md bg-accent px-5 py-3 text-sm font-semibold text-bg hover:bg-accent/90">
                Connect your API
              </Link>
              <Link href="/security" className="rounded-md border border-line-strong bg-bg/60 px-5 py-3 text-sm font-medium hover:bg-hover">
                See how data is handled
              </Link>
            </div>

            <FlowVisual />
          </div>
        </section>

        <section className="border-b border-line">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-6 text-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-subtle">
              <span>Works with</span>
              {CLIENTS.map((c) => (
                <span key={c} className="font-medium text-muted">
                  {c}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {BADGES.map((b) => (
                <span key={b} className="rounded-full border border-line px-2.5 py-1 text-xs text-muted">
                  {b}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* Problem → solution, side by side. */}
        <section className="mx-auto w-full max-w-6xl px-6 pt-24">
          <SectionHeading
            eyebrow="Why Vestibule"
            title="Agents are already at your door"
            body="Your customers want to use your product from their AI assistant. Without a safe way in, they find an unsafe one."
          />
          <div className="mt-10 grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-line bg-surface p-6">
              <p className="text-sm font-medium text-subtle">Without Vestibule</p>
              <ul className="mt-4 space-y-3">
                {WITHOUT.map((t) => (
                  <li key={t} className="flex gap-3 text-sm text-muted">
                    <Mark kind="no" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-accent/40 bg-surface p-6 shadow-[0_0_0_1px_var(--color-accent-soft),0_20px_60px_-30px_var(--color-accent)]">
              <p className="text-sm font-medium text-accent">With Vestibule</p>
              <ul className="mt-4 space-y-3">
                {WITH.map((t) => (
                  <li key={t} className="flex gap-3 text-sm">
                    <Mark kind="yes" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Bento grid: one real UI fragment per tile, biggest tile for the main selling point. */}
        <section className="mx-auto w-full max-w-6xl px-6 pt-24">
          <SectionHeading
            eyebrow="Safe by default"
            title="Everything a security review asks for, already on"
            body="Each piece below is what your customers and your team actually see."
          />
          <div className="mt-10 grid gap-4 md:grid-cols-6">
            <Tile
              className="md:col-span-3 md:row-span-2"
              title="Your customers decide"
              body="They pick which tools an agent may use and for how long, and can turn it off from one page."
            >
              <ConsentFragment />
            </Tile>
            <Tile className="md:col-span-3" title="Personal information masked" body="Masked before the response leaves. If masking can't finish, nothing is sent.">
              <MaskFragment />
            </Tile>
            <Tile className="md:col-span-3" title="Changes need approval" body="Writes run only after the customer approves that exact action, once.">
              <ApprovalFragment />
            </Tile>
            <Tile className="md:col-span-4" title="Every call on the record" body="Append-only. Masking counts, never response bodies.">
              <AuditFragment />
            </Tile>
            <Tile className="md:col-span-2" title="Your API knows who's asking" body="A short-lived signed assertion on every call.">
              <AssertionFragment />
            </Tile>
          </div>
        </section>

        <section id="how-it-works" className="mx-auto w-full max-w-6xl scroll-mt-16 px-6 pt-24">
          <SectionHeading eyebrow="How it works" title="Live in an afternoon" />
          <ol className="mt-10 grid gap-4 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-xl border border-line bg-surface p-6">
                <span className="flex size-7 items-center justify-center rounded-full border border-line-strong font-mono text-xs text-accent">
                  {i + 1}
                </span>
                <h3 className="mt-4 font-medium">{s.title}</h3>
                <p className="mt-2 text-sm text-muted">{s.body}</p>
              </li>
            ))}
          </ol>
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-5 py-4 font-mono text-sm">
            <span className="text-subtle">Your MCP URL</span>
            <span className="rounded-md bg-surface-2 px-2 py-1 text-fg">
              https://mcp-ca.<span className="text-subtle">your-host</span>/mcp/<span className="text-accent">maple-tea</span>
            </span>
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 pt-24">
          <div className="grid gap-10 lg:grid-cols-[320px_minmax(0,1fr)]">
            <SectionHeading eyebrow="FAQ" title="Questions" />
            <div className="divide-y divide-line border-y border-line">
              {FAQ.map((f) => (
                <details key={f.q} className="group py-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium [&::-webkit-details-marker]:hidden">
                    {f.q}
                    <span className="text-subtle transition-transform group-open:rotate-45" aria-hidden="true">
                      +
                    </span>
                  </summary>
                  <p className="mt-3 text-sm text-muted">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 py-24">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface px-8 py-16 text-center">
            <div className="hero-glow pointer-events-none absolute inset-0" aria-hidden="true" />
            <div className="relative">
              <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
                Open your API to agents without opening it to everyone.
              </h2>
              <p className="mt-4 text-muted">Free during the beta. We&apos;re onboarding Canadian teams first.</p>
              <Link
                href="/signup"
                className="mt-8 inline-block rounded-md bg-accent px-5 py-3 text-sm font-semibold text-bg hover:bg-accent/90"
              >
                Connect your API
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

function SectionHeading({ eyebrow, title, body }: { eyebrow: string; title: string; body?: string }) {
  return (
    <div className="max-w-2xl">
      <p className="font-mono text-xs uppercase tracking-widest text-accent">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{title}</h2>
      {body && <p className="mt-3 text-muted">{body}</p>}
    </div>
  );
}

function Mark({ kind }: { kind: "yes" | "no" }) {
  return (
    <span
      className={`mt-0.5 flex size-4 flex-none items-center justify-center rounded-full ${kind === "yes" ? "bg-accent text-bg" : "border border-line-strong text-subtle"}`}
      aria-hidden="true"
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
        {kind === "yes" ? <path d="M5 12l5 5L20 7" /> : <path d="M6 6l12 12M18 6L6 18" />}
      </svg>
    </span>
  );
}

function Tile({ className = "", title, body, children }: { className?: string; title: string; body: string; children: React.ReactNode }) {
  return (
    <div className={`flex flex-col overflow-hidden rounded-xl border border-line bg-surface ${className}`}>
      <div className="flex flex-1 items-center justify-center border-b border-line bg-bg/40 p-5">{children}</div>
      <div className="p-5">
        <h3 className="font-medium">{title}</h3>
        <p className="mt-1 text-sm text-muted">{body}</p>
      </div>
    </div>
  );
}

/** Agent → Vestibule → your API, with what happens in the middle. */
function FlowVisual() {
  const checks = ["Consent checked", "Personal info masked", "Logged"];
  return (
    <div className="mt-16 w-full max-w-4xl" role="img" aria-label="An AI assistant calls your API through Vestibule, which checks consent, masks personal information and logs the call">
      <div className="grid items-center gap-3 rounded-2xl border border-line bg-surface/80 p-4 text-left shadow-2xl shadow-black/40 backdrop-blur sm:grid-cols-[1fr_auto_1.3fr_auto_1fr] sm:p-6">
        <FlowNode label="AI assistant" value="Claude" sub="list_orders()" />
        <FlowArrow />
        <div className="rounded-xl border border-accent/50 bg-accent-soft p-4">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <span className="size-2 rounded-full bg-accent" aria-hidden="true" />
            Vestibule
          </p>
          <ul className="mt-3 space-y-1.5">
            {checks.map((c) => (
              <li key={c} className="flex items-center gap-2 text-xs text-muted">
                <Mark kind="yes" />
                {c}
              </li>
            ))}
          </ul>
        </div>
        <FlowArrow />
        <FlowNode label="Your API" value="GET /orders" sub="as customer c_8f21" />
      </div>
    </div>
  );
}

function FlowNode({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg/60 p-4">
      <p className="text-xs text-subtle">{label}</p>
      <p className="mt-1 text-sm font-semibold">{value}</p>
      <p className="mt-1 font-mono text-xs text-muted">{sub}</p>
    </div>
  );
}

function FlowArrow() {
  return (
    <span className="hidden justify-center text-subtle sm:flex" aria-hidden="true">
      <svg width="28" height="12" viewBox="0 0 28 12" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M0 6h26M21 1l5 5-5 5" />
      </svg>
    </span>
  );
}

function ConsentFragment() {
  const tools = [
    { name: "See your orders", on: true },
    { name: "Track deliveries", on: true },
    { name: "Cancel an order", on: false },
  ];
  return (
    <div className="w-full max-w-sm rounded-xl border border-line bg-surface p-4">
      <p className="text-sm font-medium">Claude wants to use your Maple Tea Co. account</p>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {tools.map((t) => (
          <li key={t.name} className="flex items-center gap-3 py-2.5 text-sm">
            <span
              className={`flex size-4 items-center justify-center rounded ${t.on ? "bg-accent text-bg" : "border border-line-strong"}`}
              aria-hidden="true"
            >
              {t.on && (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4">
                  <path d="M5 12l5 5L20 7" />
                </svg>
              )}
            </span>
            {t.name}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
        <span className="rounded-full border border-line px-2.5 py-1 text-muted">1 day</span>
        <span className="rounded-full bg-fg px-2.5 py-1 font-medium text-bg">30 days</span>
        <span className="rounded-full border border-line px-2.5 py-1 text-muted">Until I turn it off</span>
      </div>
      <div className="mt-4 flex justify-end gap-2 text-xs">
        <span className="rounded-md border border-line-strong px-3 py-1.5">Deny</span>
        <span className="rounded-md bg-accent px-3 py-1.5 font-semibold text-bg">Allow</span>
      </div>
    </div>
  );
}

function MaskFragment() {
  return (
    <pre className="w-full overflow-x-auto rounded-lg border border-line bg-bg p-4 font-mono text-xs leading-relaxed">
      <span className="text-subtle">{"{"}</span>
      {"\n  "}
      <span className="text-muted">&quot;order&quot;</span>: <span className="text-fg">&quot;#1042&quot;</span>,
      {"\n  "}
      <span className="text-muted">&quot;email&quot;</span>: <span className="rounded bg-accent-soft px-1 text-accent">&quot;j•••@•••.com&quot;</span>,
      {"\n  "}
      <span className="text-muted">&quot;card&quot;</span>: <span className="rounded bg-accent-soft px-1 text-accent">&quot;•••• 4242&quot;</span>
      {"\n"}
      <span className="text-subtle">{"}"}</span>
    </pre>
  );
}

function ApprovalFragment() {
  return (
    <div className="w-full rounded-lg border border-line bg-bg p-4">
      <p className="text-xs text-subtle">Approval needed</p>
      <p className="mt-1 text-sm">
        Claude wants to <span className="font-mono text-accent">cancel_order</span> #1042
      </p>
      <div className="mt-3 flex gap-2 text-xs">
        <span className="rounded-md bg-fg px-3 py-1.5 font-medium text-bg">Approve</span>
        <span className="rounded-md border border-line-strong px-3 py-1.5">Deny</span>
        <span className="ml-auto self-center text-subtle">expires in 10 min</span>
      </div>
    </div>
  );
}

function AuditFragment() {
  const rows = [
    { time: "12:04:11", agent: "Claude", tool: "list_orders", status: "ok", masked: 3 },
    { time: "12:04:19", agent: "Claude", tool: "track_delivery", status: "ok", masked: 1 },
    { time: "12:05:02", agent: "Cursor", tool: "cancel_order", status: "denied", masked: 0 },
  ];
  return (
    <div className="w-full overflow-x-auto rounded-lg border border-line bg-bg">
      <table className="w-full min-w-[420px] text-left font-mono text-xs">
        <thead className="text-subtle">
          <tr className="border-b border-line">
            <th className="px-3 py-2 font-normal">Time</th>
            <th className="px-3 py-2 font-normal">Agent</th>
            <th className="px-3 py-2 font-normal">Tool</th>
            <th className="px-3 py-2 font-normal">Status</th>
            <th className="px-3 py-2 font-normal">Masked</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.time} className="border-b border-line last:border-0">
              <td className="px-3 py-2 text-muted">{r.time}</td>
              <td className="px-3 py-2">{r.agent}</td>
              <td className="px-3 py-2">{r.tool}</td>
              <td className="px-3 py-2">
                <span className={`rounded px-1.5 py-0.5 ${r.status === "ok" ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger"}`}>
                  {r.status}
                </span>
              </td>
              <td className="px-3 py-2 text-muted">{r.masked}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AssertionFragment() {
  return (
    <pre className="w-full overflow-x-auto rounded-lg border border-line bg-bg p-4 font-mono text-xs leading-relaxed text-muted">
      <span className="text-accent">const</span> {"{ payload }"} ={"\n  "}
      <span className="text-accent">await</span> jwtVerify(token, jwks);{"\n"}
      payload.sub <span className="text-subtle">{"// \"c_8f21\""}</span>
    </pre>
  );
}
