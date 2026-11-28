import {scopedGeneration} from './lib/chat-scope.js';
import {ensureChats,createChat} from './chats.js';
import {isSilentPlaceholder} from './lib/message-text.js';
import { env } from './env.js';
import { db, now } from './db.js';
import { hub } from './lib/hub.js';
import type { Bot, LiveState, Row, RowBody, RowKind, Routine, Task } from './types.js';
import { Cron } from 'croner';

// ---------- bots ----------

export function toBot(r: any): Bot {
  const last = db
    // The latest thing worth showing in the list: not the automatic final-screenshot caption or a reply set aside by "Try again".
    .prepare("SELECT body, created_at FROM rows WHERE bot_id=? AND generation=? AND kind IN ('message','card','event') AND coalesce(json_extract(body,'$.text'),'')<>'Computer · final screenshot' AND coalesce(json_extract(body,'$.replaced'),0)=0 ORDER BY created_at DESC,updated_seq DESC LIMIT 1")
    .get(r.id, r.generation) as any;
  let lastPreview: string | null = null;
  if (last) {
    const b = JSON.parse(last.body) as RowBody;
    lastPreview =
      b.type === 'message' ? (b.role==='assistant'&&isSilentPlaceholder(b.text)?null:b.text) : b.type === 'card' ? (b.card === 'approval' ? `Waiting for you: ${b.title}` : b.card === 'question' ? b.question : b.card === 'connect' ? `Connect ${b.toolkitName}` : 'Draft') : b.type === 'event' ? b.text : null;
  }
  return {
    id: r.id,
    name: r.name,
    label: r.label,
    description: r.description,
    instructions: r.instructions,
    sortOrder: r.sort_order??null,
    avatarShape: r.avatar_shape,
    avatarColor: r.avatar_color,
    mode: r.mode,
    isPrimary: !!r.is_primary,
    kind: r.kind === 'room' ? 'room' : 'agent',
    pinned: !!r.pinned,
    folderId: r.folder_id ?? null,
    permissionMode: r.permission_mode ?? 'balanced',
    agentProvider: r.agent_provider ?? (env.agentProvider === 'claude' ? 'claude' : 'codex'),
    model: r.model ?? '',
    effort: r.effort,
    voice: r.voice ?? 'luna',
    voiceSpeed: r.voice_speed ?? 1,
    humor: r.humor === 'low' || r.humor === 'high' ? r.humor : 'normal',
    voiceLanguage: r.voice_language ?? 'auto',
    paused: !!r.paused,
    generation: r.generation,
    unread: r.unread,
    lastPreview: lastPreview ? lastPreview.slice(0, 140) : null,
    lastActivityAt: last?.created_at ?? r.updated_at,
    createdAt: r.created_at,
  };
}

const rawBotRow=(id:string)=>db.prepare('SELECT * FROM bots WHERE id=?').get(id) as any;
export const getBotRow=(id:string)=>{const r=rawBotRow(id);return r?{...r,generation:scopedGeneration(id,r.generation)}:r;};
export const getBot = (id: string) => {
  const r = rawBotRow(id);
  return r ? toBot(r) : null;
};
export const listBots = (userId: string) =>
  (db.prepare('SELECT * FROM bots WHERE user_id=? AND COALESCE(hidden,0)=0 ORDER BY is_primary DESC, created_at ASC').all(userId) as any[]).map(toBot);

export function emitBot(botId: string) {
  const r = rawBotRow(botId);
  if (r) hub.emit(r.user_id, { type: 'bot', bot: toBot(r) });
}

// ---------- rows ----------

function toRow(r: any): Row {
  return { botId: r.bot_id, generation: r.generation, seq: r.seq, updatedSeq: r.updated_seq, kind: r.kind, body: JSON.parse(r.body), createdAt: r.created_at };
}

function bumpRev(botId: string): number {
  db.prepare('UPDATE bots SET rev = rev + 1, updated_at=? WHERE id=?').run(now(), botId);
  return (db.prepare('SELECT rev FROM bots WHERE id=?').get(botId) as any).rev;
}

