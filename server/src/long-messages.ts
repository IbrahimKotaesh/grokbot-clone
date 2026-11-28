import { crc32 } from 'node:zlib';
import { db, now } from './db.js';
import { newId } from './lib/ids.js';
import { emitBot, getRow, onFinishedReply, updateRow } from './store.js';
import type { MessageBody } from './types.js';

/**
 * Long replies go into a Word file instead of the chat (Ibrahim, 2026-11-28: a huge message in the chat is hard to
 * read and once froze the app). When a Bot's finished reply is longer than LONG_REPLY, its full text becomes a .docx
 * attached to the same message, and the chat keeps a short opening with a note. The Bot's own history keeps the
 * full text, so it can still refer to it. The Bots are also told to do this themselves (prompt.ts).
 */
export const LONG_REPLY = 3500;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ARABIC = /[֐-ࣿ]/;

/** **bold** spans become bold runs; the rest is plain. */
function runs(text: string, rtl: boolean): string {
  const rPr = (bold: boolean) => (bold || rtl ? `<w:rPr>${bold ? '<w:b/>' : ''}${rtl ? '<w:rtl/>' : ''}</w:rPr>` : '');
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part) => {
    const bold = /^\*\*[^*]+\*\*$/.test(part);
    const t = (bold ? part.slice(2, -2) : part).replace(/`/g, '');
    return `<w:r>${rPr(bold)}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
  }).join('');
}

/** The reply's Markdown as Word paragraphs: headings, bullets, numbered lines and plain text, right to left for Arabic. */
function documentXml(markdown: string): string {
  const paras: string[] = [];
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) continue;
    if (!line.trim()) { paras.push('<w:p/>'); continue; }
    const rtl = ARABIC.test(line);
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const style = h ? `Heading${h[1].length}` : bullet ? 'ListBullet' : '';
    const text = h ? h[2] : bullet ? `• ${bullet[1]}` : line.replace(/^>\s?/, '');
    const pPr = style || rtl ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${rtl ? '<w:bidi/><w:jc w:val="right"/>' : ''}</w:pPr>` : '';
    paras.push(`<w:p>${pPr}${runs(text.replace(/^#+\s*/, ''), rtl)}</w:p>`);
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1300" w:left="1300"/></w:sectPr></w:body></w:document>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Arial"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="200" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="25"/><w:szCs w:val="25"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:start="360"/></w:pPr></w:style></w:styles>`;
const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

/** A zip with stored (uncompressed) entries: all a .docx needs, no library. */
function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8'), crc = crc32(f.data) >>> 0, size = f.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(size, 18); local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
    c.writeUInt32LE(0, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + size;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

export function markdownToDocx(markdown: string): Buffer {
  return zip([
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES) },
    { name: '_rels/.rels', data: Buffer.from(RELS) },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(DOC_RELS) },
    { name: 'word/styles.xml', data: Buffer.from(STYLES) },
    { name: 'word/document.xml', data: Buffer.from(documentXml(markdown)) },
  ]);
}

/** A file name from the reply's first heading or line. */
function titleOf(text: string): string {
  const first = text.split('\n').map((l) => l.replace(/^#+\s*|\*\*/g, '').trim()).find((l) => l.length > 2) ?? 'Reply';
  return first.replace(/[^\w\- ؀-ۿ]/g, '').trim().slice(0, 60).replace(/\s+/g, '-') || 'Reply';
}

/** The chat keeps the reply's opening (its first paragraphs, up to ~500 characters) and a pointer to the file. */
function opening(text: string): string {
  let out = '';
  for (const para of text.split(/\n{2,}/)) {
    if (/^\s*#/.test(para) && !out) continue; // a title is the file's name already
    if ((out + para).length > 500) break;
    out += (out ? '\n\n' : '') + para.trim();
  }
  return out || text.slice(0, 400).trimEnd() + '…';
}

export function convertLongReply(botId: string, seq: number) {
  const row = getRow(botId, seq);
  const b = row?.body as MessageBody | undefined;
  if (!row || !b || b.type !== 'message' || b.role !== 'assistant' || b.streaming || b.files?.length || (b.text ?? '').length <= LONG_REPLY) return;
  const bot = db.prepare('SELECT user_id FROM bots WHERE id=?').get(botId) as { user_id: string } | undefined;
  if (!bot) return;
  const text = b.text;
  const data = markdownToDocx(text);
  const id = newId('file'), name = `${titleOf(text)}.docx`;
  db.prepare('INSERT INTO message_files VALUES (?,?,?,?,?,?,?)').run(id, bot.user_id, botId, name, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data, now());
  const note = ARABIC.test(text) ? 'النص الكامل بالملف المرفق.' : 'The full text is in the attached file.';
  updateRow(botId, seq, { ...b, text: `${opening(text)}\n\n${note}`, files: [{ id, name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: data.length, url: `/api/bots/${botId}/attachments/${id}` }] });
  emitBot(botId);
}

onFinishedReply((botId, seq, text) => { if (text.length > LONG_REPLY) setImmediate(() => { try { convertLongReply(botId, seq); } catch (e) { console.warn('[long-reply] could not make the file:', (e as Error).message); } }); });
