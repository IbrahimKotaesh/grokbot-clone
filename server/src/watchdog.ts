// The watcher: notices when something in Badr breaks, groups repeats into one incident, rates how bad it is, fixes
// the problems that have a known safe fix, and tells the owner on their phone when it matters. It reads what the
// server already records (chat rows, token counts, computer state) and spends no AI tokens at all.
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { db, now } from './db.js';
import { env } from './env.js';
import { newId } from './lib/ids.js';
import { usesServerResources } from './lib/owner.js';
import { ownerArabic, publishBotNotification } from './notifications.js';
import type { AuthVars } from './lib/auth.js';

db.exec(`CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, area TEXT NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL, detail TEXT,
  user_id TEXT, bot_ids TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 1, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', fix TEXT, release TEXT, alerted_at INTEGER, alerted_severity TEXT)`);
db.exec('CREATE INDEX IF NOT EXISTS incidents_fp ON incidents(fingerprint, last_at)');
db.exec('CREATE TABLE IF NOT EXISTS incident_events (incident_id TEXT NOT NULL, at INTEGER NOT NULL, bot_id TEXT)');
db.exec('CREATE INDEX IF NOT EXISTS incident_events_at ON incident_events(incident_id, at)');

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type Area = 'turn' | 'tool' | 'tokens' | 'computer' | 'orgo' | 'server' | 'quota' | 'limits';
const RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };
const max = (a: Severity, b: Severity): Severity => (RANK[a] >= RANK[b] ? a : b);

/** A Claude or Codex session whose every model call sends more than this many tokens is restarted fresh. */
export const CONTEXT_CAP = 150_000;
const STARTED = now();
/** The code release this process runs (its folder name on the server), for "it started right after an update". */
export const RELEASE = (() => {
  try { const base = path.basename(fs.realpathSync(process.cwd())); return /^[0-9a-f]{40}$/.test(base) ? base.slice(0, 7) : 'local'; } catch { return 'local'; }
})();

/** The same failure always lands in the same incident: numbers, ids and quoted names don't make it new. */
export function fingerprint(area: string, text: string) {
  return area + ':' + text.toLowerCase()
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
    .replace(/\b(bot|usr|ntf|turn|call)_[\w-]+/g, '<id>')
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')
    .replace(/\d+(\.\d+)?/g, 'N')
    .replace(/["'«“][^"'»”]{0,80}["'»”]/g, '"…"')
    .replace(/\s+/g, ' ').trim().slice(0, 140);
}

const owners = () => (db.prepare('SELECT id FROM users').all() as { id: string }[]).map((u) => u.id).filter((id) => usesServerResources(id));
const botName = (id: string) => (db.prepare('SELECT name FROM bots WHERE id=?').get(id) as { name: string } | undefined)?.name?.trim() ?? 'A Bot';

export interface Report {
  area: Area;
  title: string;
  detail?: string;
  userId?: string | null;
  botId?: string | null;
  severity?: Severity;
  /** What the watcher already did about it. An incident with a fix is closed as "fixed". */
  fix?: string;
  /** Groups by this instead of the title. */
  key?: string;
  /** Use the key as is (it names one Bot or thing on purpose), without making ids and numbers alike. */
  exact?: boolean;
  times?: number;
  /** For conditions checked on every sweep: count it at most once per this many ms. */
  every?: number;
}

