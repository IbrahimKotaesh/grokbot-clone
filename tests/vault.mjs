// The Vault: logins are bound to their site, never listed with their password, two-step codes are computed, CSV
// exports from password managers import, a Bot only sees the logins it may use, and the secure form in a chat
// keeps a login for that Bot only (or in the Vault when the owner ticks it).
//   DB_PATH=:memory: node --env-file=.env tests/vault.mjs
import assert from 'node:assert/strict';
// A throwaway key, so the test never writes a key file next to an in-memory database (the repo folder).
process.env.CREDENTIALS_KEY = 'ab'.repeat(32);
const { db } = await import('../server/dist/db.js');
await import('../server/dist/routes.js');
const v = await import('../server/dist/vault.js');
const { toolMap } = await import('../server/dist/agent/tools.js');
const { listRows } = await import('../server/dist/store.js');

// Sites
assert.equal(v.siteOf('https://www.facebook.com/login?x=1'), 'facebook.com');
assert.equal(v.siteOf('accounts.google.co.uk'), 'google.co.uk');
assert.equal(v.siteOf('m.instagram.com'), 'instagram.com');
assert.equal(v.siteOf('javascript:alert(1)'), null);
assert.equal(v.siteOf('not a site'), null);
assert.ok(v.hostMatches('www.facebook.com', 'facebook.com') && v.hostMatches('facebook.com', 'facebook.com'));
assert.ok(!v.hostMatches('facebook.com.evil.io', 'facebook.com') && !v.hostMatches('notfacebook.com', 'facebook.com'), 'lookalike sites never match');

// Two-step codes: RFC 6238 test vector (SHA1, 8 digits, t=59s) and a plain base32 key.
assert.equal(v.totpNow('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8', 59_000), '94287082');
assert.match(v.totpNow('JBSWY3DPEHPK3PXP'), /^\d{6}$/);
assert.throws(() => v.totpNow('hello!'));

db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u', 'u@example.com', 'U', Date.now());
for (const [id, name] of [['badr', 'Badr'], ['lina', 'Lina']]) db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run(id, 'u', name, Date.now(), Date.now());

// Adding and listing: the password never comes back out, not even encrypted.
const fb = v.addLogin('u', { url: 'https://www.facebook.com', username: 'ib@example.com', password: 'S3cret-pass!', totp: 'JBSWY3DPEHPK3PXP' });
assert.equal(fb.site, 'facebook.com');
assert.equal(fb.hasCode, true);
const listed = JSON.stringify(v.listLogins('u'));
assert.ok(!listed.includes('S3cret-pass!') && !listed.includes('JBSWY3DP') && !listed.includes('secret'), 'no password or key in the list');
assert.ok(!JSON.stringify(db.prepare('SELECT secret FROM vault_items').all()).includes('S3cret-pass!'), 'stored encrypted');
assert.throws(() => v.addLogin('u', { url: 'facebook.com', password: '' }), /password/);
assert.throws(() => v.addLogin('u', { url: 'https://x.com', password: 'p', totp: 'nope!' }), /authenticator/);

// A login limited to Lina: Badr doesn't see it.
v.addLogin('u', { url: 'instagram.com', username: 'lina.page', password: 'insta-pw', botIds: ['lina'] });
const ctx = (botId) => ({ userId: 'u', botId });
const badrList = (await toolMap.get('list_logins').impl({}, ctx('badr'))).output;
const linaList = (await toolMap.get('list_logins').impl({}, ctx('lina'))).output;
assert.ok(badrList.includes('facebook.com') && !badrList.includes('instagram.com'));
assert.ok(linaList.includes('instagram.com') && linaList.includes('two-step codes fill themselves'));
assert.ok(!badrList.includes('S3cret') && !linaList.includes('insta-pw'));
await assert.rejects(toolMap.get('sign_in').impl({ site: 'instagram.com' }, ctx('badr')), /ask_for_login/, 'no login for Badr → it is told to use the secure form');

// CSV rows from different password managers.
const r = v.importLogins('u', [
  { Title: 'GitHub', Url: 'https://github.com/login', Username: 'ib', Password: 'gh-pw', OTPAuth: 'otpauth://totp/GitHub?secret=JBSWY3DPEHPK3PXP' }, // 1Password / Safari
  { name: 'Amazon', url: 'https://www.amazon.com/', username: 'ib@example.com', password: 'amz-pw', note: '' },          // Chrome
  { name: 'Bank', login_uri: 'https://bank.example.nl', login_username: 'ib', login_password: 'bank-pw', login_totp: '' }, // Bitwarden
  { url: 'http://old.example.com', username: 'x', password: 'y' },  // not https: skipped
  { url: 'https://github.com', username: 'ib', password: 'again' }, // already there: skipped
]);
assert.deepEqual(r, { added: 3, skipped: 2 });
assert.ok(v.listLogins('u').find((i) => i.site === 'github.com').hasCode);

// The secure form in a chat: only for that Bot and only for a day, unless the owner keeps it in the Vault.
await toolMap.get('ask_for_login').impl({ site: 'https://www.linkedin.com/login', reason: 'To post the job ad' }, ctx('badr'));
const card = listRows('badr', { limit: 5 }).find((x) => x.body.type === 'card' && x.body.card === 'login');
assert.equal(card.body.site, 'linkedin.com');
v.addLoginFromForm('u', 'badr', 'linkedin.com', { username: 'ib', password: 'li-pw', save: false });
assert.ok(!v.listLogins('u').some((i) => i.site === 'linkedin.com'), 'a chat-only login is not in the Vault list');
assert.ok((await toolMap.get('list_logins').impl({}, ctx('badr'))).output.includes('linkedin.com — ib · for this chat only'));
assert.ok(!(await toolMap.get('list_logins').impl({}, ctx('lina'))).output.includes('linkedin.com'), 'other Bots do not get it');
console.log('PASS: site-bound logins, never listed with passwords, codes, CSV import, per-Bot access, secure chat form');
process.exit(0);
