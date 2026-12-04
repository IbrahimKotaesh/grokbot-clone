// The watcher: repeats join one incident, severity rises with how often and how widely it happens, the owner's phone
// gets one alert (not one per failure), runaway sessions and phantom computer hours fix themselves, and a session
// that can't continue is restarted.
//   DB_PATH=:memory: node --env-file=.env tests/watchdog.mjs
import assert from 'node:assert/strict';
process.env.OWNER_EMAIL = 'owner@example.com';
process.env.PUBLIC_SIGNUP = '1';
const { db, now } = await import('../server/dist/db.js');
await import('../server/dist/routes.js');
const w = await import('../server/dist/watchdog.js');

db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('usr_owner', 'owner@example.com', 'O', Date.now());
for (const [id, name] of [['bot_kamel', 'Kamel'], ['bot_lina', 'Lina'], ['bot_sara', 'Sara']])
  db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run(id, 'usr_owner', name, Date.now(), Date.now());
const alerts = () => db.prepare("SELECT body FROM notification_events WHERE user_id='usr_owner' AND event_key LIKE 'watch:%'").all().map((r) => r.body);

// Same failure with different numbers and ids → one incident.
assert.equal(w.fingerprint('turn', 'Timeout after 30s for call_abc123'), w.fingerprint('turn', 'Timeout after 45s for call_xyz789'));
w.turnFailed('usr_owner', 'bot_kamel', 'claude', 'Something went wrong: Orgo POST /computers/1/start: 502 Bad Gateway');
let inc = db.prepare('SELECT * FROM incidents').all();
assert.equal(inc.length, 1);
assert.equal(inc[0].severity, 'medium');
assert.equal(alerts().length, 0, 'a single failure does not wake the owner');

// Three in half an hour → high, one alert. More of the same → no second alert.
w.turnFailed('usr_owner', 'bot_kamel', 'claude', 'Orgo POST /computers/2/start: 502 Bad Gateway');
w.turnFailed('usr_owner', 'bot_kamel', 'claude', 'Orgo POST /computers/3/start: 502 Bad Gateway');
inc = db.prepare('SELECT * FROM incidents').get();
assert.equal(inc.count, 3);
assert.equal(inc.severity, 'high');
assert.equal(alerts().length, 1);
assert.match(alerts()[0], /Kamel: Orgo POST/);
w.turnFailed('usr_owner', 'bot_kamel', 'claude', 'Orgo POST /computers/4/start: 502 Bad Gateway');
assert.equal(alerts().length, 1, 'no alert spam');

// It spreads to three Bots → critical, and the owner hears again because it got worse.
for (const b of ['bot_lina', 'bot_sara']) w.turnFailed('usr_owner', b, 'claude', 'Orgo POST /computers/5/start: 502 Bad Gateway');
inc = db.prepare('SELECT * FROM incidents').get();
assert.equal(inc.severity, 'critical');
assert.equal(JSON.parse(inc.bot_ids).length, 3);
assert.equal(alerts().length, 2);
assert.match(alerts()[1], /Critical/);

// A session that can't continue is restarted by itself.
db.prepare('INSERT INTO claude_sessions(bot_id,generation,session_id) VALUES (?,?,?)').run('bot_lina', 1, 'old');
w.turnFailed('usr_owner', 'bot_lina', 'claude', 'No conversation found with session ID: 1234');
assert.equal(db.prepare("SELECT COUNT(*) n FROM claude_sessions WHERE bot_id='bot_lina'").get().n, 0);
assert.equal(db.prepare("SELECT status FROM incidents WHERE title LIKE 'No conversation%'").get().status, 'fixed');

// Runaway history: over the cap the next message starts fresh; under it nothing happens.
db.prepare('INSERT INTO claude_sessions(bot_id,generation,session_id) VALUES (?,?,?)').run('bot_kamel', 1, 'big');
assert.equal(w.checkContext('usr_owner', 'bot_kamel', 'claude', 90_000), false);
assert.equal(db.prepare("SELECT COUNT(*) n FROM claude_sessions WHERE bot_id='bot_kamel'").get().n, 1);
assert.equal(w.checkContext('usr_owner', 'bot_kamel', 'claude', 700_000), true);
assert.equal(db.prepare("SELECT COUNT(*) n FROM claude_sessions WHERE bot_id='bot_kamel'").get().n, 0);
assert.match(db.prepare("SELECT title FROM incidents WHERE area='tokens'").get().title, /Kamel was sending 700k tokens/);
w.checkContext('usr_owner', 'bot_lina', 'claude', 400_000);
assert.equal(db.prepare("SELECT COUNT(*) n FROM incidents WHERE area='tokens'").get().n, 2, 'each Bot has its own incident');

// Computer time still counting while the computer is off → closed at the moment it stopped.
const off = now() - 40 * 60_000;
db.prepare("INSERT INTO computers(user_id,status,updated_at) VALUES ('usr_owner','stopped',?)").run(off);
db.prepare('INSERT INTO computer_usage(user_id,started_at) VALUES (?,?)').run('usr_owner', off - 20 * 60_000);
await w.sweep();
assert.equal(db.prepare("SELECT ended_at FROM computer_usage WHERE user_id='usr_owner'").get().ended_at, off);
assert.equal(db.prepare("SELECT status FROM incidents WHERE area='computer'").get().status, 'fixed');

// A failing tool, three times in an hour, is one grouped incident.
for (let i = 0; i < 3; i++) db.prepare("INSERT INTO rows(bot_id,generation,seq,updated_seq,kind,body,created_at) VALUES ('bot_sara',1,?,?, 'tool-call', ?, ?)").run(100 + i, 100 + i, JSON.stringify({ type: 'tool-call', name: 'send_email', status: 'error', summary: 'Gmail: 401 unauthorized' }), now());
await w.sweep();
const tool = db.prepare("SELECT * FROM incidents WHERE area='tool'").get();
assert.equal(tool.count, 3);
assert.match(tool.title, /send_email/);
await w.sweep();
assert.equal(db.prepare("SELECT count FROM incidents WHERE area='tool'").get().count, 3, 'the same failures are not counted twice');
console.log('PASS: grouping, severity, one alert per incident, fresh sessions, phantom hours, tool failures');
process.exit(0);
