// The Vault (2026-11-29): logins the owner keeps so their Bots can sign in to websites for them.
//
// A Bot never sees a password. It asks Badr to sign in ("sign_in" with a site), and Badr types the saved email and
// password straight into the page in the Bot's own Chrome, then presses Enter. The model only learns which fields
// were filled. Passwords are stored encrypted (AES-256-GCM, the same key as the owner's API keys), are write-only
// in Settings (you can replace one, never read it back), and each login is bound to its website: Badr only types it
// on that site or its subdomains, so a lookalike page can't trick a Bot into handing it over.
//
// Where logins come from: Settings → Vault (by hand, or a CSV export from 1Password, Chrome, Safari, Firefox,
// Bitwarden or LastPass), or a secure form a Bot puts in the chat when it needs one ("ask_for_login"); the owner
// chooses there whether to keep it in the Vault or only for that chat (24 hours). An authenticator key (TOTP) can be
// saved with a login, so two-step codes fill themselves too. Each login can be limited to some Bots.
import { Hono } from 'hono';
import { createHmac } from 'node:crypto';
import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { sealSecret, openSecret } from './credentials.js';
import type { AuthVars } from './lib/auth.js';
import { appendRow } from './store.js';
import { cdp, formatPage, glide, type Pointer } from './agent/browser-tools.js';

db.exec(`CREATE TABLE IF NOT EXISTS vault_items (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, site TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '', secret TEXT NOT NULL, totp TEXT, bot_ids TEXT, temp_bot TEXT, expires_at INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, used_at INTEGER)`);
db.exec('CREATE INDEX IF NOT EXISTS vault_items_user ON vault_items(user_id, site)');

type ItemRow = { id: string; user_id: string; site: string; url: string; label: string; username: string; secret: string; totp: string | null; bot_ids: string | null; temp_bot: string | null; expires_at: number | null; created_at: number; updated_at: number; used_at: number | null };

// ---------- sites ----------
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);
/** "https://www.facebook.com/login" → "facebook.com"; "accounts.google.co.uk" → "google.co.uk". null if it isn't a website. */
export function siteOf(input: string): string | null {
  let s = String(input ?? '').trim().toLowerCase();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = 'https://' + s;
  let host: string;
  try { const u = new URL(s); if (!/^https?:$/.test(u.protocol)) return null; host = u.hostname; } catch { return null; }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (/^\d+(\.\d+){3}$/.test(host)) return host;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z0-9-]{2,}$/.test(host)) return null;
  const parts = host.split('.');
  const n = parts.length >= 3 && parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-n).join('.');
}
/** Badr types a login only on its own site or a subdomain of it. */
export function hostMatches(pageHost: string, site: string): boolean {
  const h = String(pageHost).toLowerCase().replace(/\.$/, '');
  return h === site || h.endsWith('.' + site);
}

