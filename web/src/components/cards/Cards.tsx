import { t } from '../../lib/i18n';
import { useEffect, useState } from 'react';
import type { CardBody, Row } from '@shared/types';
import { api, connectApp } from '../../lib/api';
import { useStore } from '../../store';
import { Icon } from '../Icon';
import { ToolkitLogo } from '../ToolkitLogo';
import { Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { useConfigUI } from '../../configStore';

type Card<K extends CardBody['card']> = Extract<CardBody, { card: K }>;

function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message || t("Something went wrong")); } finally { setBusy(null); }
  };
  return { busy, error, run };
}

const prettyTool = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
/** Badr's own tools by a name people know. */
const LOCAL_TOOL: Record<string, string> = { run_python: 'Python', shell: t('Terminal'), browser_run_js: t('Browser'), send_email: t('Email'), public_link: t('Public link'), sign_in: t('Vault') };
/** The server writes the card in English ("Badr wants to: Run Python code on its computer"): show it in the reader's language. */
const cardTitle = (title: string) => { const m = /^(.+?) wants to: ([\s\S]+)$/.exec(title); return m ? `${t('{name} wants to', { name: t(m[1]) })}: ${t(m[2])}` : t(title); };
const KNOWN: Record<string, string> = { github: t("GitHub"), gitlab: t("GitLab"), hubspot: 'HubSpot', linkedin: 'LinkedIn', youtube: t("YouTube"), clickup: 'ClickUp', googledocs: t("Google Docs"), googledrive: t("Google Drive"), googlesheets: t("Google Sheets"), googlecalendar: t("Google Calendar"), googletasks: t("Google Tasks"), googlemeet: 'Google Meet' };
/** "googlecalendar" → "Google Calendar", "slack" → "Slack". */
export const humanizeToolkit = (slug: string) => KNOWN[slug.toLowerCase()] ?? slug.replace(/^(google|microsoft)(?=\w)/i, '$1 ').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// ---------------- approval ----------------

const APPROVAL_OUTCOME: Record<string, string> = { allowed: t("Allowed once"), always: t("Always allowed"), denied: t("Not allowed"), expired: t("Expired") };

export function ApprovalCard({ body }: { body: Card<'approval'> }) {
  const { busy, error, run } = useBusy();
  const pending = body.status === 'pending';
  const decide = (d: 'allow' | 'always' | 'deny') => run(d, () => api.approve(body.approvalId, d));
  const name = body.toolkit ? humanizeToolkit(body.toolkit) : LOCAL_TOOL[body.tool] ?? prettyTool(body.tool);
  return (
    <div className={`card approval-card${pending ? '' : ' is-resolved'}`}>
      <div className="card__head">
        <ToolkitLogo name={name} logo={body.toolkit ? `https://logos.composio.dev/api/${body.toolkit.toLowerCase()}` : undefined} size={44} />
        <div className="card__titles">
          <div className="card__title" dir="auto">{cardTitle(body.title)}</div>
          <div className="card__sub">{name}</div>
        </div>
      </div>
      {body.summary ? (
        <>
          <div className="card__body" dir="auto">{t(body.summary)}</div>
          {body.reason && <div className="card__sub" dir="auto">{t(body.reason)}</div>}
          {body.rule && <div className="card__rule">{t('Your rule: ask first when it wants to “{action}”.', { action: body.rule })}</div>}
          {(body.technical || body.detail) && <details className="card__technical"><summary>{t("Show details")}</summary><pre>{body.technical || body.detail}</pre></details>}
        </>
      ) : body.detail && <div className="card__body">{body.detail}</div>}
      {pending ? (
        <>
          <div className="card__actions">
            <button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => decide('deny')}>{t("Don't allow")}</button>
            {!body.requiresFreshApproval&&<button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => decide('always')} title={t("Remember these actions for this account, including future requests")}>{t("Always allow")}</button>}
            <button type="button" className="btn btn--primary" disabled={!!busy} onClick={() => decide('allow')}>{body.requiresFreshApproval?t("Allow once"):t("Allow")}</button>
          </div>
          <div className="card__sub">{body.rule?t("You asked to approve these each time, so Always allow is off."):body.decisive?t("Final steps always wait for your OK, even on Autonomous."):body.requiresFreshApproval?t("This needs your OK each time. On Autonomous, the bot does it without asking."):t("Always allow remembers these specific actions. Other actions keep their own permissions.")}</div>
          {error && <div className="card__error">{error}</div>}
        </>
      ) : (
        <div className={`card__outcome is-${body.status}`}>
          <Icon name={body.status === 'denied' || body.status === 'expired' ? 'close' : 'check'} size={12} opacity={0.7} />
          {APPROVAL_OUTCOME[body.status] ?? body.status}
        </div>
      )}
    </div>
  );
}

// ---------------- question ----------------

