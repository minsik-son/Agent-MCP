import Link from "next/link";

/** Header and footer shared by the public pages (landing, security). */
export function SiteHeader() {
  return (
    <header className="flex items-center justify-between">
      <Link href="/" className="text-lg font-semibold">
        Agent Gate
      </Link>
      <nav className="flex items-center gap-3 text-sm">
        <Link href="/security" className="rounded-md px-3 py-2 hover:bg-stone-200">
          Security
        </Link>
        <Link href="/login" className="rounded-md px-3 py-2 hover:bg-stone-200">
          Sign in
        </Link>
        <Link href="/signup" className="rounded-md bg-stone-900 px-3 py-2 text-white hover:bg-stone-700">
          Get started
        </Link>
      </nav>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-24 flex flex-col gap-2 border-t border-stone-200 pt-6 text-sm text-stone-500 sm:flex-row sm:justify-between">
      <span>Agent Gate · Hosted in Canada</span>
      <span className="flex gap-4">
        <Link href="/security" className="hover:text-stone-900">
          Security &amp; privacy
        </Link>
        <a href="mailto:hello@agentgate.example" className="hover:text-stone-900">
          Contact
        </a>
      </span>
    </footer>
  );
}