// ---------- two-step codes ----------
function base32(s: string): Buffer {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.toUpperCase().replace(/[\s=-]/g, '')) { const i = A.indexOf(c); if (i < 0) throw new Error('bad key'); bits += i.toString(2).padStart(5, '0'); }
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
/** The current code for an authenticator key (a base32 secret or an otpauth:// link). */
export function totpNow(spec: string, at = Date.now()): string {
  let secret = spec.trim(), digits = 6, period = 30, algo = 'sha1';
  if (/^otpauth:/i.test(secret)) {
    const u = new URL(secret);
    secret = u.searchParams.get('secret') ?? '';
    digits = Number(u.searchParams.get('digits')) || 6;
    period = Number(u.searchParams.get('period')) || 30;
    algo = (u.searchParams.get('algorithm') || 'SHA1').toLowerCase().replace('-', '');
  }
  if (![6, 7, 8].includes(digits) || !['sha1', 'sha256', 'sha512'].includes(algo)) throw new Error('bad key');
  const key = base32(secret);
  if (key.length < 10) throw new Error('bad key');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period)));
  const h = createHmac(algo, key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
const validTotp = (spec: string) => { try { totpNow(spec); return true; } catch { return false; } };

// ---------- store ----------
const ownBotIds = (userId: string) => new Set((db.prepare('SELECT id FROM bots WHERE user_id=?').all(userId) as { id: string }[]).map((b) => b.id));
function cleanBotIds(userId: string, ids: unknown): string | null {
  if (!Array.isArray(ids)) return null;
  const own = ownBotIds(userId);
  const list = [...new Set(ids.map(String).filter((id) => own.has(id)))];
  return list.length ? JSON.stringify(list) : null;
}
const publicItem = (r: ItemRow) => ({
  id: r.id, site: r.site, url: r.url, label: r.label || r.site, username: r.username, hasCode: !!r.totp,
  botIds: r.bot_ids ? JSON.parse(r.bot_ids) as string[] : null, createdAt: r.created_at, usedAt: r.used_at,
});
db.prepare('DELETE FROM vault_items WHERE expires_at IS NOT NULL AND expires_at<?').run(Date.now());

export interface NewLogin { url: string; username?: string; password: string; totp?: string; label?: string; botIds?: unknown }
/** Saves a login. Throws a plain-words error when something is missing. */
export function addLogin(userId: string, input: NewLogin, opts: { tempBot?: string } = {}) {
  const site = siteOf(input.url);
  if (!site) throw new Error('Enter the website, like facebook.com.');
  const password = String(input.password ?? '');
  if (!password) throw new Error('Enter the password.');
  if (password.length > 1000) throw new Error('That password is too long.');
  const totp = String(input.totp ?? '').trim();
  if (totp && !validTotp(totp)) throw new Error("That authenticator key isn't valid. Copy the setup key (letters and numbers) or the otpauth:// link.");
  const t = now(), id = newId('vlt');
  const url = /^https?:\/\//i.test(String(input.url).trim()) ? String(input.url).trim().slice(0, 300) : `https://${site}`;
  db.prepare('INSERT INTO vault_items(id,user_id,site,url,label,username,secret,totp,bot_ids,temp_bot,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    id, userId, site, url, String(input.label ?? '').trim().slice(0, 80), String(input.username ?? '').trim().slice(0, 200), sealSecret(password),
    totp ? sealSecret(totp) : null, opts.tempBot ? JSON.stringify([opts.tempBot]) : cleanBotIds(userId, input.botIds), opts.tempBot ?? null,
    opts.tempBot ? t + 24 * 3600_000 : null, t, t);
  return publicItem(db.prepare('SELECT * FROM vault_items WHERE id=?').get(id) as ItemRow);
}
/** Saved logins (not the ones kept only for one chat), newest first. */
export function listLogins(userId: string) {
  return (db.prepare('SELECT * FROM vault_items WHERE user_id=? AND temp_bot IS NULL ORDER BY site, created_at DESC').all(userId) as ItemRow[]).map(publicItem);
}
/** The logins one Bot may use right now: saved ones open to it, and ones the owner gave it for this chat. */
function loginsForBot(userId: string, botId: string): ItemRow[] {
  const rows = db.prepare('SELECT * FROM vault_items WHERE user_id=? AND (expires_at IS NULL OR expires_at>?) ORDER BY used_at DESC, created_at DESC').all(userId, Date.now()) as ItemRow[];
  return rows.filter((r) => !r.bot_ids || (JSON.parse(r.bot_ids) as string[]).includes(botId));
}

// ---------- CSV import (the file is read in the browser; only its rows come here) ----------
const COLS = {
  url: ['url', 'login_uri', 'website', 'web site', 'login url', 'uri', 'urls'],
  username: ['username', 'login_username', 'user name', 'login', 'email', 'user'],
  password: ['password', 'login_password'],
  totp: ['otpauth', 'totp', 'login_totp', 'otp', 'one-time password', 'authenticator key'],
  label: ['title', 'name'],
};
/** Rows from any password manager's CSV export: header names differ, so each column is found by its usual names. */
export function importLogins(userId: string, rows: Record<string, string>[]) {
  let added = 0, skipped = 0;
  const have = new Set((db.prepare('SELECT site, username FROM vault_items WHERE user_id=? AND temp_bot IS NULL').all(userId) as { site: string; username: string }[]).map((r) => `${r.site}\n${r.username.toLowerCase()}`));
  for (const raw of rows.slice(0, 3000)) {
    const row = Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [String(k).trim().toLowerCase(), String(v ?? '')]));
    const pick = (names: string[]) => names.map((n) => row[n]).find((v) => v && v.trim()) ?? '';
    const url = pick(COLS.url).split(/[\s,]+/)[0], password = pick(COLS.password), username = pick(COLS.username).trim();
    const site = siteOf(url);
    if (!site || !password || !/^https:\/\//i.test(url.trim()) || have.has(`${site}\n${username.toLowerCase()}`)) { skipped++; continue; }
    const totp = pick(COLS.totp).trim();
    try { addLogin(userId, { url, username, password, totp: totp && validTotp(totp) ? totp : '', label: pick(COLS.label) }); have.add(`${site}\n${username.toLowerCase()}`); added++; }
    catch { skipped++; }
  }
  return { added, skipped };
}

