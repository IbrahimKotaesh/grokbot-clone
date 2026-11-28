import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Pencil, Play, Plus, Sparkles, Zap } from 'lucide-react';
import type { Bot, Routine } from '@shared/types';
import { lang, t } from '../lib/i18n';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { useStore, displayName } from '../store';
import { useConfigUI, useVersion } from '../configStore';
import { configApi } from '../lib/configApi';
import { relativeShort } from '../lib/time';
import { Switch } from './config/ui';
import { scheduleText } from '../lib/schedule';
import { BlurWords } from '../lib/motion';
import { Collapse } from './Collapse';
import { api } from '../lib/api';

const loc = lang === 'nl' ? 'nl-NL' : lang === 'ar' ? 'ar-u-nu-latn' : 'en-US'; // same clock as the schedule text (lib/schedule.ts)

/** Routines already loaded this visit: reopening the page shows them at once instead of an empty page. */
let cached: Routine[] | null = null;

/** The time in the routine's own time zone, so it matches its description ("every day at 9:00"). */
function clockIn(ts: number, tz: string) {
  try { return new Date(ts).toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit', timeZone: tz || undefined }); }
  catch { return new Date(ts).toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' }); }
}

/** When it runs next, in a few words: "Today 9:00", "Tomorrow 9:00", "Friday 10:00". */
function nextWhen(r: Routine) {
  if (!r.nextRunAt) return '';
  const tz = r.timezone || undefined;
  const dayKey = (ts: number) => { try { return new Date(ts).toLocaleDateString('en-CA', { timeZone: tz }); } catch { return new Date(ts).toDateString(); } };
  const today = dayKey(Date.now()), tomorrow = dayKey(Date.now() + 86_400_000), that = dayKey(r.nextRunAt);
  let day: string;
  if (that === today) day = t('Today');
  else if (that === tomorrow) day = t('Tomorrow');
  else if (r.nextRunAt - Date.now() < 7 * 86_400_000) { try { day = new Date(r.nextRunAt).toLocaleDateString(loc, { weekday: 'long', timeZone: tz }); } catch { day = ''; } }
  else { try { day = new Date(r.nextRunAt).toLocaleDateString(loc, { day: 'numeric', month: 'short', timeZone: tz }); } catch { day = ''; } }
  return `${day} ${clockIn(r.nextRunAt, r.timezone)}`.trim();
}

/** One routine: who runs it, what it is, when it runs next. Tap it to see exactly what the Bot will do. */
function RoutineCard({ r, bot, onChange }: { r: Routine; bot: Bot; onChange: (r: Routine) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ran, setRan] = useState(false);
  const isEvent = r.schedule.startsWith('event:');
  const toggle = async (on: boolean) => {
    setBusy(true);
    onChange({ ...r, enabled: on });
    try { const { routine } = await configApi.setRoutine(r.id, on); onChange(routine); } catch { onChange(r); } finally { setBusy(false); }
  };
  const run = async () => { setBusy(true); try { await configApi.runRoutine(r.id); setRan(true); setTimeout(() => setRan(false), 2500); } finally { setBusy(false); } };
  const when = !r.enabled ? t('Off') : isEvent ? t('When it happens') : nextWhen(r);
  return (
    <li className={`rt-card${r.enabled ? '' : ' is-off'}${open ? ' is-open' : ''}`}>
      <div className="rt-card__main">
        <button type="button" className="rt-card__hit" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="rt-card__avatar"><BotAvatarFor bot={bot} size={38} /></span>
          <span className="rt-card__text">
            <b dir="auto">{r.name}</b>
            <small dir="auto">{isEvent && <Zap size={12} strokeWidth={2.4} />}{scheduleText(r)} · {displayName(bot)}</small>
          </span>
          <span className={`rt-card__when${isEvent ? ' is-event' : ''}`} dir="auto">{when}</span>
          <ChevronDown size={16} strokeWidth={2.2} className="rt-card__chev" aria-hidden />
        </button>
        <Switch on={r.enabled} disabled={busy} onChange={(on) => void toggle(on)} label={r.enabled ? t('Turn off') : t('Turn on')} />
      </div>
      <Collapse open={open}>
        <div className="rt-card__more">
          {r.prompt && <p className="rt-card__prompt" dir="auto">{r.prompt}</p>}
          <div className="rt-card__foot">
            <span className="rt-card__last">{r.lastRunAt ? t('Last ran {time}', { time: relativeShort(r.lastRunAt) }) : t('Hasn’t run yet')}</span>
            <span className="rt-card__actions">
              <button type="button" className="rt-btn" onClick={() => void run()} disabled={busy}><Play size={13} strokeWidth={2.4} />{ran ? t('Started') : t('Run now')}</button>
              <button type="button" className="rt-btn rt-btn--ghost" onClick={() => useConfigUI.getState().openBotSettings(bot.id, 'routines')}><Pencil size={13} strokeWidth={2.2} />{t('Edit')}</button>
            </span>
          </div>
        </div>
      </Collapse>
    </li>
  );
}

const EXAMPLES = [
  'Every morning at 8, a short summary of my new emails',
  'Every Friday at 10, remind me to call my family',
  'Every weekday at 9, the three most important news items in my field',
  'On the 1st of every month, a summary of my spending',
];

/** A new routine in plain words, handed to the Bot that will run it (it sets the time and confirms in its chat). */
function NewRoutine({ bots, initial, onClose }: { bots: Bot[]; initial: string; onClose: () => void }) {
  const choices = bots.filter((b) => b.kind !== 'room');
  const [botId, setBotId] = useState(choices.find((b) => b.isPrimary)?.id ?? choices[0]?.id ?? '');
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setText(initial), [initial]);
  const send = async () => {
    const msg = text.trim();
    if (!msg || !botId) return;
    setBusy(true); setError('');
    try {
      await api.send(botId, `${t('Set up a routine for me')}: ${msg}`);
      useStore.getState().selectBot(botId);
      useConfigUI.getState().setView('chat');
    } catch (e) { setError((e as Error).message || t('Message failed to send')); setBusy(false); }
  };
  return (
    <section className="rt-new" aria-label={t('New routine')}>
      <div className="rt-new__label">{t('Who runs it')}</div>
      <div className="rt-new__bots" role="radiogroup" aria-label={t('Who runs it')}>
        {choices.map((b) => (
          <button key={b.id} type="button" role="radio" aria-checked={b.id === botId} className={`rt-chip${b.id === botId ? ' is-on' : ''}`} onClick={() => setBotId(b.id)}>
            <BotAvatarFor bot={b} size={22} /><span dir="auto">{b.name}</span>
          </button>
        ))}
      </div>
      <div className="rt-new__label">{t('What, and when?')}</div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} dir="auto" autoFocus
        placeholder={t('For example: every weekday at 8 am, send me the top news.')}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(); }} />
      <div className="rt-new__examples">
        {EXAMPLES.map((x) => <button key={x} type="button" className="rt-example" onClick={() => setText(t(x))} dir="auto">{t(x)}</button>)}
      </div>
      {error && <div className="notice is-error">{error}</div>}
      <div className="rt-new__actions">
        <button type="button" className="rt-btn rt-btn--ghost" onClick={onClose} disabled={busy}>{t('Cancel')}</button>
        <button type="button" className="rt-btn rt-btn--primary" onClick={() => void send()} disabled={busy || !text.trim() || !botId}>{busy ? t('Sending…') : t('Create routine')}</button>
      </div>
    </section>
  );
}

