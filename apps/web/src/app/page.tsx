import Link from "next/link";
import { SiteFooter, SiteHeader } from "./site";

const STEPS = [
  {
    title: "Upload your OpenAPI spec",
    body: "Agent Gate turns each operation into an MCP tool. You choose which tools are on, and preview exactly what an agent will see.",
  },
  {
    title: "Connect your sign-in",
    body: "Point Agent Gate at your existing login with a 20-line handoff, or plug in Auth0, Clerk or any OpenID Connect provider. No new accounts for your customers.",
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
    a: "No response content and no argument values. Agent Gate keeps the opaque customer id you give it, consent records, and call metadata such as tool name, status and masking counts.",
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
    a: "Agent Gate is free during the beta. Paid plans will be priced by connected customers and calls.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-16">
      <SiteHeader />

      <section className="mt-24 max-w-3xl">
        <p className="text-sm font-medium text-stone-500">Free beta · Hosted in Canada</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
          Let AI agents into your product, on your customers&apos; terms.
        </h1>
        <p className="mt-6 text-lg text-stone-600">
          Agent Gate turns your existing API into a secure MCP server, with customer consent, personal information
          masking and audit logs built in. Your customers get to use your product from their AI assistant. You keep
          control of what it can see and do.
        </p>
        <div className="mt-8 flex gap-3">
          <Link href="/signup" className="rounded-md bg-stone-900 px-5 py-3 text-sm font-medium text-white hover:bg-stone-700">
            Start for free
          </Link>
          <Link href="/security" className="rounded-md border border-stone-300 px-5 py-3 text-sm font-medium hover:bg-stone-100">
            How we handle data
          </Link>
        </div>
      </section>

      <section className="mt-24">
        <h2 className="text-2xl font-semibold">Live in an afternoon</h2>
        <ol className="mt-8 grid gap-6 sm:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-xl border border-stone-200 bg-white p-6">
              <span className="text-sm font-medium text-stone-500">Step {i + 1}</span>
              <h3 className="mt-2 font-medium">{s.title}</h3>
              <p className="mt-2 text-sm text-stone-600">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-24">
        <h2 className="text-2xl font-semibold">Safe by default</h2>
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-xl border border-stone-200 bg-white p-6">
              <h3 className="font-medium">{f.title}</h3>
              <p className="mt-2 text-sm text-stone-600">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-24 max-w-3xl">
        <h2 className="text-2xl font-semibold">Questions</h2>
        <dl className="mt-8 space-y-6">
          {FAQ.map((f) => (
            <div key={f.q}>
              <dt className="font-medium">{f.q}</dt>
              <dd className="mt-2 text-sm text-stone-600">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-24 rounded-2xl bg-stone-900 px-8 py-12 text-white">
        <h2 className="text-2xl font-semibold">Open your API to agents without opening it to everyone.</h2>
        <p className="mt-3 text-stone-300">Join the free beta. We&apos;re onboarding Canadian SaaS and commerce teams first.</p>
        <Link href="/signup" className="mt-6 inline-block rounded-md bg-white px-5 py-3 text-sm font-medium text-stone-900 hover:bg-stone-200">
          Get started
        </Link>
      </section>

      <SiteFooter />
    </main>
  );
}