// ---------- API: Settings → Vault ----------
export const vaultApi = new Hono<AuthVars>();
vaultApi.get('/', (c) => c.json({ items: listLogins(c.get('user').id) }));
vaultApi.post('/', async (c) => {
  const input = await c.req.json().catch(() => ({}));
  try { return c.json({ item: addLogin(c.get('user').id, input) }); } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
vaultApi.post('/import', async (c) => {
  const input = await c.req.json().catch(() => ({}));
  if (!Array.isArray(input.rows)) return c.json({ error: 'No logins found in that file.' }, 400);
  return c.json(importLogins(c.get('user').id, input.rows));
});
vaultApi.put('/:id', async (c) => {
  const userId = c.get('user').id, input = await c.req.json().catch(() => ({}));
  const row = db.prepare('SELECT * FROM vault_items WHERE id=? AND user_id=? AND temp_bot IS NULL').get(c.req.param('id'), userId) as ItemRow | undefined;
  if (!row) return c.json({ error: 'not found' }, 404);
  const set: Record<string, unknown> = {};
  if (typeof input.password === 'string' && input.password) { if (input.password.length > 1000) return c.json({ error: 'That password is too long.' }, 400); set.secret = sealSecret(input.password); }
  if (typeof input.username === 'string') set.username = input.username.trim().slice(0, 200);
  if (typeof input.label === 'string') set.label = input.label.trim().slice(0, 80);
  if (typeof input.totp === 'string') {
    const totp = input.totp.trim();
    if (totp && !validTotp(totp)) return c.json({ error: "That authenticator key isn't valid." }, 400);
    set.totp = totp ? sealSecret(totp) : null;
  }
  if ('botIds' in input) set.bot_ids = cleanBotIds(userId, input.botIds);
  const keys = Object.keys(set);
  if (keys.length) db.prepare(`UPDATE vault_items SET ${keys.map((k) => `${k}=?`).join(',')},updated_at=? WHERE id=?`).run(...keys.map((k) => set[k] as any), now(), row.id);
  return c.json({ item: publicItem(db.prepare('SELECT * FROM vault_items WHERE id=?').get(row.id) as ItemRow) });
});
vaultApi.delete('/:id', (c) => {
  const r = db.prepare('DELETE FROM vault_items WHERE id=? AND user_id=?').run(c.req.param('id'), c.get('user').id);
  return r.changes ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
});

// ---------- tools ----------
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const ago = (ts: number | null) => { if (!ts) return 'never used'; const m = Math.round((Date.now() - ts) / 60000); return m < 60 ? `used ${m} min ago` : m < 2880 ? `used ${Math.round(m / 60)} h ago` : `used ${Math.round(m / 1440)} days ago`; };

function pickLogin(userId: string, botId: string, a: { login?: string; site?: string }): ItemRow | null {
  const mine = loginsForBot(userId, botId);
  if (a.login) return mine.find((r) => r.id === a.login) ?? null;
  const site = siteOf(String(a.site ?? ''));
  return site ? mine.find((r) => r.site === site) ?? null : null;
}

export const VAULT_SAFE = ['list_logins', 'ask_for_login'];

export function vaultTools(pointer: Pointer) {
  return [
    {
      name: 'list_logins',
      description: "List the logins in the owner's Vault that you may use: website, email or username, and whether two-step codes fill themselves. You never see passwords. Use sign_in to sign in with one.",
      parameters: obj({ site: { type: 'string', description: 'Only logins for this website.' } }),
      activity: 'working' as const,
      label: 'Checking the Vault',
      impl: async (a: any, ctx: any) => {
        const site = a.site ? siteOf(String(a.site)) : null;
        const rows = loginsForBot(ctx.userId, ctx.botId).filter((r) => !site || r.site === site);
        if (!rows.length) return { output: site ? `No login for ${site} in the Vault. Call ask_for_login so the owner can add it in a secure form.` : 'The Vault has no logins for you yet. When a site needs one, call ask_for_login.' };
        return { output: rows.map((r) => `• ${r.site}${r.username ? ` — ${r.username}` : ''}${r.totp ? ' · two-step codes fill themselves' : ''}${r.temp_bot ? ' · for this chat only' : ''} · ${ago(r.used_at)} (login ${r.id})`).join('\n') };
      },
    },
    {
      name: 'sign_in',
      description: "Sign in to a website with a login from the owner's Vault. First open the site's sign-in page with browser_navigate, then call sign_in with the site. Badr types the email and password (or the two-step code) into the page itself and presses Enter: you never see the password, so never ask for one. Sites that ask the email and the password on separate steps need sign_in once per step. Badr only types a login on its own website.",
      parameters: obj({ site: { type: 'string', description: 'The website, e.g. facebook.com.' }, login: { type: 'string', description: 'A login id from list_logins, when there are several for the site.' } }),
      activity: 'browsing_web' as const,
      label: 'Signing in',
      impl: async (a: any, ctx: any) => {
        if (ctx.desktopTarget) throw new Error("sign_in works in your own browser, not on the owner's device. Ask the owner to sign in there themselves.");
        const item = pickLogin(ctx.userId, ctx.botId, a);
        if (!item) {
          const site = siteOf(String(a.site ?? ''));
          throw new Error(`There's no login for ${site ?? 'that site'} in the Vault that you may use. Call ask_for_login so the owner can add it in a secure form; never ask for a password in the chat.`);
        }
        let r: any;
        try {
          r = await cdp(ctx, { op: 'vault_fill', site: item.site, username: item.username, password: openSecret(item.secret), code: item.totp ? totpNow(openSecret(item.totp)) : '' });
        } catch (e) {
          const m = /^WRONG_SITE:(.*)$/.exec((e as Error).message);
          if (m) throw new Error(`The page open in your browser is on ${m[1] || 'another site'}, but this login is for ${item.site}. Badr only types a password on its own website. Open the real ${item.site} sign-in page with browser_navigate, then call sign_in again.`);
          throw e;
        }
        if (r.need_code) return { output: `${item.site} asks for a two-step code and there's no authenticator key saved with this login. If the code was emailed or texted to an inbox you can read, read it and type it with browser_fill. Otherwise ask the owner to take over the screen for this one step.\n\n${formatPage(r.page)}`, summary: 'Needs a two-step code' };
        if (r.nothing) return { output: `There are no sign-in fields on this page. Open ${item.site}'s sign-in page (browser_navigate), then call sign_in again.\n\n${formatPage(r.page)}`, summary: 'No sign-in fields' };
        db.prepare('UPDATE vault_items SET used_at=? WHERE id=?').run(now(), item.id);
        await glide(ctx, r.points, pointer, false);
        const filled = (r.filled as string[]).map((f) => (f === 'code' ? 'the two-step code' : `the ${f}`)).join(' and ');
        return { output: `Typed ${filled} for ${item.site} and pressed Enter. If the next page asks for the password or a code on a new step, call sign_in again.\n\n${formatPage(r.page)}`, summary: `Signed in to ${item.site}` };
      },
    },
    {
      name: 'ask_for_login',
      description: "Ask the owner for a website login when the Vault has none for it: a secure form appears in the chat, they type it there (or let their password manager fill it), and Badr keeps it so you can sign_in. You never see it. Ends your turn; you're told when it's added. Never ask for a password in a normal message.",
      parameters: obj({ site: { type: 'string', description: 'The website, e.g. instagram.com.' }, reason: { type: 'string', description: "One short sentence in the owner's language: what you need the login for." } }, ['site', 'reason']),
      activity: 'waiting_for_you' as const,
      label: 'Waiting on you',
      impl: async (a: any, ctx: any) => {
        const site = siteOf(String(a.site ?? ''));
        if (!site) throw new Error('Give the website, like instagram.com.');
        appendRow(ctx.botId, 'card', { type: 'card', card: 'login', site, reason: String(a.reason ?? '').slice(0, 300), status: 'pending' });
        return { output: `A secure form for the ${site} login is in the chat. Stop here; you'll be told when the owner has added it.`, endTurn: true };
      },
    },
  ];
}

/** The owner filled a Bot's secure login form: keep it in the Vault, or for that Bot for 24 hours. */
export function addLoginFromForm(userId: string, botId: string, site: string, input: { username?: string; password?: string; totp?: string; save?: boolean }) {
  return addLogin(userId, { url: `https://${site}`, username: input.username, password: String(input.password ?? ''), totp: input.totp }, input.save ? {} : { tempBot: botId });
}