export function QuestionCard({ row, body }: { row: Row; body: Card<'question'> }) {
  const { busy, error, run } = useBusy();
  const pending = body.status === 'pending';
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  return (
    <div className={`card question-card${pending ? '' : ' is-resolved'}`}>
      <div className="question-card__head">
        <div className="question-card__q">{body.question}</div>
        <div className="question-card__hint">{pending ? t("Pick an option or reply in your own words") : body.status === 'dismissed' ? t("Skipped") : t("Answered")}</div>
      </div>
      <div className="question-card__options">
        {body.options.map((opt, i) => {
          const chosen = body.answer === opt;
          return (
            <button
              key={i}
              type="button"
              className={`question-option${chosen ? ' is-chosen' : ''}`}
              disabled={!pending || !!busy}
              onClick={() => run(String(i), () => api.answer(row.botId, row.seq, opt,row.generation))}
            >
              <span className="question-option__key">{letters[i] ?? i + 1}</span>
              <span className="question-option__label">{opt}</span>
              {chosen && <Icon name="check" size={12} opacity={0.6} style={{ marginLeft: 'auto', marginTop: 6 }} />}
            </button>
          );
        })}
      </div>
      {pending && (
        <div className="question-card__foot">
          <button type="button" className="link-btn" disabled={!!busy} onClick={() => run('dismiss', () => api.dismiss(row.botId, row.seq,row.generation))}>{t("Skip")}</button>
        </div>
      )}
      {error && <div className="card__error">{error}</div>}
    </div>
  );
}

// ---------------- connect ----------------

export function ConnectCard({ row, body }: { row: Row; body: Card<'connect'> }) {
  const { busy, error, run } = useBusy();
  const [waiting, setWaiting] = useState(false);
  const connectionsVersion = useStore((s) => s.connectionsVersion);
  const pending = body.status === 'pending';

  // Leave the "waiting" state once the server reports a connection change or the card resolves.
  useEffect(() => { setWaiting(false); }, [connectionsVersion, body.status]);

  const connect = () => run('connect', async () => {
    await connectApp(body.toolkit, { botId: row.botId, seq: row.seq, generation: row.generation });
    setWaiting(true);
  });

  return (
    <div className={`card connect-card${pending ? '' : ' is-resolved'}`}>
      <div className="card__head">
        <ToolkitLogo name={body.toolkitName} logo={body.logo} size={44} />
        <div className="card__titles">
          <div className="card__title">Connect {body.toolkitName}</div>
          <div className="card__sub">{body.reason}</div>
        </div>
      </div>
      {pending ? (
        <>
          <div className="card__actions">
            <button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => run('skip', () => api.dismiss(row.botId, row.seq,row.generation))}>{t("Skip")}</button>
            <button type="button" className="btn btn--primary" disabled={!!busy} onClick={connect}>{waiting ? t("Waiting for sign-in…") : t("Connect")}</button>
          </div>
          {error && <div className="card__error">{error}</div>}
        </>
      ) : (
        <div className={`card__outcome is-${body.status}`}>
          <Icon name={body.status === 'connected' ? 'check' : 'close'} size={12} opacity={0.7} />
          {body.status === 'connected' ? `${body.toolkitName} connected` : t("Skipped")}
        </div>
      )}
    </div>
  );
}

// ---------------- draft (screen 02) ----------------

const CHANNEL_LABEL: Record<string, string> = { email: t("Email"), slack: t("Slack"), message: t("Chat") };

export function DraftCard({ body }: { body: Card<'draft'> }) {
  const { busy, error, run } = useBusy();
  const user = useStore((s) => s.user);
  const pending = body.status === 'pending';
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(body.text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* ignore */ } };
  const handle = user?.email ? `@${user.email.split('@')[0]}` : '';
  return (
    <div className={`card draft-card${pending ? '' : ' is-resolved'}`}>
      <div className="draft-card__head">
        <span className="draft-card__tile"><Icon name="chat_filled" size={18} color="#FFFFFF" /></span>
        <div className="draft-card__titles">
          <div className="draft-card__channel">{CHANNEL_LABEL[body.channel] ?? t("Message")}</div>
          <div className="draft-card__from">{handle}</div>
        </div>
        <button type="button" className="draft-card__copy" onClick={copy} aria-label={t("Copy draft")} title={copied ? t("Copied") : t("Copy")}>
          <Icon name={copied ? 'check' : 'copy'} size={12} opacity={0.66} />
        </button>
      </div>
      <div className="draft-card__content">
        <div className="draft-card__to">
          <span className="draft-card__to-label">{t("To")}</span>
          <span className="draft-card__to-avatar">{(body.to.trim()[0] ?? '?').toUpperCase()}</span>
          <span className="draft-card__to-name">{body.to}</span>
        </div>
        {body.subject && <div className="draft-card__subject">{body.subject}</div>}
        <div className="draft-card__text">{body.text}</div>
      </div>
      {pending ? (
        <div className="draft-card__actions">
          <button type="button" className="btn btn--secondary btn--grow" disabled={!!busy} onClick={() => run('discard', () => api.approve(body.approvalId, 'deny'))}>{t("Discard")}</button>
          <button type="button" className="btn btn--primary btn--grow" disabled={!!busy} onClick={() => run('send', () => api.approve(body.approvalId, 'allow'))}>{t("Send")}</button>
        </div>
      ) : (
        <div className={`card__outcome is-${body.status}`} style={{ padding: '0 16px 16px' }}>
          <Icon name={body.status === 'sent' ? 'check' : 'close'} size={12} opacity={0.7} />
          {body.status === 'sent' ? t("Sent") : t("Discarded")}
        </div>
      )}
      {error && <div className="card__error" style={{ padding: '0 16px 12px' }}>{error}</div>}
    </div>
  );
}