/** Append a new row. Returns its seq. */
/**
 * Internal ids and paths never reach the owner's screen: "task_4bQMPB7_Gv60", "rt_8O7_-MIvyXGP", "/root/grokbot/files/bot_…/".
 * Applied to Bot replies and to Bots' messages to each other (both show in the owner's chats). The stored history the
 * models read is unchanged, so a Bot can still use the id it needs.
 */
const INTERNAL_ID = /\b(?:task|rt|bot|call|img|file|chat|room|usr|appr|run|turn)_[A-Za-z0-9_-]{6,}\b/g;
export function plainForOwner(text: string): string {
  if (!text || !/_[A-Za-z0-9_-]{6,}|\/root\/grokbot\//.test(text)) return text;
  return text
    .replace(/\/root\/grokbot\/files\/bot_[A-Za-z0-9_-]+\//g, '')
    .replace(new RegExp(`\\s*[(（\\[]\\s*(?:${INTERNAL_ID.source})\\s*[)）\\]]`, 'g'), '')
    // Bare ids, but never inside a link or path (".../attachments/file_x" stays a working link).
    .replace(/(?<![\/=?&#\w.-])[`"«]?(?:task|rt|bot|call|img|file|chat|room|usr|appr|run|turn)_[A-Za-z0-9_-]{6,}\b[`"»]?(?![\/\w])/g, '')
    .replace(/[ \t]{2,}/g, ' ').replace(/ ([.,،:])/g, '$1');
}
/** Longest message kept for the chat (a leaked tool call once made a 926k-character message that froze the app). */
const MAX_SHOWN_TEXT = 100_000;
function forOwnerText(text: string): string {
  const leak = text.indexOf('<｜DSML｜');
  let out = leak >= 0 ? text.slice(0, leak).trimEnd() : text;
  if (out.length > MAX_SHOWN_TEXT) out = out.slice(0, MAX_SHOWN_TEXT) + '\n\n…';
  return plainForOwner(out);
}
const forOwner = (body: RowBody): RowBody =>
  body.type === 'message' && (body.role === 'assistant' || body.from?.kind === 'bot') && typeof body.text === 'string' ? { ...body, text: forOwnerText(body.text) } : body;

/** Called when a Bot's reply is finished (long-messages.ts turns a long one into a Word file). */
const finishedReplyListeners: ((botId: string, seq: number, text: string) => void)[] = [];
export function onFinishedReply(fn: (botId: string, seq: number, text: string) => void) { finishedReplyListeners.push(fn); }
function noteFinished(botId: string, row: Row | null) {
  const b = row?.body;
  if (!row || b?.type !== 'message' || b.role !== 'assistant' || b.streaming || b.files?.length || !b.text) return;
  for (const fn of finishedReplyListeners) { try { fn(botId, row.seq, b.text); } catch { /* a listener never breaks a write */ } }
}

export function appendRow(botId: string, kind: RowKind, body: RowBody): Row {
  body = forOwner(body);
  if(body.type==='message'&&body.role==='assistant'&&isSilentPlaceholder(body.text))body={...body,text:''};
  const tx = db.transaction(() => {
    const b = db.prepare('SELECT user_id, generation, next_seq FROM bots WHERE id=?').get(botId) as any;
    b.generation=scopedGeneration(botId,b.generation);
    ensureChats(botId,false);
    const seq = b.next_seq;
    db.prepare('UPDATE bots SET next_seq = next_seq + 1 WHERE id=?').run(botId);
    const rev = bumpRev(botId);
    const t = now();
    db.prepare('INSERT INTO rows(bot_id,generation,seq,updated_seq,kind,body,created_at) VALUES (?,?,?,?,?,?,?)').run(botId, b.generation, seq, rev, kind, JSON.stringify(body), t);
    db.prepare('UPDATE bot_chats SET updated_at=? WHERE bot_id=? AND generation=?').run(t,botId,b.generation);
    if(body.type==='message'&&body.role==='user'&&!body.from&&body.text.trim())db.prepare("UPDATE bot_chats SET title=? WHERE bot_id=? AND generation=? AND title='New chat'").run(body.text.trim().split('\n')[0].slice(0,60),botId,b.generation);
    return { userId: b.user_id as string, row: { botId, generation: b.generation, seq, updatedSeq: rev, kind, body, createdAt: t } as Row };
  });
  const { userId, row } = tx();
  hub.emit(userId, { type: 'rows', botId, generation: row.generation, rows: [row] });
  noteFinished(botId, row);
  return row;
}

/** Rewrite an existing row's body (e.g. streaming text, card status). */
export function updateRow(botId: string, seq: number, body: RowBody): Row | null {
  body = forOwner(body);
  if(body.type==='message'&&body.role==='assistant'&&isSilentPlaceholder(body.text))body={...body,text:''};
  const tx = db.transaction(() => {
    const b = db.prepare('SELECT user_id, generation FROM bots WHERE id=?').get(botId) as any;
    b.generation=scopedGeneration(botId,b.generation);
    const existing = db.prepare('SELECT * FROM rows WHERE bot_id=? AND generation=? AND seq=?').get(botId, b.generation, seq) as any;
    if (!existing) return null;
    const rev = bumpRev(botId);
    db.prepare('UPDATE rows SET body=?, updated_seq=? WHERE bot_id=? AND generation=? AND seq=?').run(JSON.stringify(body), rev, botId, b.generation, seq);
    db.prepare('UPDATE bot_chats SET updated_at=? WHERE bot_id=? AND generation=?').run(now(),botId,b.generation);
    if(body.type==='message'&&body.role==='user'&&!body.from&&body.text.trim())db.prepare("UPDATE bot_chats SET title=? WHERE bot_id=? AND generation=? AND title='New chat'").run(body.text.trim().split('\n')[0].slice(0,60),botId,b.generation);
    return { userId: b.user_id as string, row: { ...toRow(existing), body, updatedSeq: rev } as Row };
  });
  const res = tx();
  if (!res) return null;
  hub.emit(res.userId, { type: 'rows', botId, generation: res.row.generation, rows: [res.row] });
  noteFinished(botId, res.row);
  return res.row;
}

export function getRow(botId: string, seq: number): Row | null {
  const b = getBotRow(botId);
  const r = db.prepare('SELECT * FROM rows WHERE bot_id=? AND generation=? AND seq=?').get(botId, b.generation, seq);
  return r ? toRow(r) : null;
}

export function listRows(botId: string, opts: { beforeSeq?: number; limit?: number; afterRev?: number } = {}): Row[] {
  const b = getBotRow(botId);
  if (!b) return [];
  if (opts.afterRev !== undefined) {
    return (db.prepare('SELECT * FROM rows WHERE bot_id=? AND generation=? AND updated_seq>? ORDER BY seq ASC').all(botId, b.generation, opts.afterRev) as any[]).map(toRow);
  }
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = (opts.beforeSeq
    ? db.prepare('SELECT * FROM rows WHERE bot_id=? AND generation=? AND seq<? ORDER BY seq DESC LIMIT ?').all(botId, b.generation, opts.beforeSeq, limit)
    : db.prepare('SELECT * FROM rows WHERE bot_id=? AND generation=? ORDER BY seq DESC LIMIT ?').all(botId, b.generation, limit)) as any[];
  return rows.reverse().map(toRow);
}

export function clearConversation(botId: string) {
  const b = getBotRow(botId);
  const next=createChat(botId,'Main chat');
  db.prepare('UPDATE bots SET generation=? WHERE id=?').run(next.generation,botId);
  db.prepare('DELETE FROM pending_turns WHERE bot_id=?').run(botId);
  hub.emit(b.user_id, { type: 'cleared', botId, generation: next.generation });
}

// ---------- LLM history (Responses API input items) ----------

export function loadHistory(botId: string): any[] {
  const b = getBotRow(botId);
  return (db.prepare('SELECT item FROM llm_items WHERE bot_id=? AND generation=? ORDER BY idx ASC').all(botId, b.generation) as any[]).map((r) => JSON.parse(r.item));
}

export function appendHistory(botId: string, items: any[]) {
  if (!items.length) return;
  const b = getBotRow(botId);
  const start = ((db.prepare('SELECT MAX(idx) m FROM llm_items WHERE bot_id=? AND generation=?').get(botId, b.generation) as any).m ?? -1) + 1;
  const ins = db.prepare('INSERT INTO llm_items(bot_id,generation,idx,item) VALUES (?,?,?,?)');
  db.transaction(() => items.forEach((it, i) => ins.run(botId, b.generation, start + i, JSON.stringify(it))))();
}

// ---------- live state ----------

const live = new Map<string, LiveState>();

export function getLive(botId: string): LiveState {
  return live.get(botId) ?? { botId, isRunning: false, activity: null, awaiting: null, startedAt: null };
}

export function setLive(botId: string, patch: Partial<LiveState>) {
  const b = getBotRow(botId);
  const generation=scopedGeneration(botId,patch.generation??getLive(botId).generation??b?.generation??1);
  const next = { ...getLive(botId), ...patch, botId,generation };
  live.set(botId, next);
  if (b) hub.emit(b.user_id, { type: 'live', state: next });
}

export const allLive = (userId: string) => listBots(userId).map((b) => getLive(b.id));

// ---------- routines / tasks ----------

export function describeCron(expr: string): string {
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) return expr;
  const [m, h, dom, mon, dow] = p;
  const time = /^\d+$/.test(m) && /^\d+$/.test(h) ? new Date(2000, 0, 1, +h, +m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
  if (time && dom === '*' && mon === '*' && dow === '*') return `Every day at ${time}`;
  if (time && dom === '*' && mon === '*' && dow === '1-5') return `Weekdays at ${time}`;
  if (time && dom === '*' && mon === '*' && /^[0-6]$/.test(dow)) return `Every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][+dow]} at ${time}`;
  if (time && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `Monthly on day ${dom} at ${time}`;
  if (m === '0' && h === '*') return 'Every hour';
  if (/^\*\/\d+$/.test(m) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${m.slice(2)} minutes`;
  if (m === '0' && /^\*\/\d+$/.test(h) && dom === '*' && mon === '*' && dow === '*') return `Every ${h.slice(2)} hours`;
  return expr;
}

function describeEventSlug(schedule: string) {
  const words = schedule.slice(6).split('_');
  const app = words.shift() ?? '';
  return `When ${app.charAt(0) + app.slice(1).toLowerCase()}: ${words.join(' ').toLowerCase()}`;
}

export function toRoutine(r: any): Routine {
  let nextRunAt: number | null = null;
  try {
    nextRunAt = r.enabled ? new Cron(r.schedule, { timezone: r.timezone, paused: true }).nextRun()?.getTime() ?? null : null;
  } catch { /* invalid cron */ }
  return {
    id: r.id, botId: r.bot_id, name: r.name, prompt: r.prompt, schedule: r.schedule, timezone: r.timezone,
    enabled: !!r.enabled, nextRunAt, lastRunAt: r.last_run_at, description: r.schedule.startsWith('event:') ? describeEventSlug(r.schedule) : describeCron(r.schedule),
  };
}

export const listRoutines = (botId: string) => (db.prepare('SELECT * FROM routines WHERE bot_id=? ORDER BY created_at').all(botId) as any[]).map(toRoutine);

export const toTask = (r: any): Task => ({ id: r.id, botId: r.bot_id, title: r.title, state: r.state, note: r.note, updatedAt: r.updated_at });
export const listTasks = (botId: string) => (db.prepare('SELECT * FROM tasks WHERE bot_id=? ORDER BY updated_at DESC').all(botId) as any[]).map(toTask);

/** Save the complete visible roster order; never accept another owner's bot. */
export function reorderBots(userId:string,ids:string[]){
 db.transaction(()=>{
  const owned=(db.prepare('SELECT id FROM bots WHERE user_id=? AND is_primary=0 AND COALESCE(hidden,0)=0').all(userId) as {id:string}[]).map(b=>b.id);
  if(ids.length!==owned.length||new Set(ids).size!==ids.length||ids.some(id=>!owned.includes(id)))throw Error('The bot list changed. Refresh and try again.');
  ids.forEach((id,index)=>db.prepare('UPDATE bots SET sort_order=? WHERE id=? AND user_id=?').run(index,id,userId));
 })();
 for(const id of ids)emitBot(id);
 return listBots(userId);
}
