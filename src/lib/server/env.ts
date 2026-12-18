/** Reads process.env lazily so the same code serves the SvelteKit server, the worker and tests. */
export function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing environment variable ${name}`);
  }
  return v;
}
export function envOpt(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}
/** This instance's own address, without a trailing slash. */
export const siteOrigin = (fallback = '') => (envOpt('ORIGIN') ?? fallback).replace(/\/$/, '');
export const isProd = () => process.env.NODE_ENV === 'production';
/** Cookies are marked Secure exactly when the site is served over https; a plain-http origin would otherwise never get them back. */
export const secureCookies = () => env('ORIGIN', '').startsWith('https://');
/** The key that seals mailbox passwords and refresh tokens: 32 bytes, base64. Read lazily, so the app boots without it and only mailbox work fails. */
export const masterKeyProblem = (): string | null => {
  const raw = envOpt('HEDWIG_MASTER_KEY');
  if (!raw) return 'HEDWIG_MASTER_KEY is not set. Mailboxes cannot be connected until it is.';
  if (Buffer.from(raw, 'base64').length !== 32) return 'HEDWIG_MASTER_KEY is not 32 bytes in base64. Generate a new one and restart.';
  return null;
};
/** The public home page at / for signed-out visitors (off: / goes to the login). Meant for a hosted instance, not a private one. */
export const landingPage = () => /^(1|true|on|yes)$/i.test(envOpt('HEDWIG_LANDING') ?? '');
/** Umami website id for visit counts on the public home page; only this instance's own setting, never in the code. */
export const umamiWebsiteId = () => { const v = envOpt('UMAMI_WEBSITE_ID'); return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null; };
/** Where Umami's script comes from: UMAMI_SCRIPT_URL for a self-hosted Umami, else Umami's cloud. Only https (or http on localhost). */
export const umamiScriptUrl = () => {
  const v = envOpt('UMAMI_SCRIPT_URL');
  if (!v) return 'https://cloud.umami.is/script.js';
  try { const u = new URL(v); return u.protocol === 'https:' || u.hostname === 'localhost' ? u.toString() : 'https://cloud.umami.is/script.js'; } catch { return 'https://cloud.umami.is/script.js'; }
};
/**
 * Umami's session recorder (recorder.js, next to script.js) when UMAMI_RECORDER is on. Only ever loaded on signed-out
 * pages (home, guides, sign-up, log-in): inside the app a recording would capture people's leads, replies and mailboxes.
 */
export const umamiRecorderUrl = () =>
  umamiWebsiteId() && /^(1|true|on|yes)$/i.test(envOpt('UMAMI_RECORDER') ?? '') ? new URL('recorder.js', umamiScriptUrl()).toString() : null;
/** The Umami script tags for a signed-out page, or '' when UMAMI_WEBSITE_ID is not set. */
export const umamiTag = () => {
  const id = umamiWebsiteId();
  if (!id) return '';
  const rec = umamiRecorderUrl();
  return `<script defer src="${umamiScriptUrl().replace(/"/g, '')}" data-website-id="${id}"></script>` +
    (rec ? `<script defer src="${rec.replace(/"/g, '')}" data-website-id="${id}"></script>` : '');
};
/** The Umami dashboard (the script's own site), for a link on /admin. */
export const umamiDashboard = () => (umamiWebsiteId() ? new URL(umamiScriptUrl()).origin : null);
/** Addresses that may open /admin (every account on the server). Sign-up refuses them, so the account must already exist. */
export const adminEmails = () => (envOpt('ADMIN_EMAILS') ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export const isAdminEmail = (email: string | null | undefined) => !!email && adminEmails().includes(email.trim().toLowerCase());
export const microsoftConfigured = () => !!(envOpt('MS_CLIENT_ID') && envOpt('MS_CLIENT_SECRET'));
export const resendConfigured = () => !!envOpt('RESEND_API_KEY');
export const trackingBase = () => (envOpt('TRACKING_BASE_URL') ?? env('ORIGIN')).replace(/\/$/, '');
/** Jev (TypeSafe) is the only reply classifier: without its key replies are matched and stopped, never labelled. */
export const jevConfigured = () => !!envOpt('TYPESAFE_API_KEY');
/** Hard ceiling on Jev calls per UTC day for the whole instance; the agent stops asking above it. GEMINI_DAILY_CAP is its old name. */
export const classifierDailyCap = () => Math.max(1, Number(envOpt('JEV_DAILY_CAP') ?? envOpt('GEMINI_DAILY_CAP') ?? 300) || 300);
/** Hostname of ORIGIN (no port), or null when ORIGIN is unset or not a URL. */
export const originHost = (): string | null => { try { return new URL(env('ORIGIN')).hostname.toLowerCase(); } catch { return null; } };
