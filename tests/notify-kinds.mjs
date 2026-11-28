// Notification kinds the owner picks: approvals, important things and finished work are on by default, routine
// results off; titles say what it is in the owner's language; alerts they asked for always go out.
//   DB_PATH=:memory: node --env-file=.env tests/notify-kinds.mjs
import assert from 'node:assert/strict';
const { db } = await import('../server/dist/db.js');
await import('../server/dist/routes.js');
const n = await import('../server/dist/notifications.js');
const { appendRow } = await import('../server/dist/store.js');
db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u', 'u@example.com', 'U', Date.now());
db.prepare("INSERT INTO bots(id,user_id,name,is_primary,created_at,updated_at) VALUES ('badr','u','بدر',1,?,?)").run(Date.now(), Date.now());
db.prepare("INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES ('kamel','u','كامل',?,?)").run(Date.now(), Date.now());
appendRow('badr', 'message', { type: 'message', role: 'user', text: 'هلا بدر، شو عندي اليوم؟' });
const title = (id) => db.prepare('SELECT title FROM notification_events WHERE id=?').get(id)?.title;

assert.deepEqual(n.notifyPrefs('u'), { approvals: true, important: true, finished: true, routines: false, replies: false });
const imp = n.publishBotNotification('u', 'kamel', 'إيميل من البنك: لازم تدفع القسط قبل الجمعة.', 'k1', 'important');
assert.equal(title(imp), 'كامل · مهم', 'a clear title in Arabic');
assert.equal(title(n.publishBotNotification('u', 'kamel', 'يشغّل كود Python', 'k2', 'approvals')), 'كامل بدّو موافقتك');
assert.equal(title(n.publishBotNotification('u', 'kamel', 'خلّصت ملخص الإيميلات.', 'k3', 'finished')), 'كامل · خلّص');
assert.equal(n.publishBotNotification('u', 'kamel', 'أخبار الصبح جاهزة.', 'k4', 'routines'), null, 'routine results are off by default');
assert.ok(n.publishBotNotification('u', 'kamel', 'وصل إيميل من أحمد متل ما طلبت.', 'k5', 'requested'), 'alerts the owner asked for always go out');

// The owner switches finished work off and routines on.
db.prepare('UPDATE users SET notify_prefs=? WHERE id=?').run(JSON.stringify({ finished: false, routines: true }), 'u');
assert.equal(n.publishBotNotification('u', 'kamel', 'خلّصت.', 'k6', 'finished'), null);
assert.ok(n.publishBotNotification('u', 'kamel', 'أخبار المسا جاهزة.', 'k7', 'routines'));
console.log('PASS: notification kinds on/off as chosen, clear Arabic titles, asked-for alerts always go out');
process.exit(0);
