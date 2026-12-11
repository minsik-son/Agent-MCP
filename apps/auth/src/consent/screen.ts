/**
 * The consent screen (ADR-4, D-2 step 8): who is asking, where the browser
 * returns to, which tools (read on, write off by default), for how long, and
 * that personal data is masked.
 */
import { escapeHtml, page } from "../provider.ts";
import type { ConsentTool } from "../store.ts";
import { MESSAGES, type Locale } from "./i18n.ts";

/** Version of the consent wording, stored on each consent as evidence. */
export const POLICY_VERSION = "2026-12-10";
export const DURATION_CHOICES = [1, 30, 90, 365] as const;

/** Durations the business allows (projects.max_consent_days). One day is always allowed. */
export function durationChoices(maxConsentDays: number): number[] {
  return DURATION_CHOICES.filter((d) => d <= maxConsentDays);
}

export function defaultDuration(choices: number[]): number {
  return choices.includes(90) ? 90 : choices[choices.length - 1]!;
}

/** Native apps on the user's own machine (RFC 8252 loopback redirects). */
export function isLoopbackRedirect(uri: string): boolean {
  try {
    const host = new URL(uri).hostname;
    return host === "127.0.0.1" || host === "[::1]" || host === "localhost";
  } catch {
    return false;
  }
}

export function redirectHost(uri: string): string {
  try {
    return new URL(uri).host;
  } catch {
    return uri;
  }
}

export interface ConsentScreen {
  locale: Locale;
  uid: string;
  clientName: string;
  projectName: string;
  redirectUri: string;
  tools: ConsentTool[];
  /** The client asked for tools.write, so write tools may be offered. */
  writeRequested: boolean;
  maxConsentDays: number;
  /** Where the user can revoke later (PR-15): /connections?project=<slug>. */
  connectionsUrl?: string;
}

function toolRow(t: ConsentTool, checked: boolean): string {
  const description = t.description ? `<small>${escapeHtml(t.description)}</small>` : "";
  return `<label class="tool"><input type="checkbox" name="tool" value="${escapeHtml(t.id)}"${checked ? " checked" : ""}><span>${escapeHtml(t.name)}${description}</span></label>`;
}

export function renderConsent(s: ConsentScreen): string {
  const m = MESSAGES[s.locale];
  const uid = escapeHtml(s.uid);
  const read = s.tools.filter((t) => t.access === "read");
  const write = s.writeRequested ? s.tools.filter((t) => t.access === "write") : [];
  const choices = durationChoices(s.maxConsentDays);
  const selected = defaultDuration(choices);
  const offered = read.length + write.length > 0;

  const groups = [
    read.length
      ? `<fieldset><legend>${escapeHtml(m.readGroup)}</legend><p class="muted">${escapeHtml(m.readHint)}</p>${read.map((t) => toolRow(t, true)).join("")}</fieldset>`
      : "",
    write.length
      ? `<fieldset><legend>${escapeHtml(m.writeGroup)}</legend><p class="muted">${escapeHtml(m.writeHint)}</p>${write.map((t) => toolRow(t, false)).join("")}</fieldset>`
      : "",
  ].join("");

  const duration = `<label>${escapeHtml(m.duration)} <select name="days">${choices
    .map((d) => `<option value="${d}"${d === selected ? " selected" : ""}>${escapeHtml(m.days(d))}</option>`)
    .join("")}</select></label>`;

  const body = `<h1>${escapeHtml(m.heading(s.clientName, s.projectName))}</h1>
<p class="muted">${escapeHtml(m.redirectsTo(redirectHost(s.redirectUri)))}</p>
${isLoopbackRedirect(s.redirectUri) ? `<p class="warn" role="alert">${escapeHtml(m.loopbackWarning)}</p>` : ""}
${
  offered
    ? `<form method="post" action="/interaction/${uid}/confirm">
<input type="hidden" name="locale" value="${s.locale}">
${groups}
<p>${duration}</p>
<p class="muted">${escapeHtml(m.masking)}</p>
<p class="muted">${escapeHtml(m.transfer(s.clientName))}</p>
<div class="actions"><button class="primary" type="submit">${escapeHtml(m.allow)}</button></div>
</form>`
    : `<p>${escapeHtml(m.noTools)}</p>`
}
<form method="post" action="/interaction/${uid}/abort"><div class="actions"><button type="submit">${escapeHtml(m.deny)}</button></div></form>
<p class="muted">${escapeHtml(m.revokeHint)}${s.connectionsUrl ? ` <a href="${escapeHtml(s.connectionsUrl)}" target="_blank" rel="noopener">${escapeHtml(m.manageLink)}</a>` : ""}</p>`;
  return page(m.title, body, s.locale);
}

export function renderConsentError(locale: Locale, message: string): string {
  const m = MESSAGES[locale];
  return page(m.errorTitle, `<h1>${escapeHtml(m.errorTitle)}</h1><p>${escapeHtml(message)}</p><p class="muted">${escapeHtml(m.errorRetry)}</p>`, locale);
}
