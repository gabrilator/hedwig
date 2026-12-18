import { describe, expect, it } from 'vitest';
import { htmlToText, looksLikeHtml, textToEditorHtml } from '../../src/lib/server/render';
import { sanitizeBody } from '../../src/lib/server/sanitize';
import { buildStepMail } from '../../src/lib/server/sender';
import { buildLeadDocs, parseExcel } from '../../src/lib/server/csv';
import * as XLSX from 'xlsx';
import { ObjectId } from 'mongodb';

process.env.ORIGIN ||= 'http://localhost:5180';

describe('html bodies', () => {
  it('detects, converts and flattens', () => {
    expect(looksLikeHtml('<p>hola</p>')).toBe(true);
    expect(looksLikeHtml('hola\n\nadios')).toBe(false);
    expect(textToEditorHtml('a\nb\n\nc')).toBe('<p>a<br>b</p><p>c</p>');
    expect(htmlToText('<p>Hola <b>{{firstName}}</b></p><p>Mira <a href="https://x.es/v">el vídeo</a>.</p><ul><li>uno</li><li>dos</li></ul>'))
      .toBe('Hola {{firstName}}\n\nMira el vídeo (https://x.es/v).\n\n• uno\n• dos');
  });
  it('sanitizes to the email-safe subset', () => {
    const out = sanitizeBody('<p onclick="x()">hi <script>alert(1)</script><a href="javascript:evil()" target="_blank">l</a> <img src=x> <b>b</b></p>');
    expect(out).toBe('<p>hi <a>l</a>  <b>b</b></p>');
  });
  it('renders variables escaped in HTML and raw in text', () => {
    const campaign: any = { steps: [{ subject: 'Hola {{companyName}}', body: '<p>Hola <b>{{firstName|equipo}}</b> de {{companyName}}</p>', delayDays: 0 }], unsubscribeLine: 'Baja', openTracking: false };
    const b = buildStepMail(campaign, 0, { vars: { companyName: 'Empresa <A&B>' }, email: 'x@y.es' }, null);
    expect(b.html).toContain('Hola <b>equipo</b> de Empresa &lt;A&amp;B&gt;');
    expect(b.text).toContain('Hola equipo de Empresa <A&B>');
    expect(b.text).toMatch(/\n\nBaja \(https?:\/\/.+\/u\/preview\)$/);
    expect(b.html).toMatch(/<a href="https?:\/\/[^"]+\/u\/preview" style="color:#888">Baja<\/a><\/p>/);
    expect(b.missing).toEqual([]);
  });
});

describe('excel + column mapping', () => {
  it('reads the first sheet with a header row and keeps only chosen columns', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Company', 'Contact Person', 'Email', 'Phone'], ['Empresa X', 'Dña. Ana Ruiz', 'a@x.es', '600'], ['Empresa Y', '', 'B@Y.ES', '601'], ['', '', 'not-an-email', '']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Hoja1');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const parsed = parseExcel(buf);
    expect(parsed.headers).toEqual(['Company', 'Contact Person', 'Email', 'Phone']);
    expect(parsed.rows).toHaveLength(3);
    const campaign: any = { _id: new ObjectId(), space: 'user:x' };
    const { docs, stats } = buildLeadDocs(campaign, parsed.rows, { emailColumn: 'Email', columns: [{ header: 'Company', variable: 'org' }, { header: 'Contact Person', variable: 'contactPerson' }] }, new Set());
    expect(stats.invalid).toBe(1);
    expect(docs).toHaveLength(2);
    expect(docs[0].email).toBe('a@x.es');
    expect(docs[0].vars).toEqual({ org: 'Empresa X', contactPerson: 'Dña. Ana Ruiz', email: 'a@x.es', firstName: 'Ana' });
    expect(docs[1].vars.phone).toBeUndefined();
    expect(docs[1].email).toBe('b@y.es');
  });
});

describe('unsubscribe', async () => {
  const { unsubscribeHeaders } = await import('../../src/lib/server/sender');
  it('puts nothing visible in the email when the line is empty, and adds the List-Unsubscribe headers only when the campaign turns them on', () => {
    const campaign: any = { steps: [{ subject: 'Hi', body: 'Hello', delayDays: 0 }], unsubscribeLine: '', openTracking: false };
    const send = { tokens: { open: 'o', unsub: 'tok123' } };
    const b = buildStepMail(campaign, 0, { vars: {}, email: 'x@y.es' }, send);
    expect(b.text).toBe('Hello');
    expect(b.html).not.toContain('/u/');
    expect(b.headers).toBeUndefined(); // missing = off, as on every campaign made before the setting existed
    expect(buildStepMail({ ...campaign, unsubscribeHeader: false }, 0, { vars: {}, email: 'x@y.es' }, send).headers).toBeUndefined();
    const on = buildStepMail({ ...campaign, unsubscribeHeader: true }, 0, { vars: {}, email: 'x@y.es' }, send);
    expect(on.headers).toEqual(unsubscribeHeaders('tok123'));
    expect(on.headers!['List-Unsubscribe']).toMatch(/^<https?:\/\/.+\/u\/tok123>$/);
    expect(on.headers!['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(buildStepMail({ ...campaign, unsubscribeHeader: true }, 0, { vars: {}, email: 'x@y.es' }, null).headers).toBeUndefined();
  });
  it('starts new campaigns with the header off', async () => {
    const { newCampaign } = await import('../../src/lib/server/campaigns');
    expect(newCampaign('user:x', new ObjectId(), 'C', 'me@example.com', 'Europe/Lisbon').unsubscribeHeader).toBe(false);
  });
  it('links the words in [brackets] to the person\'s own unsubscribe page, in plain and HTML bodies alike', async () => {
    const { DEFAULT_UNSUBSCRIBE_LINE } = await import('../../src/lib/server/campaigns');
    expect(DEFAULT_UNSUBSCRIBE_LINE).toBe("Don't want these emails? [Unsubscribe here]");
    for (const body of ['Hello', '<p>Hello</p>']) {
      const campaign: any = { steps: [{ subject: 'Hi', body, delayDays: 0 }], unsubscribeLine: 'No more? [Stop <here>] thanks', openTracking: false };
      const b = buildStepMail(campaign, 0, { vars: {}, email: 'x@y.es' }, { tokens: { open: 'o', unsub: 'tok9' } });
      expect(b.html).toMatch(/>No more\? <a href="https?:\/\/[^"]+\/u\/tok9" style="color:#888">Stop &lt;here&gt;<\/a> thanks<\/p>/);
      expect(b.text).toMatch(/^Hello\n\nNo more\? Stop <here> \(https?:\/\/\S+\/u\/tok9\) thanks$/);
      expect(b.html.match(/\/u\/tok9/g)).toHaveLength(1);
    }
  });
});
