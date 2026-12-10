import Link from "next/link";

const FEATURES = [
  {
    title: "OpenAPI in, MCP out",
    body: "Upload your OpenAPI spec and get a remote MCP server that Claude, ChatGPT and Cursor can connect to with one URL.",
  },
  {
    title: "End users stay in control",
    body: "Each customer approves which tools an agent may use and for how long, and can revoke access at any time.",
  },
  {
    title: "PII masked by default",
    body: "Emails, phone numbers, SINs, SSNs and card numbers are masked before responses ever reach the agent.",
  },
  {
    title: "Every call audited",
    body: "See which agent called which tool for which user, with masking counts, ready for PIPEDA and CCPA reviews.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-16">
      <header className="flex items-center justify-between">
        <span className="text-lg font-semibold">Agent Gate</span>
        <nav className="flex gap-3 text-sm">
          <Link href="/login" className="rounded-md px-3 py-2 hover:bg-stone-200">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-md bg-stone-900 px-3 py-2 text-white hover:bg-stone-700">
            Get started
          </Link>
        </nav>
      </header>

      <section className="mt-24 max-w-3xl">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Let AI agents into your product, on your customers&apos; terms.
        </h1>
        <p className="mt-6 text-lg text-stone-600">
          Agent Gate turns your existing API into a secure MCP server with OAuth consent, PII masking and audit
          logs built in.
        </p>
      </section>

      <section className="mt-16 grid gap-6 sm:grid-cols-2">
        {FEATURES.map((f) => (
          <div key={f.title} className="rounded-xl border border-stone-200 bg-white p-6">
            <h2 className="font-medium">{f.title}</h2>
            <p className="mt-2 text-sm text-stone-600">{f.body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
