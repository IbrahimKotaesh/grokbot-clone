import { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Wrench } from 'lucide-react';
import { api, type WatchData } from '../../lib/api';
import { relativeShort } from '../../lib/time';
import { t } from '../../lib/i18n';

const AREA: Record<string, string> = {
  turn: 'Replies', tool: 'Tools', tokens: 'Tokens', computer: 'Computer', orgo: 'Orgo', server: 'Server', quota: 'AI usage', limits: 'Plan limits',
};
const SEVERITY: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const STATUS: Record<string, string> = { open: 'Open', fixed: 'Fixed', resolved: 'Resolved' };
const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

/**
 * Settings → Health, for the server's owner: what the watcher noticed in the last week, what it fixed by itself,
 * and the numbers that tend to cause trouble (Orgo credit, computer hours, how much each Bot sends per message).
 */
export function HealthSection() {
  const [data, setData] = useState<WatchData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = () => api.watch().then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);
  const check = async () => { setBusy(true); try { await api.watchCheck(); await load(); } finally { setBusy(false); } };
  const resolve = async (id: string) => { await api.watchResolve(id); setData((d) => d && { ...d, incidents: d.incidents.map((i) => (i.id === id ? { ...i, status: 'resolved' } : i)) }); };
  const s = data?.status;
  const open = data?.incidents.filter((i) => i.status === 'open').length ?? 0;

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Health')}</h1>
        <p>{t('Badr watches for problems on its own, fixes the ones that have a safe fix, and tells you on your phone when something needs you. Watching costs no AI tokens.')}</p>
      </div>
      {error && <div className="cfg-error">{error}</div>}
      {s && (
        <div className="health-stats">
          <div className="health-stat">
            <small>{t('Orgo credit')}</small>
            <b dir="ltr">{s.orgo ? `$${(s.orgo.balanceCents / 100).toFixed(2)}` : '—'}</b>
            <span>{s.orgo ? (s.orgo.tier === 'free' ? t('Free tier') : s.orgo.tier) : t('Checked every hour')}</span>
          </div>
          <div className="health-stat">
            <small>{t('Computer hours')}</small>
            <b dir="ltr">{(s.computer.usedMinutes / 60).toFixed(1)}{s.computer.limitHours ? ` / ${s.computer.limitHours}` : ''}</b>
            <span>{t('This month')}</span>
          </div>
          <div className="health-stat">
            <small>{t('Version')}</small>
            <b dir="ltr">{s.release}</b>
            <span>{t('Running since {when}', { when: relativeShort(s.startedAt) })}</span>
          </div>
        </div>
      )}
      {s && s.tokens.length > 0 && (
        <div className="cfg-card health-tokens">
          <div className="health-tokens__head"><b>{t('Tokens per message')}</b><small>{t('Biggest in the last day. Above {cap} the Bot starts a fresh session by itself.', { cap: k(s.contextCap) })}</small></div>
          {s.tokens.map((x) => (
            <div key={x.bot} className="health-tokens__row">
              <span dir="auto">{x.bot}</span>
              <i aria-hidden><em style={{ width: `${Math.min(100, (x.perCall / (s.contextCap * 2)) * 100)}%` }} className={x.perCall > s.contextCap ? 'is-over' : ''} /></i>
              <b dir="ltr">{k(x.perCall)}</b>
            </div>
          ))}
        </div>
      )}
      <div className="health-bar">
        <b>{open ? t('{n} open', { n: open }) : t('Nothing open')}</b>
        <button type="button" className="cfg-btn cfg-btn--secondary" onClick={check} disabled={busy}><RefreshCw size={14} className={busy ? 'is-spinning' : ''} /> {t('Check now')}</button>
      </div>
      {data && data.incidents.length === 0 && (
        <div className="vault-empty">
          <span className="vault-empty__icon"><CheckCircle2 size={22} /></span>
          <b>{t('All quiet')}</b>
          <p>{t('Nothing has gone wrong in the last 7 days.')}</p>
        </div>
      )}
      {data && data.incidents.length > 0 && (
        <div className="cfg-card">
          {data.incidents.map((i) => (
            <div key={i.id} className={`health-inc is-${i.severity} is-${i.status}`}>
              <span className="health-inc__dot" aria-label={t(SEVERITY[i.severity] ?? i.severity)} />
              <div className="health-inc__text">
                <b dir="auto">{i.title}</b>
                <small>
                  {t(SEVERITY[i.severity] ?? i.severity)} · {t(AREA[i.area] ?? i.area)} · {i.count > 1 ? t('{n} times', { n: i.count }) + ' · ' : ''}{relativeShort(i.lastAt)}
                  {i.bots.length > 0 && <> · <span dir="auto">{i.bots.map((b) => b.name).join(', ')}</span></>}
                </small>
                {i.fix && <p className="health-inc__fix"><Wrench size={12} /> <span>{t('Fixed by itself:')} {i.fix}</span></p>}
              </div>
              {i.status === 'open'
                ? <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => void resolve(i.id)}>{t('Resolve')}</button>
                : <span className="health-inc__status">{t(STATUS[i.status] ?? i.status)}</span>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