/** Record that something went wrong. Repeats join the open incident; how often and how widely it happens raises its severity. */
export function report(r: Report): { id: string; severity: Severity } | null {
  try {
    const fp = r.exact && r.key ? `${r.area}:${r.key}` : fingerprint(r.area, r.key ?? r.title), t = now(), times = Math.max(1, r.times ?? 1);
    let inc = db.prepare("SELECT * FROM incidents WHERE fingerprint=? AND last_at>? ORDER BY last_at DESC LIMIT 1").get(fp, t - 24 * 3600_000) as any;
    if (inc?.status === 'resolved') inc = null; // the owner closed it: a new occurrence is a new incident
    if (inc && r.every && t - inc.last_at < r.every) return { id: inc.id, severity: inc.severity };
    const bots = new Set<string>(inc ? JSON.parse(inc.bot_ids) : []);
    if (r.botId) bots.add(r.botId);
    if (!inc) {
      inc = { id: newId('inc'), severity: r.severity ?? 'low', count: 0, alerted_at: null, alerted_severity: null };
      db.prepare('INSERT INTO incidents(id,fingerprint,area,severity,title,detail,user_id,bot_ids,count,first_at,last_at,status,fix,release) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(inc.id, fp, r.area, inc.severity, r.title.slice(0, 300), r.detail?.slice(0, 2000) ?? null, r.userId ?? null, JSON.stringify([...bots]), times, t, t, r.fix ? 'fixed' : 'open', r.fix ?? null, RELEASE);
    } else {
      db.prepare("UPDATE incidents SET count=count+?, last_at=?, bot_ids=?, detail=COALESCE(?,detail), status=?, fix=COALESCE(?,fix) WHERE id=?")
        .run(times, t, JSON.stringify([...bots]), r.detail?.slice(0, 2000) ?? null, r.fix ? 'fixed' : 'open', r.fix ?? null, inc.id);
    }
    for (let i = 0; i < Math.min(times, 50); i++) db.prepare('INSERT INTO incident_events(incident_id,at,bot_id) VALUES (?,?,?)').run(inc.id, t, r.botId ?? null);
    // How bad: the reporter's own rating, raised when it keeps happening (3 in half an hour) or hits many Bots at once.
    const recent = (db.prepare('SELECT COUNT(*) n, COUNT(DISTINCT bot_id) b FROM incident_events WHERE incident_id=? AND at>?').get(inc.id, t - 30 * 60_000) as { n: number; b: number });
    let severity = max(inc.severity, r.severity ?? 'low');
    if (!r.fix && recent.n >= 3) severity = max(severity, 'high');
    if (!r.fix && recent.n >= 6 && recent.b >= 3) severity = max(severity, 'critical');
    if (severity !== inc.severity) db.prepare('UPDATE incidents SET severity=? WHERE id=?').run(severity, inc.id);
    if (!r.fix) maybeAlert(inc.id, severity, recent.n, r);
    return { id: inc.id, severity };
  } catch (e) {
    console.warn('[watch] could not record', (e as Error).message);
    return null;
  }
}

/** High and critical problems reach the owner's phone: once per incident, again if it gets worse or after 6 quiet hours. */
function maybeAlert(id: string, severity: Severity, recentCount: number, r: Report) {
  if (RANK[severity] < RANK.high) return;
  const inc = db.prepare('SELECT alerted_at, alerted_severity FROM incidents WHERE id=?').get(id) as { alerted_at: number | null; alerted_severity: Severity | null };
  const worse = inc.alerted_severity && RANK[severity] > RANK[inc.alerted_severity];
  if (inc.alerted_at && !worse && now() - inc.alerted_at < 6 * 3600_000) return;
  db.prepare('UPDATE incidents SET alerted_at=?, alerted_severity=? WHERE id=?').run(now(), severity, id);
  const afterUpdate = now() - STARTED < 20 * 60_000 && RELEASE !== 'local';
  for (const owner of owners()) {
    const ar = ownerArabic(owner);
    const who = r.botId ? botName(r.botId) + ': ' : '';
    const lead = severity === 'critical' ? (ar ? '🔴 عطل خطير' : '🔴 Critical') : (ar ? '🟠 مشكلة' : '🟠 Problem');
    const times = recentCount > 1 ? (ar ? ` (${recentCount} مرات بآخر نص ساعة)` : ` (${recentCount}× in the last 30 min)`) : '';
    const update = afterUpdate ? (ar ? ` · بلّشت بعد تحديث ${RELEASE}` : ` · started right after update ${RELEASE}`) : '';
    const more = ar ? '\nالتفاصيل بالإعدادات ← المراقبة.' : '\nDetails in Settings → Health.';
    publishBotNotification(owner, null, `${lead}: ${who}${r.title}${times}${update}${more}`, `watch:${id}:${now()}`, 'important');
  }
}

// ---------- automatic fixes ----------

/** Forget a Bot's Claude/Codex session so its next message starts a fresh one (recent chat and memories carry over). */
export function freshSession(botId: string) {
  for (const table of ['claude_sessions', 'codex_threads'])
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) db.prepare(`DELETE FROM ${table} WHERE bot_id=?`).run(botId);
}

/** After a Claude turn: when every call carried too much history, start the next turn fresh instead of re-sending it all. */
export function checkContext(userId: string, botId: string, provider: string, contextTokens: number) {
  if (contextTokens <= CONTEXT_CAP) return false;
  freshSession(botId);
  report({
    area: 'tokens', userId, botId, severity: 'medium', key: `context:${botId}`, exact: true,
    title: `${botName(botId)} was sending ${Math.round(contextTokens / 1000)}k tokens with every message`,
    detail: `${provider} session history kept growing. Limit: ${CONTEXT_CAP / 1000}k per call.`,
    fix: 'Started a fresh session for the next message. The recent chat and memories carry over, so nothing is lost.',
  });
  return true;
}