export function CardRow({ row }: { row: Row }) {
  const b = row.body;
  if (b.type !== 'card') return null;
  switch (b.card) {
    case 'approval': return <ApprovalCard body={b} />;
    case 'question': return <QuestionCard row={row} body={b} />;
    case 'connect': return <ConnectCard row={row} body={b} />;
    case 'draft': return <DraftCard body={b} />;
    case 'login': return <LoginCard row={row} body={b} />;
    default: return null;
  }
}

// ---------------- secure login form (the Vault) ----------------
/**
 * A Bot needs a website login: the owner types it here (or lets their password manager fill it). Badr keeps it in
 * the Vault, or for this chat only, and types it into that site for the Bot, which never sees it.
 */
export function LoginCard({ row, body }: { row: Row; body: Card<'login'> }) {
  const { busy, error, run } = useBusy();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [withCode, setWithCode] = useState(false);
  const [show, setShow] = useState(false);
  const [save, setSave] = useState(true);
  const site = body.site;
  if (body.status !== 'pending') {
    return (
      <div className="card login-card is-resolved">
        <div className="card__head">
          <span className="login-card__lock" aria-hidden><Lock size={16} /></span>
          <div className="card__titles">
            <div className="card__title">{body.status === 'added' ? t('Login for {site} added', { site }) : t('Skipped the {site} login', { site })}</div>
            {body.status === 'added' && <div className="card__sub">{body.saved ? t('Kept in your Vault') : t('For this chat only, for 24 hours')}</div>}
          </div>
        </div>
      </div>
    );
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    void run('save', async () => { await api.submitLogin(row.botId, row.seq, { username, password, totp: withCode ? totp : '', save, generation: row.generation }); setPassword(''); setTotp(''); });
  };
  return (
    <form className="card login-card" onSubmit={submit} autoComplete="on">
      <div className="card__head">
        <span className="login-card__lock" aria-hidden><Lock size={16} /></span>
        <div className="card__titles">
          <div className="card__title">{t('Sign in to {site}', { site })}</div>
          {body.reason && <div className="card__sub" dir="auto">{body.reason}</div>}
        </div>
      </div>
      <div className="login-card__body">
        <label className="login-card__field"><span>{t('Email or username')}</span>
          <input className="text-input" name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} dir="ltr" spellCheck={false} />
        </label>
        <label className="login-card__field"><span>{t('Password')}</span>
          <span className="vault-pw">
            <input className="text-input" name="password" type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" required spellCheck={false} />
            <button type="button" className="vault-pw__eye" onClick={() => setShow(!show)} aria-label={show ? t('Hide password') : t('Show password')}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
          </span>
        </label>
        {withCode ? (
          <label className="login-card__field"><span>{t('Authenticator key')} <em>{t('optional')}</em></span>
            <input className="text-input" name="totp" autoComplete="off" value={totp} onChange={(e) => setTotp(e.target.value)} dir="ltr" spellCheck={false} placeholder="JBSW Y3DP EHPK 3PXP" />
          </label>
        ) : (
          <button type="button" className="link-btn login-card__more" onClick={() => setWithCode(true)}>{t('Add an authenticator key, so two-step codes fill themselves')}</button>
        )}
        <label className="login-card__save"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> <span>{t('Keep it in my Vault')}</span></label>
        <p className="login-card__note"><ShieldCheck size={14} aria-hidden /> <span>{t('Only for {site}. Badr types it into the site for your Bot; the Bot never sees it.', { site })} <button type="button" className="link-btn" onClick={() => useConfigUI.getState().openAppSettings('vault')}>{t('Vault')}</button></span></p>
      </div>
      <div className="card__actions">
        <button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => run('skip', () => api.dismiss(row.botId, row.seq, row.generation))}>{t('Skip')}</button>
        <button type="submit" className="btn btn--primary" disabled={!!busy || !password}>{busy === 'save' ? t('Saving…') : t('Save and continue')}</button>
      </div>
      {error && <div className="card__error">{error}</div>}
    </form>
  );
}
