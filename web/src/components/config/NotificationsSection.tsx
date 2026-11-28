import { lang, t } from '../../lib/i18n';
import {useCallback,useEffect,useState} from 'react';
import {Bell,BellRing,Check,ExternalLink} from 'lucide-react';
import {pushRequest,pushSupport,currentPush,enableDevicePush,disableDevicePush,type AlertItem} from '../../lib/push';
import {useStore} from '../../store';
import {useConfigUI} from '../../configStore';
export function NotificationsSection(){
 const [items,setItems]=useState<AlertItem[]>([]),[device,setDevice]=useState<{enabled:number;previews:number;replies:number}|null>(null),[endpoint,setEndpoint]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const support=pushSupport();
 const refresh=useCallback(async()=>{const {items}=await pushRequest<{items:AlertItem[]}>('/notifications');setItems(items);const sub=await currentPush();setEndpoint(sub?.endpoint??'');if(sub){const {device}=await pushRequest<{device:{enabled:number;previews:number;replies:number}|null}>('/device/status','POST',{endpoint:sub.endpoint});setDevice(device);}else setDevice(null);},[]);
 useEffect(()=>{void refresh().catch(e=>setError(e.message));const handler=(e:Event)=>{if((e as CustomEvent).detail?.type==='notifications')void refresh().catch(()=>{});};window.addEventListener('grokbot:event',handler);return()=>window.removeEventListener('grokbot:event',handler);},[refresh]);
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');setMessage('');try{await fn();await refresh();}catch(e){setMessage('');setError((e as Error).message);}finally{setBusy(false);}};
 const enabled=!!device?.enabled;
 const preference=(field:'previews'|'replies',value:boolean)=>void run(async()=>{await pushRequest('/device','PATCH',{endpoint,previews:field==='previews'?value:!!device?.previews,replies:field==='replies'?value:!!device?.replies});});
 const open=async(item:AlertItem)=>{await pushRequest('/notifications/read','POST',{id:item.id});if(item.botId){if(item.generation)useStore.getState().selectChat(item.botId,item.generation);useStore.getState().selectBot(item.botId);useConfigUI.getState().closeAppSettings();}else await refresh();};
 return <><div className="app-settings__head"><h1>{t("Notifications")}</h1><p>{t("Choose what your Bots tell you about. Each notification says what happened, so you know before you open it.")}</p></div>
 <NotifyKinds />
 <section className="notification-device"><div className="notification-device__head"><span className="notification-device__icon">{enabled?<BellRing size={23}/>:<Bell size={23}/>}</span><div><strong>{enabled?t("Enabled on this device"):t("Enable on this device")}</strong><p>{t("Each phone and browser needs its own permission.")}</p></div></div>
 {support.needsInstall&&<p className="notification-help">{t("On iPhone: open Fino in Safari → Share → Add to Home Screen. Open the Fino icon, then tap Enable notifications.")}</p>}
 {!support.supported&&!support.needsInstall&&<p className="notification-help">{t("This browser does not support background push. Open Fino in Safari, Chrome, Edge or Firefox. Your alerts still appear below.")}</p>}
 <p className="notification-help">{t("Tell a bot “Notify me when…” and describe what matters. If you haven’t chosen a topic, the bot will ask. You can change or stop alerts in the same conversation.")}</p><div className="notification-actions">{enabled?<><button className="btn btn--primary" disabled={busy} onClick={()=>void run(async()=>{await pushRequest('/test','POST',{endpoint});setMessage(t("Test queued. Watch for a Fino notification on this device."));})}>{t("Send test notification")}</button><button className="btn btn--secondary" disabled={busy} onClick={()=>void run(async()=>{await disableDevicePush();})}>{t("Disable on this device")}</button></>:<button className="btn btn--primary" disabled={busy||!support.supported||support.needsInstall} onClick={()=>void run(async()=>{setMessage(t("Choose Allow in your browser’s notification permission prompt."));await enableDevicePush();setMessage(t("Notifications are enabled on this device."));})}>{busy?'Connecting…':t("Enable notifications")}</button>}</div>
 {enabled&&<div className="notification-preferences"><label><input type="checkbox" checked={!!device?.previews} disabled={busy} onChange={e=>preference('previews',e.target.checked)}/><span>{t("Show message content")}<small>{t("Read the message directly in the notification, including on your lock screen. Your device may shorten long text.")}</small></span></label></div>}
 {error&&<p role="alert" className="notification-error">{error}</p>}{message&&<p role="status">{message}</p>}</section>
 <section className="notification-history-section"><div className="notification-history__head"><h2><Bell size={18}/>{t("Recent alerts")}<span className="notification-count">{items.length}</span></h2><button type="button" className="link-btn" disabled={busy||!items.some(i=>!i.readAt)} onClick={()=>void run(async()=>{await pushRequest('/notifications/read','POST',{});})}><Check size={14}/> {t("Mark all read")}</button></div>
 {!items.length?<div className="notification-empty"><span><Bell size={26}/></span><h3>{t("You’re all caught up")}</h3><p>{t("Alerts you request from your bots will appear here.")}</p></div>:<div className="notification-history">{items.map(item=><button type="button" className={`notification-item${item.readAt?'':' is-unread'}`} key={item.id} onClick={()=>void run(()=>open(item))}><span className="notification-item__icon"><Bell size={17}/></span><span className="notification-item__content"><strong dir="auto">{alertTitle(item.title)}</strong><p dir="auto">{t(item.body)}</p><time dateTime={new Date(item.createdAt).toISOString()}>{new Date(item.createdAt).toLocaleString(lang === 'ar' ? 'ar' : lang === 'nl' ? 'nl-NL' : 'en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</time></span>{item.botId&&<ExternalLink size={14}/>}</button>)}</div>}</section></>;
}
export function NotificationBell(){
 const [unread,setUnread]=useState(0);
 useEffect(()=>{const refresh=()=>void pushRequest<{unread:number}>('/notifications').then(r=>setUnread(r.unread)).catch(()=>{});refresh();const listener=(e:Event)=>{if((e as CustomEvent).detail?.type==='notifications')refresh();};window.addEventListener('grokbot:event',listener);return()=>window.removeEventListener('grokbot:event',listener);},[]);
 return <button type="button" className="icon-btn icon-btn--bordered notification-bell" title={t("Notifications")} aria-label={`Notifications${unread?`, ${unread} unread`:''}`} onClick={()=>useConfigUI.getState().openAppSettings('notifications')}><Bell size={18}/>{unread>0&&<span>{unread>99?'99+':unread}</span>}</button>;
}

/** Alert titles are stored in English by the server; show them in the reader's language. */
function alertTitle(title: string) {
  const attention = /^(.+) needs your attention$/.exec(title);
  if (attention) return t('{name} needs your attention', { name: attention[1] });
  const update = /^New update from (.+)$/.exec(title);
  if (update) return t('New update from {name}', { name: update[1] });
  return t(title);
}

type Kind = 'approvals' | 'important' | 'finished' | 'routines';
const KINDS: { id: Kind; title: string; sub: string }[] = [
  { id: 'approvals', title: 'Needs your OK', sub: 'A Bot is waiting for your approval before it goes on.' },
  { id: 'important', title: 'Important emails and urgent things', sub: 'An email that needs you, a deadline, a bill due, a problem that blocks work.' },
  { id: 'finished', title: 'Finished work', sub: 'A job that took a while is done, with what came out of it.' },
  { id: 'routines', title: 'Routine results', sub: 'What each routine came back with, every time it runs.' },
];
/** Which kinds of notifications go out; alerts you asked for ("notify me when…") always do. */
function NotifyKinds() {
  const [prefs, setPrefs] = useState<Record<string, boolean> | null>(null);
  useEffect(() => { void pushRequest<{ prefs: Record<string, boolean> }>('/prefs').then((r) => setPrefs(r.prefs)).catch(() => setPrefs(null)); }, []);
  const set = (id: Kind, on: boolean) => {
    setPrefs((p) => ({ ...(p ?? {}), [id]: on }));
    void pushRequest<{ prefs: Record<string, boolean> }>('/prefs', 'PUT', { prefs: { [id]: on } }).then((r) => setPrefs(r.prefs)).catch(() => {});
  };
  if (!prefs) return null;
  return (
    <section className="notify-kinds" aria-label={t('What to notify you about')}>
      <h2>{t('What to notify you about')}</h2>
      {KINDS.map((k) => (
        <label key={k.id} className="notify-kind">
          <span><b>{t(k.title)}</b><small>{t(k.sub)}</small></span>
          <input type="checkbox" role="switch" checked={!!prefs[k.id]} onChange={(e) => set(k.id, e.target.checked)} />
        </label>
      ))}
      <p className="notification-help">{t('Alerts you ask for (“notify me when…”) always come.')}</p>
    </section>
  );
}
