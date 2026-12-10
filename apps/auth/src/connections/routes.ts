/**
 * "Your connections" for end users (D-4 entry point 1):
 *
 *   GET  /connections?project=<slug>   sign in with the business, then list
 *   POST /connections/revoke           turn one connection off
 *   GET  /connections/approve/:id      approve or deny one write call (PR-21)
 *   POST /connections/approve/:id
 *
 * Sign-in reuses the project's identity connector (signed handoff or OIDC)
 * outside an oidc-provider interaction: the login request id starts with
 * `conn_` so the shared callbacks send the browser back here. A cookie set
 * when the login starts proves that the same browser finishes it.
 *
 * After sign-in a 15-minute session (random id in a cookie, record server-side)
 * lets the user see and revoke only their own consents.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response, type Router } from "express";
import type { SafeFetcher } from "@agent-gate/core/net";
import type { PayloadStore } from "../adapter.ts";
import type { Envelope } from "../crypto/envelope.ts";
import { sha256 } from "../hash.ts";
import { IdentityError } from "../identity/connector.ts";
import { startHandoff, verifyHandoff } from "../identity/handoff.ts";
import type { OidcConnector, OidcSettings } from "../identity/oidc.ts";
import { pickLocale, type Locale } from "../consent/i18n.ts";
import { escapeHtml, page } from "../provider.ts";
import type { AuthProject, AuthStore, Connection, IdentityConnectorRow, PendingApproval } from "../store.ts";
import type { Revoker } from "./revoke.ts";

export const CONNECTIONS_PREFIX = "conn_";
const LOGIN_KIND = "ConnectionsLogin";
const SESSION_KIND = "ConnectionsSession";
const LOGIN_COOKIE = "ag_conn_req";
const SESSION_COOKIE = "ag_conn";
const LOGIN_TTL_S = 10 * 60;
export const SESSION_TTL_S = 15 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface LoginRecord {
  projectId: string;
  slug: string;
  /** Where to go after sign-in: an approval page (PR-21); the list when absent. */
  next?: string;
}
interface SessionRecord {
  projectId: string;
  endUserId: string;
  csrf: string;
}

export interface ConnectionsOptions {
  issuer: string;
  envelope: Envelope;
  fetcher: SafeFetcher;
  oidc: OidcConnector;
  devLoginStub: boolean;
  revoke: Revoker;
  /** Resolves a project's OIDC settings (with the decrypted client secret). */
  oidcSettings: (projectId: string, connector: IdentityConnectorRow) => Promise<OidcSettings>;
}

