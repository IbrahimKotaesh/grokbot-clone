import { useEffect, useRef, useState } from 'react';
import { KeyRound, Lock, Plus, Upload, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { api, type VaultItem } from '../../lib/api';
import { useStore } from '../../store';
import { relativeShort } from '../../lib/time';
import { t } from '../../lib/i18n';
import { ConfirmButton } from './ui';

/** A password manager's CSV export, read on this device. Handles quotes, commas and line breaks inside fields. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...rest] = rows.filter((r) => r.some((x) => x.trim()));
  if (!head) return [];
  const keys = head.map((h) => h.replace(/^﻿/, '').trim());
  return rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ''])));
}

/** Which Bots may use a login: all of them, or the ones picked. */
function BotChips({ value, onChange }: { value: string[] | null; onChange: (v: string[] | null) => void }) {
  const bots = useStore((s) => s.bots).filter((b) => b.kind !== 'room');
  const toggle = (id: string) => {
    const now = value ?? [];
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    onChange(next.length && next.length < bots.length ? next : null);
  };
  return (
    <div className="vault-bots" role="group" aria-label={t('Which Bots can use it')}>
      <button type="button" className={`vault-chip${value ? '' : ' is-on'}`} aria-pressed={!value} onClick={() => onChange(null)}>{t('All Bots')}</button>
      {bots.map((b) => (
        <button key={b.id} type="button" className={`vault-chip${value?.includes(b.id) ? ' is-on' : ''}`} aria-pressed={!!value?.includes(b.id)} onClick={() => toggle(b.id)} dir="auto">{b.name}</button>
      ))}
    </div>
  );
}

function PasswordInput({ value, onChange, placeholder, id }: { value: string; onChange: (v: string) => void; placeholder?: string; id?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="vault-pw">
      <input id={id} className="text-input" type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="new-password" dir="ltr" spellCheck={false} />
      <button type="button" className="vault-pw__eye" onClick={() => setShow(!show)} aria-label={show ? t('Hide password') : t('Show password')}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </div>
  );
}

function LoginForm({ item, onSaved, onCancel }: { item?: VaultItem; onSaved: (i: VaultItem) => void; onCancel: () => void }) {
  const [site, setSite] = useState(item?.site ?? '');
  const [username, setUsername] = useState(item?.username ?? '');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [botIds, setBotIds] = useState<string[] | null>(item?.botIds ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const r = item
        ? await api.vaultUpdate(item.id, { username, botIds, ...(password ? { password } : {}), ...(totp ? { totp } : {}) })
        : await api.vaultAdd({ url: site, username, password, totp, botIds });
      onSaved(r.item);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="vault-form" onSubmit={save}>
      {!item && (
        <label className="vault-form__field"><span>{t('Website')}</span>
          <input className="text-input" value={site} onChange={(e) => setSite(e.target.value)} placeholder="instagram.com" autoComplete="off" dir="ltr" required autoFocus spellCheck={false} />
        </label>
      )}
      <label className="vault-form__field"><span>{t('Email or username')}</span>
        <input className="text-input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" dir="ltr" spellCheck={false} />
      </label>
      <label className="vault-form__field"><span>{item ? t('New password') : t('Password')}</span>
        <PasswordInput value={password} onChange={setPassword} placeholder={item ? t('Leave empty to keep the current one') : ''} />
      </label>
      <label className="vault-form__field"><span>{t('Authenticator key')} <em>{t('optional')}</em></span>
        <input className="text-input" value={totp} onChange={(e) => setTotp(e.target.value)} placeholder={item?.hasCode ? t('Saved. Paste a new one to replace it') : 'JBSW Y3DP EHPK 3PXP'} autoComplete="off" dir="ltr" spellCheck={false} />
        <small>{t('The setup key a site shows when you turn on two-step sign-in. With it, codes fill themselves.')}</small>
      </label>
      <div className="vault-form__field"><span>{t('Which Bots can use it')}</span><BotChips value={botIds} onChange={setBotIds} /></div>
      {error && <div className="cfg-error">{error}</div>}
      <div className="vault-form__actions">
        <button type="button" className="cfg-btn cfg-btn--secondary" onClick={onCancel}>{t('Cancel')}</button>
        <button type="submit" className="cfg-btn cfg-btn--primary" disabled={busy || (!item && (!site.trim() || !password))}>{busy ? t('Saving…') : t('Save')}</button>
      </div>
    </form>
  );
}

/**
 * Settings → Vault: the logins Bots sign in with. Badr types a login straight into its own website; Bots never see
 * a password, and once saved nobody can read it back, not even the owner (they can replace it).
 */
export function VaultSection() {
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const bots = useStore((s) => s.bots);
  const load = () => api.vaultList().then((r) => setItems(r.items)).catch((e) => { setItems([]); setError((e as Error).message); });
  useEffect(() => { void load(); }, []);

  const importFile = async (f: File | undefined) => {
    if (!f) return;
    setNote(''); setError('');
    try {
      const rows = parseCsv(await f.text());
      if (!rows.length) throw new Error(t('No logins found in that file.'));
      const r = await api.vaultImport(rows);
      setNote(t('Imported {added} logins. {skipped} skipped (no website, not https, or already saved). You can delete the exported file now: it holds your passwords unencrypted.', { added: r.added, skipped: r.skipped }));
      await load();
    } catch (e) { setError((e as Error).message); } finally { if (file.current) file.current.value = ''; }
  };
  const botLabel = (ids: string[] | null) => !ids ? t('All Bots') : ids.map((id) => bots.find((b) => b.id === id)?.name).filter(Boolean).join(', ');

  return (
    <>
      <div className="app-settings__head">
        <h1>{t('Vault')}</h1>
        <p>{t('Logins your Bots use to sign in to websites for you. Badr types each one straight into its own website. Your Bots never see a password, and once saved nobody can read it back, not even you.')}</p>
      </div>
      <div className="vault-toolbar">
        <button type="button" className="cfg-btn cfg-btn--primary" onClick={() => { setAdding(true); setEditing(null); }}><Plus size={15} /> {t('Add login')}</button>
        <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => file.current?.click()}><Upload size={15} /> {t('Import from a password manager')}</button>
        <input ref={file} type="file" accept=".csv,text/csv" hidden onChange={(e) => void importFile(e.target.files?.[0])} />
      </div>
      <p className="vault-help">{t('Export a CSV from 1Password, Chrome, Safari, Firefox, Bitwarden or LastPass. The file is read on this device; only the logins are saved, encrypted.')}</p>
      {note && <div className="vault-note" role="status"><ShieldCheck size={16} /> <span>{note}</span></div>}
      {error && <div className="cfg-error">{error}</div>}
      {adding && <div className="cfg-card vault-card"><LoginForm onCancel={() => setAdding(false)} onSaved={(i) => { setAdding(false); setItems((p) => [i, ...(p ?? [])]); }} /></div>}
      {items && items.length === 0 && !adding && (
        <div className="vault-empty">
          <span className="vault-empty__icon"><Lock size={22} /></span>
          <b>{t('No logins yet')}</b>
          <p>{t('Add one, import them from your password manager, or wait: when a Bot needs a login, it asks you in the chat.')}</p>
        </div>
      )}
      {items && items.length > 0 && (
        <div className="cfg-card vault-card">
          {items.map((i) => (
            <div key={i.id} className="vault-row">
              <div className="vault-row__main">
                <span className="vault-row__mark" aria-hidden>{i.site.charAt(0).toUpperCase()}</span>
                <div className="vault-row__text">
                  <b dir="ltr">{i.label && i.label !== i.site ? i.label : i.site}</b>
                  <small dir="ltr">{[i.username, i.label && i.label !== i.site ? i.site : ''].filter(Boolean).join(' · ') || t('No username')}</small>
                  <small>{botLabel(i.botIds)} · {i.usedAt ? t('Last used {when}', { when: relativeShort(i.usedAt) }) : t('Not used yet')}</small>
                </div>
                {i.hasCode && <span className="vault-row__badge" title={t('Two-step codes fill themselves')}><KeyRound size={12} /> 2FA</span>}
                <div className="vault-row__actions">
                  <button type="button" className="cfg-btn cfg-btn--secondary" onClick={() => { setEditing(editing === i.id ? null : i.id); setAdding(false); }}>{t('Edit')}</button>
                  <ConfirmButton confirmLabel={t('Remove')} onConfirm={async () => { await api.vaultRemove(i.id); setItems((p) => (p ?? []).filter((x) => x.id !== i.id)); }}>{t('Remove')}</ConfirmButton>
                </div>
              </div>
              {editing === i.id && <LoginForm item={i} onCancel={() => setEditing(null)} onSaved={(n) => { setEditing(null); setItems((p) => (p ?? []).map((x) => (x.id === n.id ? n : x))); }} />}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
