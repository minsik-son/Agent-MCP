/**
 * Consent screen text in English and French (ADR-4: Canada first, Law 25).
 * Strings are plain text; the renderer escapes them.
 */
export type Locale = "en" | "fr";

/** Picks fr when French ranks above English in Accept-Language; en otherwise. */
export function pickLocale(acceptLanguage: string | undefined): Locale {
  if (!acceptLanguage) return "en";
  const ranked = acceptLanguage
    .split(",")
    .map((part, i) => {
      const [tag = "", ...params] = part.trim().toLowerCase().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { lang: tag.split("-")[0]!, q: q ? Number(q.slice(2)) || 0 : 1, i };
    })
    .filter((x) => x.q > 0 && (x.lang === "en" || x.lang === "fr"))
    .sort((a, b) => b.q - a.q || a.i - b.i);
  return ranked[0]?.lang === "fr" ? "fr" : "en";
}

export interface Messages {
  title: string;
  heading: (client: string, project: string) => string;
  redirectsTo: (host: string) => string;
  loopbackWarning: string;
  readGroup: string;
  readHint: string;
  writeGroup: string;
  writeHint: string;
  noTools: string;
  duration: string;
  days: (n: number) => string;
  masking: string;
  /** F: results leave Agent Gate for the assistant the user chose, wherever it runs. */
  transfer: (client: string) => string;
  allow: string;
  deny: string;
  revokeHint: string;
  manageLink: string;
  errorTitle: string;
  errorNoTools: string;
  errorDuration: string;
  errorRetry: string;
}

const en: Messages = {
  title: "Allow access",
  heading: (client, project) => `${client} wants to use ${project} on your behalf`,
  redirectsTo: (host) => `After you decide, you will go back to ${host}.`,
  loopbackWarning:
    "This app runs on your own computer. Only continue if you started this connection yourself just now.",
  readGroup: "Look up information",
  readHint: "Read-only. Nothing is changed in your account.",
  writeGroup: "Make changes",
  writeHint: "These can change your account. They are off unless you turn them on, and each change waits for your approval.",
  noTools: "This service has no tools available yet.",
  duration: "Allow for",
  days: (n) => (n === 1 ? "1 day" : n === 365 ? "1 year" : `${n} days`),
  masking: "Personal details such as email addresses and phone numbers are masked before the app sees them.",
  transfer: (client) => `Results are sent to ${client}, which may keep them outside Canada under its own terms.`,
  allow: "Allow",
  deny: "Deny",
  revokeHint: "You can turn off this access at any time.",
  manageLink: "Manage your connections",
  errorTitle: "Could not save your choice",
  errorNoTools: "Choose at least one tool.",
  errorDuration: "Choose one of the listed time periods.",
  errorRetry: "Go back to your AI assistant and try connecting again.",
};

const fr: Messages = {
  title: "Autoriser l’accès",
  heading: (client, project) => `${client} veut utiliser ${project} en votre nom`,
  redirectsTo: (host) => `Après votre choix, vous retournerez à ${host}.`,
  loopbackWarning:
    "Cette application s’exécute sur votre propre ordinateur. Ne continuez que si vous venez vous-même de lancer cette connexion.",
  readGroup: "Consulter des informations",
  readHint: "Lecture seule. Rien n’est modifié dans votre compte.",
  writeGroup: "Apporter des modifications",
  writeHint: "Ces outils peuvent modifier votre compte. Ils restent désactivés sauf si vous les activez, et chaque modification attend votre approbation.",
  noTools: "Ce service n’offre encore aucun outil.",
  duration: "Autoriser pendant",
  days: (n) => (n === 1 ? "1 jour" : n === 365 ? "1 an" : `${n} jours`),
  masking:
    "Les renseignements personnels comme les adresses courriel et les numéros de téléphone sont masqués avant que l’application les voie.",
  transfer: (client) => `Les résultats sont envoyés à ${client}, qui peut les conserver hors du Canada selon ses propres conditions.`,
  allow: "Autoriser",
  deny: "Refuser",
  revokeHint: "Vous pouvez retirer cet accès en tout temps.",
  manageLink: "Gérer vos connexions",
  errorTitle: "Impossible d’enregistrer votre choix",
  errorNoTools: "Choisissez au moins un outil.",
  errorDuration: "Choisissez l’une des durées proposées.",
  errorRetry: "Retournez à votre assistant IA et essayez de vous connecter de nouveau.",
};

export const MESSAGES: Record<Locale, Messages> = { en, fr };
