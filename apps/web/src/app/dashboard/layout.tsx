import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { Logo } from "../logo";

export default async function DashboardLayout({ children }: LayoutProps<"/dashboard">) {
  const { user } = await requireUser();

  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-3">
          <Link href="/dashboard" aria-label="Vestibule dashboard">
            <Logo size={22} />
          </Link>
          <div className="flex items-center gap-4 text-sm text-muted">
            <span>{user.email}</span>
            <form action="/auth/signout" method="post">
              <button type="submit" className="rounded-md px-2 py-1 hover:bg-hover">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-6 py-10">{children}</main>
    </div>
  );
}