/** Failures with a known safe fix. Returns what was done, or null. */
function autoFix(botId: string | null | undefined, message: string): string | null {
  if (!botId) return null;
  if (/no conversation found|session.*(not found|expired|invalid)|could not resume|prompt is too long|context (window|length)|too many tokens|ended without a completed response/i.test(message)) {
    freshSession(botId);
    return 'Started a fresh session for this Bot (the old one could not continue). The recent chat carries over.';
  }
  return null;
}

/** A Bot's turn failed (called from the agent loop). */
export function turnFailed(userId: string, botId: string, provider: string, message: string) {
  const fix = autoFix(botId, message);
  report({ area: 'turn', userId, botId, severity: 'medium', title: message.replace(/^Something went wrong: /, '').slice(0, 240), detail: `Provider: ${provider}`, ...(fix ? { fix } : {}) });
}

// ---------- the sweep ----------

// The first sweep looks back a day, so Bots that already grew too big get a fresh session before their next message.
let lastSweep = now() - 24 * 3600_000;
const seenTools = new Set<string>();
let orgoCheckedAt = 0;
export const status: { orgo?: { balanceCents: number; tier: string; at: number } } = {};

export async function sweep() {
  const t = now(), since = lastSweep;
  lastSweep = t;
  // Tools that keep failing: three failures of the same tool by the same Bot within the window.
  const fails = db.prepare(`SELECT bot_id, generation, seq, json_extract(body,'$.name') name, json_extract(body,'$.summary') summary FROM rows
    WHERE kind='tool-call' AND created_at>? AND json_extract(body,'$.status')='error' AND coalesce(json_extract(body,'$.summary'),'') NOT IN ('Stopped','Failed')`).all(t - 60 * 60_000) as any[];
  const byTool = new Map<string, any[]>();
  for (const f of fails) {
    const k = `${f.bot_id}:${f.generation}:${f.seq}`;
    if (seenTools.has(k)) continue;
    seenTools.add(k);
    const g = `${f.bot_id}|${f.name}`;
    byTool.set(g, [...(byTool.get(g) ?? []), f]);
  }
  if (seenTools.size > 5000) seenTools.clear();
  for (const [g, list] of byTool) {
    const [botId, name] = g.split('|');
    const userId = (db.prepare('SELECT user_id FROM bots WHERE id=?').get(botId) as any)?.user_id ?? null;
    report({ area: 'tool', userId, botId, severity: 'low', key: `${name}:${String(list.at(-1).summary ?? '').slice(0, 60)}`, times: list.length,
      title: `The ${name} tool failed: ${String(list.at(-1).summary ?? 'no details').slice(0, 160)}` });
  }

  // Sessions that grew too big (Codex, or Claude turns the inline check missed).
  for (const u of db.prepare("SELECT user_id, bot_id, provider, MAX(input_tokens*1.0/MAX(model_calls,1)) per_call FROM model_usage WHERE ended_at>? AND provider IN ('claude','codex') GROUP BY bot_id").all(since) as any[])
    if (u.per_call > CONTEXT_CAP) checkContext(u.user_id, u.bot_id, u.provider, u.per_call);

  // Computer hours counted while the computer is actually off (a missed status change): close them.
  for (const r of db.prepare("SELECT u.id, u.user_id, c.updated_at FROM computer_usage u JOIN computers c ON c.user_id=u.user_id WHERE u.ended_at IS NULL AND c.status NOT IN ('running','resuming','starting','creating') AND c.updated_at<?").all(t - 5 * 60_000) as any[]) {
    db.prepare('UPDATE computer_usage SET ended_at=? WHERE id=?').run(r.updated_at, r.id);
    report({ area: 'computer', userId: r.user_id, severity: 'low', key: 'phantom-hours', title: 'Computer time kept counting after the computer stopped',
      fix: 'Stopped counting from the moment the computer went off, so those minutes do not use up the plan.' });
  }
  // A computer stuck in an error.
  for (const c of db.prepare("SELECT user_id, error FROM computers WHERE status='error' AND updated_at<?").all(t - 10 * 60_000) as any[])
    report({ area: 'computer', userId: c.user_id, severity: 'high', key: 'computer-error', every: 3600_000, title: `A cloud computer is stuck in an error: ${String(c.error ?? 'no details').slice(0, 160)}` });

  // Computer hours nearly used up (the owner's own account too: every Bot stops when they run out).
  const { planOf, computerMinutesThisMonth } = await import('./plans.js');
  for (const owner of owners()) {
    const plan = planOf(owner);
    if (!plan.computerHours) continue;
    const used = computerMinutesThisMonth(owner) / 60;
    if (used >= plan.computerHours * 0.8)
      report({ area: 'limits', userId: owner, severity: used >= plan.computerHours ? 'critical' : 'high', key: `hours:${new Date().getMonth()}:${used >= plan.computerHours}`, every: 3 * 3600_000,
        title: used >= plan.computerHours ? `Computer hours used up: ${plan.computerHours} of ${plan.computerHours} this month. Bots can't use their computer until the 1st.` : `Computer hours almost used up: ${used.toFixed(1)} of ${plan.computerHours} this month.` });
  }

  // Orgo credit, once an hour.
  if (env.computerProvider === 'orgo' && t - orgoCheckedAt > 3600_000) {
    orgoCheckedAt = t;
    try {
      const { orgoCredits } = await import('./orgo.js');
      const c = await orgoCredits();
      status.orgo = { balanceCents: c.balanceCents, tier: c.tier, at: t };
      if (c.balanceCents < 300)
        report({ area: 'orgo', severity: c.balanceCents < 100 ? 'critical' : 'high', key: `orgo-low:${c.balanceCents < 100}`, every: 3 * 3600_000,
          title: `Orgo credit is low: $${(c.balanceCents / 100).toFixed(2)} left. Bots' computers stop when it runs out.` });
    } catch (e) {
      report({ area: 'orgo', severity: 'medium', key: 'orgo-unreachable', title: `Could not reach Orgo: ${(e as Error).message.slice(0, 160)}` });
    }
  }

  // Quiet for a day: closed on its own. Old history goes after 30 days.
  db.prepare("UPDATE incidents SET status='resolved' WHERE status='open' AND last_at<?").run(t - 24 * 3600_000);
  db.prepare('DELETE FROM incident_events WHERE at<?').run(t - 7 * 86400_000);
  db.prepare('DELETE FROM incidents WHERE last_at<?').run(t - 30 * 86400_000);
}

