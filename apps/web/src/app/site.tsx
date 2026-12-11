import Link from "next/link";
import { Logo } from "./logo";

/** Header and footer shared by the public pages (landing, security). */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg/80 backdrop-blur">
      <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
        <Link href="/" aria-label="Vestibule home">
          <Logo />
        </Link>
        <nav className="flex items-center gap-1 whitespace-nowrap text-sm">
          <Link href="/#how-it-works" className="hidden rounded-md px-3 py-2 text-muted hover:text-fg sm:block">
            How it works
          </Link>
          <Link href="/security" className="hidden rounded-md px-3 py-2 text-muted hover:text-fg sm:block">
            Security
          </Link>
          <Link href="/login" className="rounded-md px-3 py-2 text-muted hover:text-fg">
            Sign in
          </Link>
          <Link href="/signup" className="ml-2 rounded-md bg-accent px-3 py-2 font-semibold text-bg hover:bg-accent/90">
            Start free
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-10 text-sm text-subtle sm:flex-row sm:items-center sm:justify-between">
        <span className="flex items-center gap-3">
          <Logo size={20} />
          <span>Hosted in Canada</span>
        </span>
        <span className="flex gap-6">
          <Link href="/security" className="hover:text-fg">
            Security &amp; privacy
          </Link>
          <a href="mailto:hello@vestibule.example" className="hover:text-fg">
            Contact
          </a>
        </span>
      </div>
    </footer>
  );
}
