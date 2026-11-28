import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useStore } from '../store';
import { useConfigUI } from '../configStore';
import { BotAvatarFor } from '../avatar/BotAvatar';
import { activityPhrase } from '../lib/phrases';
import { t } from '../lib/i18n';

const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`; };

/**
 * The live tracker: while Bots work in the background, a small pill at the top says how many and, opened, what
 * each is doing right now and for how long, or that one waits for your OK. Tap a Bot to open its chat. The chat
 * you're looking at has its own activity line, so it isn't counted here.
 */
export function LiveTracker() {
  const bots = useStore((s) => s.bots);
  const live = useStore((s) => s.live);
  const selected = useStore((s) => s.selectedBotId);
  const view = useConfigUI((s) => s.view);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const working = bots.filter((b) => {
    const l = live[b.id];
    if (!l || !(l.isRunning || l.awaiting)) return false;
    return !(view === 'chat' && b.id === selected);
  });
  useEffect(() => {
    if (!working.length) { setOpen(false); return; }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working.length]);
  if (!working.length) return null;
  const waiting = working.filter((b) => live[b.id]?.awaiting && !live[b.id]?.isRunning).length;
  const go = (id: string) => { useStore.getState().selectBot(id); useConfigUI.getState().setView('chat'); setOpen(false); };
  return (
    <div className={`live-tracker${open ? ' is-open' : ''}`}>
      <button type="button" className="live-tracker__pill" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="live-tracker__avatars" aria-hidden>{working.slice(0, 3).map((b) => <BotAvatarFor key={b.id} bot={b} size={20} />)}</span>
        <span className="live-tracker__dot" aria-hidden />
        <span>{waiting ? t('{n} waiting for your OK', { n: waiting }) : working.length === 1 ? t('{name} is working', { name: working[0].name }) : t('{n} Bots are working', { n: working.length })}</span>
        <ChevronDown size={14} strokeWidth={2.4} className="live-tracker__chev" aria-hidden />
      </button>
      {open && (
        <ul className="live-tracker__list" role="list">
          {working.map((b) => {
            const l = live[b.id]!;
            const since = l.startedAt ?? l.activity?.since ?? l.awaiting?.since ?? now;
            const waits = !!l.awaiting && !l.isRunning;
            return (
              <li key={b.id}>
                <button type="button" onClick={() => go(b.id)}>
                  <BotAvatarFor bot={b} size={28} />
                  <span className="live-tracker__text">
                    <b dir="auto">{b.name}</b>
                    <small dir="auto">{waits ? t('Needs your OK') : activityPhrase(l, [], Math.floor((now - since) / 6000))}</small>
                  </span>
                  {!waits && <time>{clock(now - since)}</time>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