const T = {
  en: {
    title: "Your AI connections",
    intro: (p: string) => `AI assistants you allowed to use your ${p} account.`,
    none: "No AI assistant is connected to your account.",
    tools: "Can use",
    since: "Connected",
    until: "Until",
    revoke: "Turn off",
    revoked: "Done. That assistant can no longer use your account.",
    readOnly: "Read only",
    readWrite: "Read and make changes",
    signOut: "Sign out",
    failTitle: "Something went wrong",
    unknownProject: "This service is not available.",
    notSetUp: "This business has not connected its sign-in to Agent Gate yet.",
    expired: "This sign-in link is not valid or has expired. Start again from the business's website.",
    sameBrowser: "This sign-in must finish in the same browser where it started.",
    devTitle: "Sign in",
    devBody: "Development sign-in: no password is checked.",
    devButton: "Continue as test user",
    approveTitle: "Approve this action?",
    approveIntro: (client: string, p: string) => `${client} wants to do this with your ${p} account:`,
    approveDetails: "Details",
    approveNoDetails: "No details.",
    approveExpires: (time: string) => `This request expires at ${time}.`,
    approveButton: "Approve",
    denyButton: "Deny",
    approvedTitle: "Approved",
    approvedBody: "Go back to your AI assistant. It can now carry out this action once.",
    deniedTitle: "Denied",
    deniedBody: "Nothing was done. Your AI assistant has been told you said no.",
    goneTitle: "This request is no longer open",
    goneExpired: "This request expired. Ask your AI assistant to try again.",
    goneDecided: "You already answered this request.",
    goneInvalid: "This request can no longer be answered. The connection may have been turned off.",
    otherAccount: "This request belongs to a different account. Sign out and sign in with the account the AI assistant is connected to.",
    notFound: "This approval link is not valid.",
  },
  fr: {
    title: "Vos connexions IA",
    intro: (p: string) => `Assistants IA que vous avez autorisés à utiliser votre compte ${p}.`,
    none: "Aucun assistant IA n'est connecté à votre compte.",
    tools: "Peut utiliser",
    since: "Connecté le",
    until: "Jusqu'au",
    revoke: "Désactiver",
    revoked: "C'est fait. Cet assistant ne peut plus utiliser votre compte.",
    readOnly: "Lecture seule",
    readWrite: "Lecture et modifications",
    signOut: "Se déconnecter",
    failTitle: "Un problème est survenu",
    unknownProject: "Ce service n'est pas disponible.",
    notSetUp: "Cette entreprise n'a pas encore relié sa connexion à Agent Gate.",
    expired: "Ce lien de connexion n'est pas valide ou a expiré. Recommencez à partir du site de l'entreprise.",
    sameBrowser: "Cette connexion doit se terminer dans le navigateur où elle a commencé.",
    devTitle: "Connexion",
    devBody: "Connexion de développement : aucun mot de passe n'est vérifié.",
    devButton: "Continuer comme utilisateur de test",
    approveTitle: "Approuver cette action?",
    approveIntro: (client: string, p: string) => `${client} veut faire ceci avec votre compte ${p} :`,
    approveDetails: "Détails",
    approveNoDetails: "Aucun détail.",
    approveExpires: (time: string) => `Cette demande expire à ${time}.`,
    approveButton: "Approuver",
    denyButton: "Refuser",
    approvedTitle: "Approuvé",
    approvedBody: "Retournez à votre assistant IA. Il peut maintenant effectuer cette action une fois.",
    deniedTitle: "Refusé",
    deniedBody: "Rien n'a été fait. Votre assistant IA a été informé de votre refus.",
    goneTitle: "Cette demande n'est plus ouverte",
    goneExpired: "Cette demande a expiré. Demandez à votre assistant IA de réessayer.",
    goneDecided: "Vous avez déjà répondu à cette demande.",
    goneInvalid: "Il n'est plus possible de répondre à cette demande. La connexion a peut-être été désactivée.",
    otherAccount: "Cette demande appartient à un autre compte. Déconnectez-vous et connectez-vous avec le compte relié à l'assistant IA.",
    notFound: "Ce lien d'approbation n'est pas valide.",
  },
} satisfies Record<Locale, unknown>;

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const sameString = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const record = <T>(payload: T, ttlS: number) => ({
  payload: payload as never,
  grantId: null,
  userCode: null,
  uid: null,
  expiresAt: Date.now() + ttlS * 1000,
  consumedAt: null,
});

async function load<T>(payloads: PayloadStore, kind: string, key: string): Promise<T | null> {
  const row = await payloads.get(kind, key);
  if (!row || (row.expiresAt !== null && row.expiresAt <= Date.now())) return null;
  return row.payload as unknown as T;
}

