/** Vestibule mark: an open doorway with someone (the agent) waiting inside. */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" className="fill-fg" />
      <path d="M10 25V14a6 6 0 0 1 12 0v11" fill="none" strokeWidth="2.6" strokeLinecap="round" className="stroke-bg" />
      <circle cx="16" cy="19.5" r="2.6" className="fill-accent" />
    </svg>
  );
}

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <LogoMark size={size} />
      <span>Vestibule</span>
    </span>
  );
}