export function startWatchdog() {
  process.on('unhandledRejection', (e: any) => {
    console.error('[watch] unhandled rejection', e);
    report({ area: 'server', severity: 'high', title: `Unhandled error: ${String(e?.message ?? e).slice(0, 200)}`, detail: String(e?.stack ?? '').slice(0, 1500) });
  });
  process.on('uncaughtException', (e: any) => {
    console.error('[watch] crash', e);
    report({ area: 'server', severity: 'critical', title: `The server crashed: ${String(e?.message ?? e).slice(0, 200)}`, detail: String(e?.stack ?? '').slice(0, 1500) });
    process.exit(1); // systemd starts it again; the incident is already saved
  });
  const timer = setInterval(() => { void sweep().catch((e) => console.warn('[watch] sweep failed', (e as Error).message)); }, 5 * 60_000);
  timer.unref();
  setTimeout(() => void sweep().catch(() => {}), 60_000).unref();
}

// ---------- Settings → Health (the server's owner only) ----------

export const watchApi = new Hono<AuthVars>();
watchApi.use('*', async (c, next) => (usesServerResources(c.get('user').id) ? next() : c.json({ error: 'Not available' }, 403)));
watchApi.get('/', async (c) => {
  const userId = c.get('user').id;
  const incidents = (db.prepare("SELECT * FROM incidents WHERE last_at>? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_at DESC LIMIT 100").all(now() - 7 * 86400_000) as any[])
    .map((i) => ({ id: i.id, area: i.area, severity: i.severity, title: i.title, detail: i.detail, status: i.status, fix: i.fix, count: i.count, firstAt: i.first_at, lastAt: i.last_at, release: i.release, bots: (JSON.parse(i.bot_ids) as string[]).map((id) => ({ id, name: botName(id) })) }));
  const { planOf, computerMinutesThisMonth } = await import('./plans.js');
  const plan = planOf(userId);
  const tokens = (db.prepare("SELECT bot_id, MAX(input_tokens*1.0/MAX(model_calls,1)) per_call FROM model_usage WHERE user_id=? AND ended_at>? AND provider IN ('claude','codex') GROUP BY bot_id ORDER BY per_call DESC LIMIT 5").all(userId, now() - 86400_000) as any[])
    .map((r) => ({ bot: botName(r.bot_id), perCall: Math.round(r.per_call) }));
  return c.json({
    incidents,
    status: {
      release: RELEASE, startedAt: STARTED, orgo: status.orgo ?? null,
      computer: { usedMinutes: computerMinutesThisMonth(userId), limitHours: plan.computerHours },
      tokens, contextCap: CONTEXT_CAP,
    },
  });
});
watchApi.post('/:id/resolve', (c) => {
  db.prepare("UPDATE incidents SET status='resolved' WHERE id=?").run(c.req.param('id'));
  return c.json({ ok: true });
});
watchApi.post('/check', async (c) => {
  orgoCheckedAt = 0;
  await sweep();
  return c.json({ ok: true });
});