export function connectionsRoutes(store: AuthStore, opts: ConnectionsOptions): Router {
  const router = express.Router();
  const form = express.urlencoded({ extended: false, limit: "4kb" });
  const secure = opts.issuer.startsWith("https://");
  const cookieOpts = (maxAgeS: number) => ({ httpOnly: true, secure, sameSite: "lax" as const, path: "/connections", maxAge: maxAgeS * 1000 });

  router.use("/connections", (_req, res, next) => {
    res.set("cache-control", "no-store");
    res.set("x-frame-options", "DENY");
    res.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    res.set("referrer-policy", "no-referrer");
    next();
  });

  const fail = (res: Response, locale: Locale, status: number, message: string) =>
    res.status(status).type("html").send(page(T[locale].failTitle, `<h1>${escapeHtml(T[locale].failTitle)}</h1><p>${escapeHtml(message)}</p>`, locale));

  const sessionFor = async (req: Request, project: AuthProject): Promise<SessionRecord | null> => {
    const id = cookies(req)[SESSION_COOKIE];
    if (!id || id.length > 100) return null;
    const s = await load<SessionRecord>(store.payloads, SESSION_KIND, sha256(id));
    return s && s.projectId === project.id ? s : null;
  };

  /** Ends the login: a session for this end user, then back to the list. */
  const signedIn = async (res: Response, login: LoginRecord, uid: string, externalSubject: string) => {
    await store.payloads.delete(LOGIN_KIND, sha256(uid));
    const endUserId = await store.upsertEndUser(login.projectId, externalSubject);
    const id = randomBytes(32).toString("base64url");
    const session: SessionRecord = { projectId: login.projectId, endUserId, csrf: randomBytes(24).toString("base64url") };
    await store.payloads.set(SESSION_KIND, sha256(id), record(session, SESSION_TTL_S));
    res.clearCookie(LOGIN_COOKIE, { path: "/connections" });
    res.cookie(SESSION_COOKIE, id, cookieOpts(SESSION_TTL_S));
    res.redirect(303, login.next ?? `/connections?project=${encodeURIComponent(login.slug)}`);
  };

  /** The login this browser started, checked against its cookie. */
  const loginFor = async (req: Request, uid: string): Promise<LoginRecord | null> => {
    const cookie = cookies(req)[LOGIN_COOKIE] ?? "";
    if (!uid.startsWith(CONNECTIONS_PREFIX) || !sameString(cookie, uid)) return null;
    return load<LoginRecord>(store.payloads, LOGIN_KIND, sha256(uid));
  };

  router.get("/connections", async (req: Request, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const t = T[locale];
    const slug = typeof req.query.project === "string" ? req.query.project : "";
    const project = /^[a-z0-9-]{1,63}$/.test(slug) ? await store.findProject(slug) : null;
    if (!project) {
      fail(res, locale, 404, t.unknownProject);
      return;
    }

    const session = await sessionFor(req, project);
    if (session) {
      const list = await store.listConnections(project.id, session.endUserId);
      res.type("html").send(renderList(locale, project, list, session.csrf, req.query.revoked === "1"));
      return;
    }

    await startLogin(res, locale, project);
  });

  /** Not signed in: start a login with the business, then come back to `next`. */
  const startLogin = async (res: Response, locale: Locale, project: AuthProject, next?: string) => {
    const t = T[locale];
    const uid = `${CONNECTIONS_PREFIX}${randomBytes(24).toString("base64url")}`;
    const login: LoginRecord = { projectId: project.id, slug: project.slug, ...(next ? { next } : {}) };
    const connector = await store.getConnector(project.id);
    if (!connector && !opts.devLoginStub) {
      fail(res, locale, 503, t.notSetUp);
      return;
    }
    await store.payloads.set(LOGIN_KIND, sha256(uid), record(login, LOGIN_TTL_S));
    res.cookie(LOGIN_COOKIE, uid, cookieOpts(LOGIN_TTL_S));
    try {
      if (connector?.kind === "signed_handoff") {
        res.redirect(303, await startHandoff(store.payloads, connector, { uid, projectId: project.id }));
      } else if (connector?.kind === "oidc") {
        res.redirect(303, await opts.oidc.start(store.payloads, await opts.oidcSettings(project.id, connector), { uid, projectId: project.id }));
      } else {
        res.type("html").send(
          page(
            t.devTitle,
            `<h1>${escapeHtml(t.devTitle)}</h1><p class="muted">${escapeHtml(t.devBody)}</p>
<form method="post" action="/connections/dev-login"><input type="hidden" name="uid" value="${escapeHtml(uid)}"><button class="primary" type="submit">${escapeHtml(t.devButton)}</button></form>`,
            locale,
          ),
        );
      }
    } catch (e) {
      if (!(e instanceof IdentityError)) throw e;
      console.warn("[auth] connections sign-in start failed", { project: project.slug, code: e.code });
      fail(res, locale, 503, t.notSetUp);
    }
  };

  router.post("/connections/dev-login", form, async (req: Request, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const uid = String(req.body?.uid ?? "");
    const login = opts.devLoginStub ? await loginFor(req, uid) : null;
    if (!login || (await store.getConnector(login.projectId))) {
      fail(res, locale, 400, T[locale].expired);
      return;
    }
    await signedIn(res, login, uid, "dev-user");
  });

  router.get("/connections/handoff/:uid", async (req: Request<{ uid: string }>, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const login = await loginFor(req, req.params.uid);
    if (!login) {
      fail(res, locale, 400, T[locale].sameBrowser);
      return;
    }
    const project = await store.findProject(login.slug);
    const connector = project ? await store.getConnector(project.id) : null;
    if (!project || project.id !== login.projectId || connector?.kind !== "signed_handoff") {
      fail(res, locale, 400, T[locale].notSetUp);
      return;
    }
    try {
      const sub = await verifyHandoff({
        token: typeof req.query.token === "string" ? req.query.token : "",
        issuer: opts.issuer,
        project,
        connector,
        interactionUid: req.params.uid,
        payloads: store.payloads,
        fetcher: opts.fetcher,
        loadSecret: async () => {
          const sealed = await store.getSecret(project.id, "handoff_hs256");
          return sealed ? opts.envelope.open(sealed, { projectId: project.id, kind: "handoff_hs256", name: "" }) : null;
        },
      });
      await signedIn(res, login, req.params.uid, sub);
    } catch (e) {
      if (!(e instanceof IdentityError)) throw e;
      console.warn("[auth] connections handoff rejected", { project: project.slug, code: e.code });
      fail(res, locale, 400, e.message);
    }
  });

  router.get("/connections/oidc/:uid", async (req: Request<{ uid: string }>, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const login = await loginFor(req, req.params.uid);
    if (!login) {
      fail(res, locale, 400, T[locale].sameBrowser);
      return;
    }
    const project = await store.findProject(login.slug);
    const connector = project ? await store.getConnector(project.id) : null;
    if (!project || project.id !== login.projectId || connector?.kind !== "oidc") {
      fail(res, locale, 400, T[locale].notSetUp);
      return;
    }
    try {
      const sub = await opts.oidc.finish({
        payloads: store.payloads,
        settings: await opts.oidcSettings(project.id, connector),
        projectId: project.id,
        interactionUid: req.params.uid,
        query: new URLSearchParams(req.url.split("?")[1] ?? ""),
      });
      await signedIn(res, login, req.params.uid, sub);
    } catch (e) {
      if (!(e instanceof IdentityError)) throw e;
      console.warn("[auth] connections oidc sign-in rejected", { project: project.slug, code: e.code });
      fail(res, locale, 400, e.message);
    }
  });

  router.post("/connections/revoke", form, async (req: Request, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const slug = String(req.body?.project ?? "");
    const project = /^[a-z0-9-]{1,63}$/.test(slug) ? await store.findProject(slug) : null;
    const session = project ? await sessionFor(req, project) : null;
    if (!project || !session || !sameString(String(req.body?.csrf ?? ""), session.csrf)) {
      fail(res, locale, 403, T[locale].expired);
      return;
    }
    const consentId = String(req.body?.consent_id ?? "");
    // The end user id from the session limits the revoke to their own consents.
    if (/^[0-9a-f-]{36}$/i.test(consentId)) await opts.revoke(project.id, consentId, "user", session.endUserId);
    res.redirect(303, `/connections?project=${encodeURIComponent(project.slug)}&revoked=1`);
  });

  /**
   * ADR-8: the end user approves one write call with these exact arguments.
   * Only the end user behind the consent may answer; the decision wipes the sealed arguments.
   */
  const approvalPath = (id: string) => `/connections/approve/${id}`;
  const loadApproval = async (req: Request<{ id: string }>, res: Response, locale: Locale) => {
    const id = req.params.id.toLowerCase();
    const approval = UUID.test(id) ? await store.loadApproval(id) : null;
    const project = approval ? await store.findProject(approval.projectSlug) : null;
    if (!approval || !project || project.id !== approval.projectId) {
      fail(res, locale, 404, T[locale].notFound);
      return null;
    }
    return { approval, project };
  };
  const gone = (res: Response, locale: Locale, approval: PendingApproval) => {
    const t = T[locale];
    const why = approval.status !== "pending" || approval.used ? t.goneDecided : approval.expiresAt <= Date.now() ? t.goneExpired : t.goneInvalid;
    res.status(410).type("html").send(page(t.goneTitle, `<h1>${escapeHtml(t.goneTitle)}</h1><p>${escapeHtml(why)}</p>`, locale));
  };

  router.get("/connections/approve/:id", async (req: Request<{ id: string }>, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const found = await loadApproval(req, res, locale);
    if (!found) return;
    const { approval, project } = found;
    const session = await sessionFor(req, project);
    if (!session) {
      await startLogin(res, locale, project, approvalPath(approval.id));
      return;
    }
    if (session.endUserId !== approval.endUserId) {
      fail(res, locale, 403, T[locale].otherAccount);
      return;
    }
    if (approval.status !== "pending" || approval.used || approval.expiresAt <= Date.now() || !approval.sealedArgs) {
      gone(res, locale, approval);
      return;
    }
    const args = JSON.parse(opts.envelope.open(approval.sealedArgs, { projectId: project.id, kind: "approval_args", name: approval.id })) as Record<string, unknown>;
    res.type("html").send(renderApproval(locale, project, approval, args, session.csrf));
  });

  router.post("/connections/approve/:id", form, async (req: Request<{ id: string }>, res: Response) => {
    const locale = pickLocale(req.get("accept-language"));
    const t = T[locale];
    const found = await loadApproval(req, res, locale);
    if (!found) return;
    const { approval, project } = found;
    const session = await sessionFor(req, project);
    if (!session || !sameString(String(req.body?.csrf ?? ""), session.csrf)) {
      fail(res, locale, 403, t.expired);
      return;
    }
    const decision = String(req.body?.decision ?? "");
    if (decision !== "approve" && decision !== "deny") {
      fail(res, locale, 400, t.expired);
      return;
    }
    // The end user id from the session limits the decision to their own approvals.
    const approve = decision === "approve";
    if (!(await store.decideApproval(approval.id, session.endUserId, approve))) {
      if (session.endUserId !== approval.endUserId) fail(res, locale, 403, t.otherAccount);
      else gone(res, locale, approval);
      return;
    }
    const [title, body] = approve ? [t.approvedTitle, t.approvedBody] : [t.deniedTitle, t.deniedBody];
    res.type("html").send(page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>`, locale));
  });

  router.post("/connections/sign-out", form, async (req: Request, res: Response) => {
    const id = cookies(req)[SESSION_COOKIE];
    if (id && id.length <= 100) await store.payloads.delete(SESSION_KIND, sha256(id));
    res.clearCookie(SESSION_COOKIE, { path: "/connections" });
    const slug = String(req.body?.project ?? "");
    res.redirect(303, /^[a-z0-9-]{1,63}$/.test(slug) ? `/connections?project=${slug}` : "/healthz");
  });

  return router;
}

function renderList(locale: Locale, project: AuthProject, list: Connection[], csrf: string, revoked: boolean): string {
  const t = T[locale];
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale === "fr" ? "fr-CA" : "en-CA");
  const items = list
    .map(
      (c) => `<fieldset><legend>${escapeHtml(c.clientName ?? hostOf(c.clientId))}</legend>
<p class="muted">${escapeHtml(c.scopes.includes("tools.write") ? t.readWrite : t.readOnly)} · ${escapeHtml(t.since)} ${date(c.createdAt)} · ${escapeHtml(t.until)} ${date(c.expiresAt)}</p>
<p class="muted">${escapeHtml(t.tools)}: ${c.tools.map(escapeHtml).join(", ")}</p>
<form method="post" action="/connections/revoke"><input type="hidden" name="project" value="${escapeHtml(project.slug)}"><input type="hidden" name="consent_id" value="${escapeHtml(c.consentId)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button type="submit">${escapeHtml(t.revoke)}</button></form>
</fieldset>`,
    )
    .join("\n");
  return page(
    t.title,
    `<h1>${escapeHtml(t.title)}</h1><p>${escapeHtml(t.intro(project.name))}</p>
${revoked ? `<p class="warn">${escapeHtml(t.revoked)}</p>` : ""}
${items || `<p class="muted">${escapeHtml(t.none)}</p>`}
<form method="post" action="/connections/sign-out"><input type="hidden" name="project" value="${escapeHtml(project.slug)}"><button type="submit">${escapeHtml(t.signOut)}</button></form>`,
    locale,
  );
}

function renderApproval(locale: Locale, project: AuthProject, a: PendingApproval, args: Record<string, unknown>, csrf: string): string {
  const t = T[locale];
  const time = new Date(a.expiresAt).toLocaleTimeString(locale === "fr" ? "fr-CA" : "en-CA", { hour: "numeric", minute: "2-digit" });
  const value = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  const rows = Object.entries(args)
    .map(([k, v]) => `<tr><th scope="row">${escapeHtml(k)}</th><td>${escapeHtml(value(v))}</td></tr>`)
    .join("");
  const button = (decision: string, label: string, primary: boolean) =>
    `<form method="post" action="/connections/approve/${escapeHtml(a.id)}"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="decision" value="${decision}"><button${primary ? ' class="primary"' : ""} type="submit">${escapeHtml(label)}</button></form>`;
  return page(
    t.approveTitle,
    `<h1>${escapeHtml(t.approveTitle)}</h1>
<p>${escapeHtml(t.approveIntro(hostOf(a.clientName), project.name))}</p>
<fieldset><legend>${escapeHtml(a.toolName)}</legend>
${a.toolDescription ? `<p class="muted">${escapeHtml(a.toolDescription)}</p>` : ""}
<p><strong>${escapeHtml(t.approveDetails)}</strong></p>
${rows ? `<table>${rows}</table>` : `<p class="muted">${escapeHtml(t.approveNoDetails)}</p>`}
</fieldset>
<p class="muted">${escapeHtml(t.approveExpires(time))}</p>
${button("approve", t.approveButton, true)}
${button("deny", t.denyButton, false)}`,
    locale,
  );
}

/** A client without a name is shown by its host (CIMD ids are URLs). */
function hostOf(clientId: string): string {
  try {
    return new URL(clientId).host;
  } catch {
    return clientId.slice(0, 40);
  }
}
