// A long Bot reply becomes a Word file attached to the same message; the chat keeps its opening and a note.
// Short replies stay as they are.   DB_PATH=:memory: node --env-file=.env tests/long-replies.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { db } = await import('../server/dist/db.js');
await import('../server/dist/routes.js');
const { appendRow, getRow } = await import('../server/dist/store.js');
await import('../server/dist/long-messages.js');
db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u', 'u@example.com', 'U', Date.now());
db.prepare("INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES ('b','u','Faisal',?,?)").run(Date.now(), Date.now());
const wait = () => new Promise((r) => setTimeout(r, 30));

// Short: untouched.
const short = appendRow('b', 'message', { type: 'message', role: 'assistant', text: 'تمام، جاهز.', streaming: false });
await wait();
assert.equal(getRow('b', short.seq).body.files, undefined);

// Long Arabic script with headings, bullets and bold.
const para = 'بهالحلقة رح نحكي عن قصة الاقتصاد السعودي وكيف تغيّر خلال عشر سنين، وشو يعني هالشي للناس العاديين. ';
const script = `# سكريبت ستايل الدحيح: الدوري السعودي\n\n${para.repeat(4)}\n\n## المشهد الأول\n\n- **الافتتاحية:** ${para}\n- ${para}\n\n${para.repeat(30)}`;
const long = appendRow('b', 'message', { type: 'message', role: 'assistant', text: script, streaming: false });
await wait();
const after = getRow('b', long.seq).body;
assert.equal(after.files?.length, 1, 'a Word file is attached');
assert.match(after.files[0].name, /\.docx$/);
assert.ok(after.text.length < 800, `the chat keeps a short opening (${after.text.length} chars)`);
assert.match(after.text, /النص الكامل بالملف المرفق/);
assert.ok(!after.text.startsWith('#'), 'the title is the file name, not the opening');

// The file is a real Word document with the whole text, right to left.
const blob = db.prepare('SELECT data, mime FROM message_files WHERE id=?').get(after.files[0].id);
assert.equal(blob.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
const file = path.join(os.tmpdir(), `long-reply-${Date.now()}.docx`);
fs.writeFileSync(file, Buffer.from(blob.data));
const xml = execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(z.read("word/document.xml").decode())', file]).toString();
fs.unlinkSync(file);
assert.match(xml, /<w:pStyle w:val="Heading1"\/>/, 'the title is a heading');
assert.match(xml, /<w:bidi\/>/, 'Arabic runs right to left');
assert.match(xml, /<w:b\/>/, 'bold stays bold');
assert.ok(xml.includes('المشهد الأول') && (xml.match(/قصة الاقتصاد السعودي/g) ?? []).length >= 30, 'the whole text is in the file');
console.log('PASS: long replies become a Word file (headings, bold, right to left) with a short opening in the chat; short ones stay');
process.exit(0);
