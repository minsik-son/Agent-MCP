"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { AuthState } from "./actions";
import { Logo } from "../logo";

type Props = {
  mode: "login" | "signup";
  action: (prev: AuthState, formData: FormData) => Promise<AuthState>;
  next?: string;
};

export function AuthForm({ mode, action, next }: Props) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const isLogin = mode === "login";

  return (
    <div className="mx-auto w-full max-w-sm rounded-2xl border border-line bg-surface p-8">
      <Link href="/" aria-label="Back to Vestibule home">
        <Logo />
      </Link>
      <h1 className="mt-6 text-2xl font-semibold">{isLogin ? "Sign in" : "Create your account"}</h1>

      <form action={formAction} className="mt-8 space-y-4">
        {next && <input type="hidden" name="next" value={next} />}
        <label className="block text-sm">
          <span className="font-medium">Work email</span>
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            className="mt-1 w-full rounded-md border border-line-strong bg-bg px-3 py-2"
          />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Password</span>
          <input
            name="password"
            type="password"
            autoComplete={isLogin ? "current-password" : "new-password"}
            minLength={8}
            required
            className="mt-1 w-full rounded-md border border-line-strong bg-bg px-3 py-2"
          />
        </label>

        {state?.error && <p className="text-sm text-danger">{state.error}</p>}
        {state?.message && <p className="text-sm text-ok">{state.message}</p>}

        <button
          type="submit"
          disabled={pending}
          className="w-full rounded-md bg-fg px-3 py-2 text-sm font-medium text-bg hover:bg-fg/85 disabled:opacity-60"
        >
          {pending ? "Please wait…" : isLogin ? "Sign in" : "Create account"}
        </button>
      </form>

      <p className="mt-6 text-sm text-muted">
        {isLogin ? "New to Vestibule? " : "Already have an account? "}
        <Link href={isLogin ? "/signup" : "/login"} className="font-medium text-fg underline">
          {isLogin ? "Create an account" : "Sign in"}
        </Link>
      </p>
    </div>
  );
}
