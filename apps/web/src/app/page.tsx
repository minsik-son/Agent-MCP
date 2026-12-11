import Link from "next/link";
import { SiteFooter, SiteHeader } from "./site";

const CLIENTS = ["Claude", "ChatGPT", "Cursor", "VS Code", "Any remote MCP client"];

const STEPS = [
  {
    title: "Upload your OpenAPI spec",
    body: "Vestibule turns each operation into an MCP tool. You choose which tools are on, and preview exactly what an agent will see.",
  },
  {
    title: "Connect your sign-in",
    body: "Point Vestibule at your existing login with a 20-line handoff, or plug in Auth0, Clerk or any OpenID Connect provider. No new accounts for your customers.",
  },
  {
    title: "Share one URL",
    body: "Your customers add your MCP URL to Claude, ChatGPT or Cursor. They sign in with you, pick what the agent may do, and they're connected.",
  },
];

const FEATURES = [
  {
    title: "Your customers decide",
    body: "Each customer picks which tools an agent may use and for how long, and can turn a connection off from one page at any time.",
  },
  {
    title: "Personal information masked",
    body: "Emails, phone numbers, addresses, SINs, SSNs and card numbers are masked before a response reaches the agent. If masking can't finish, nothing is sent.",
  },
  {
    title: "Changes need approval",
    body: "Tools that change data, like cancelling an order, only run after the customer approves that exact action on a page the agent can't click for them.",
  },
  {
    title: "Every call on the record",
    body: "An append-only audit log shows which agent called which tool for which customer, and how many fields were masked. No response bodies are stored.",
  },
  {
    title: "Your API knows who's asking",
    body: "Every call carries a short-lived signed assertion naming the customer, so your API can check it with a standard JWT library.",
  },
  {
    title: "Built for Canadian privacy law",
    body: "Data stays in Canada. Consent screens in English and French, and records that support PIPEDA, Quebec's Law 25 and CCPA requests.",
  },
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
        <section className="relative overflow-hidden border-b border-line">
          <div className="bg-grid pointer-events-none absolute inset-0" aria-hidden="true" />
          <div className="relative mx-auto grid w-full max-w-6xl gap-16 px-6 pt-24 pb-20 lg:grid-cols-[minmax(0,1fr)_420px] lg:items-center">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-xs text-muted">
                <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                Free beta · Hosted in Canada
              </p>
              <h1 className="mt-6 text-4xl font-semibold tracking-tighter sm:text-6xl">
                Let AI agents into your product, on your customers&apos; terms.
              </h1>
              <p className="mt-6 max-w-xl text-lg text-muted">
                Vestibule turns your existing API into a secure MCP server, with customer consent, personal information
                masking and audit logs built in. Your customers use your product from their AI assistant. You keep control
                of what it can see and do.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/signup" className="rounded-md bg-fg px-5 py-3 text-sm font-medium text-bg hover:bg-fg/85">
                  Start for free
                </Link>
                <Link
                  href="/security"
                  className="rounded-md border border-line-strong px-5 py-3 text-sm font-medium hover:bg-hover"
                >
                  How we handle data
                </Link>
              </div>
            </div>

            <ConsentPreview />
          </div>
        </section>

        <section className="border-b border-line">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-8 gap-y-2 px-6 py-6 text-sm text-subtle">
            <span>Works with</span>
            {CLIENTS.map((c) => (
              <span key={c} className="font-medium text-muted">
                {c}
              </span>
            ))}
          </div>
        </section>

        <section id="how-it-works" className="mx-auto w-full max-w-6xl scroll-mt-16 px-6 pt-24">
          <SectionHeading eyebrow="How it works" title="Live in an afternoon" />
          <ol className="mt-10 grid overflow-hidden rounded-xl border border-line sm:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="border-line bg-surface p-6 not-last:border-b sm:not-last:border-r sm:not-last:border-b-0">
                <span className="font-mono text-xs text-accent">0{i + 1}</span>
                <h3 className="mt-3 font-medium">{s.title}</h3>
                <p className="mt-2 text-sm text-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 pt-24">
          <SectionHeading eyebrow="Safe by default" title="Everything a security review asks for, already on" />
          <div className="mt-10 grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title} className="bg-surface p-6">
                <h3 className="font-medium">{f.title}</h3>
                <p className="mt-2 text-sm text-muted">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 pt-24">
          <div className="grid gap-10 lg:grid-cols-[280px_minmax(0,1fr)]">
            <SectionHeading eyebrow="FAQ" title="Questions" />
            <dl className="divide-y divide-line border-y border-line">
              {FAQ.map((f) => (
                <div key={f.q} className="py-5">
                  <dt className="font-medium">{f.q}</dt>
                  <dd className="mt-2 text-sm text-muted">{f.a}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-6 py-24">
          <div className="relative overflow-hidden rounded-2xl border border-line bg-surface px-8 py-14 text-center">
            <div className="bg-grid pointer-events-none absolute inset-0 opacity-60" aria-hidden="true" />
            <div className="relative">
              <h2 className="text-3xl font-semibold tracking-tight">
                Open your API to agents without opening it to everyone.
              </h2>
              <p className="mt-3 text-muted">Join the free beta. We&apos;re onboarding Canadian SaaS and commerce teams first.</p>
              <Link
                href="/signup"
                className="mt-8 inline-block rounded-md bg-fg px-5 py-3 text-sm font-medium text-bg hover:bg-fg/85"
              >
                Get started
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

function SectionHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div>
      <p className="font-mono text-xs uppercase tracking-widest text-accent">{eyebrow}</p>
      <h2 className="mt-3 text-3xl font-semibold tracking-tight">{title}</h2>
    </div>
  );
}

/** A static picture of the consent screen a business's customer sees. */
function ConsentPreview() {
  const tools = [
    { name: "See your orders", note: "Order history and status", on: true },
    { name: "Track deliveries", note: "Shipping updates", on: true },
    { name: "Cancel an order", note: "Asks you to approve each one", on: false },
  ];
  return (
    <figure className="rounded-2xl border border-line bg-surface p-6 shadow-2xl shadow-black/50">
      <figcaption className="sr-only">Example of the consent screen your customers see</figcaption>
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-lg bg-surface-2 text-sm font-semibold">MT</span>
        <div>
          <p className="text-sm font-medium">Claude wants to use your Maple Tea Co. account</p>
          <p className="text-xs text-subtle">Connecting from claude.ai</p>
        </div>
      </div>
      <ul className="mt-5 divide-y divide-line border-y border-line">
        {tools.map((t) => (
          <li key={t.name} className="flex items-center gap-3 py-3">
            <span
              className={`flex size-5 items-center justify-center rounded ${t.on ? "bg-accent text-bg" : "border border-line-strong"}`}
              aria-hidden="true"
            >
              {t.on && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5">
                  <path d="M5 12l5 5L20 7" />
                </svg>
              )}
            </span>
            <span>
              <span className="block text-sm font-medium">{t.name}</span>
              <span className="block text-xs text-subtle">{t.note}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs font-medium">For how long</p>
      <div className="mt-2 flex flex-wrap gap-2 text-xs">
        <span className="rounded-full border border-line px-3 py-1.5 text-muted">1 day</span>
        <span className="rounded-full bg-fg px-3 py-1.5 font-medium text-bg">30 days</span>
        <span className="rounded-full border border-line px-3 py-1.5 text-muted">Until I turn it off</span>
      </div>
      <p className="mt-4 rounded-lg bg-ok-soft px-3 py-2 text-xs text-fg">
        Your email, phone number and card numbers stay hidden from Claude.
      </p>
      <div className="mt-5 flex justify-end gap-2 text-sm">
        <span className="rounded-md border border-line-strong px-4 py-2">Deny</span>
        <span className="rounded-md bg-fg px-4 py-2 font-medium text-bg">Allow</span>
      </div>
    </figure>
  );
}