/** Everything the Bots do on their own: what's coming up (by time), what runs when something happens, what's off. */
export function WorkflowView() {
  const bots = useStore((s) => s.bots);
  const v = useVersion('routines');
  const [list, setList] = useState<Routine[] | null>(cached);
  const [adding, setAdding] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/automations', { credentials: 'include' }).then((r) => (r.ok ? r.json() : { automations: [] }))
      .then((d) => { cached = d.automations ?? []; if (live) setList(cached); }).catch(() => live && setList((cur) => cur ?? []));
    return () => { live = false; };
  }, [v]);
  const change = (r: Routine) => setList((cur) => { const next = (cur ?? []).map((x) => (x.id === r.id ? r : x)); cached = next; return next; });
  const botOf = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const mine = (list ?? []).filter((r) => botOf.has(r.botId));
  const upcoming = mine.filter((r) => r.enabled && !r.schedule.startsWith('event:')).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity));
  const events = mine.filter((r) => r.enabled && r.schedule.startsWith('event:'));
  const off = mine.filter((r) => !r.enabled);
  const on = upcoming.length + events.length;
  const section = (title: string, items: Routine[]) => items.length > 0 && (
    <section className="rt-section" key={title}>
      <h2 className="rt-section__title">{title}<span>{items.length}</span></h2>
      <ul className="rt-list">{items.map((r) => <RoutineCard key={r.id} r={r} bot={botOf.get(r.botId)!} onChange={change} />)}</ul>
    </section>
  );

  return (
    <main className="chat page-view rt-page">
      <header className="page-view__head page-view__head--row">
        <div>
          <BlurWords as="h1" className="page-view__title" text={t('Routines')} />
          <p className="page-view__sub">{list === null ? t('Loading…') : mine.length ? t('{on} of {all} are on. Your Bots do them by themselves, on time.', { on, all: mine.length }) : t('Things your Bots do by themselves, on a schedule.')}</p>
        </div>
        {adding === null && <button type="button" className="rt-btn rt-btn--primary rt-add" onClick={() => setAdding('')}><Plus size={16} strokeWidth={2.4} />{t('New routine')}</button>}
      </header>
      <div className="page-view__scroll">
        <div className="page-view__inner">
          {adding !== null && <NewRoutine bots={bots} initial={adding} onClose={() => setAdding(null)} />}
          {list !== null && mine.length === 0 && adding === null && (
            <section className="rt-empty">
              <span className="rt-empty__icon" aria-hidden><Sparkles size={22} strokeWidth={2} /></span>
              <b>{t('No routines yet')}</b>
              <span>{t('A routine is something a Bot does by itself, on time. Pick one to start:')}</span>
              <div className="rt-new__examples">
                {EXAMPLES.map((x) => <button key={x} type="button" className="rt-example" onClick={() => setAdding(t(x))} dir="auto">{t(x)}</button>)}
              </div>
            </section>
          )}
          {section(t('Coming up'), upcoming)}
          {section(t('When something happens'), events)}
          {section(t('Turned off'), off)}
        </div>
      </div>
    </main>
  );
}
