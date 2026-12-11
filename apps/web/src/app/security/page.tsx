import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "../site";

export const metadata: Metadata = {
  title: "Security & privacy",
  description: "What Agent Gate stores, where it is stored, and who processes it.",
};

const STORED = [
  "The opaque customer id your sign-in gives us (never an email, by design)",
  "Consent records: which agent, which tools, for how long, and when it was turned off",
  "Call metadata: time, tool, status, latency and how many fields were masked",
  "Your encrypted secrets (handoff secret, OIDC client secret, API key header)",
];

const NOT_STORED = [
  "Response bodies from your API, before or after masking",
  "The values of tool arguments",
  "Your customers' names, emails, phone numbers or IP addresses",
  "Access tokens, refresh tokens or signed assertions in readable form",
];

const SUBPROCESSORS = [
  { name: "Supabase", purpose: "Database and console sign-in", location: "Canada (Montreal, ca-central-1)" },
  { name: "Fly.io", purpose: "Gateway and authorization servers", location: "Canada (Toronto, yyz)" },
  { name: "Vercel", purpose: "Console and website", location: "Canada (Montreal, yul1)" },
];

export default function SecurityPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 py-16">
      <SiteHeader />
      <h1 className="mt-16 text-3xl font-semibold tracking-tight">Security &amp; privacy</h1>
      <p className="mt-4 text-stone-600">
        Agent Gate is a service provider: your business stays in charge of your customers&apos; personal information,
        and we process it only to run the connection you set up.
      </p>

      <section className="mt-12 grid gap-6 sm:grid-cols-2">
        <div className="rounded-xl border border-stone-200 bg-white p-6">
          <h2 className="font-medium">What we keep</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-stone-600">
            {STORED.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-6">
          <h2 className="font-medium">What we never keep</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-stone-600">
            {NOT_STORED.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </section>

      <section className="mt-12 space-y-4 text-sm text-stone-600">
        <h2 className="text-lg font-medium text-stone-900">How it&apos;s protected</h2>
        <p>Every call is checked against the customer&apos;s consent, limited to their own data with a signed assertion, and masked before it leaves the gateway.</p>
        <p>Secrets are encrypted with AES-256-GCM using keys kept outside the database. Signing keys never touch the database.</p>
        <p>Projects are isolated in the database with row-level security, and every token is bound to one project&apos;s MCP URL.</p>
        <p>Tools that change data run only after the customer approves that exact action, once, within 10 minutes.</p>
        <p>The audit log is append-only. Customers can turn a connection off at any time, and it stops working within a minute.</p>
      </section>

      <section className="mt-12">
        <h2 className="text-lg font-medium">Where your data lives</h2>
        <p className="mt-2 text-sm text-stone-600">
          Everything Agent Gate stores and processes stays in Canada. Results your customers ask for are sent to the AI
          assistant they chose, which may be outside Canada; that transfer is the customer&apos;s choice and is shown on the
          consent screen.
        </p>
        <table className="mt-6 w-full text-left text-sm">
          <thead className="border-b border-stone-200 text-stone-500">
            <tr>
              <th className="py-2 font-medium">Subprocessor</th>
              <th className="py-2 font-medium">Purpose</th>
              <th className="py-2 font-medium">Location</th>
            </tr>
          </thead>
          <tbody>
            {SUBPROCESSORS.map((s) => (
              <tr key={s.name} className="border-b border-stone-100">
                <td className="py-2">{s.name}</td>
                <td className="py-2 text-stone-600">{s.purpose}</td>
                <td className="py-2 text-stone-600">{s.location}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="mt-12 text-sm text-stone-600">
        <h2 className="text-lg font-medium text-stone-900">Agreements and incidents</h2>
        <p className="mt-2">
          A data processing agreement is available for every customer. We notify affected businesses of a security
          incident involving their data within 72 hours of confirming it. Questions:{" "}
          <a className="underline" href="mailto:security@agentgate.example">
            security@agentgate.example
          </a>
          .
        </p>
      </section>

      <SiteFooter />
    </main>
  );
}
