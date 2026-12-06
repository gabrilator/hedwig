import { describe, expect, it } from 'vitest';
import { decodeSource, describeSource, encodeSource, nextSource, sourceOf, tracksSource } from '../../src/lib/server/source';
import { fillTemplate } from '../../src/lib/server/emailTemplates';

const own = ['app.example.com'];
const at = new Date('2026-11-01T10:00:00Z');

describe('sign-up source', () => {
  it('names a source by utm_source (or ?ref=), else the referring site, else direct', () => {
    expect(sourceOf(new URL('https://app.example.com/?utm_source=LinkedIn&utm_medium=social&utm_campaign=launch'), 'https://www.linkedin.com/', own, at))
      .toMatchObject({ label: 'linkedin', utmMedium: 'social', utmCampaign: 'launch', referrer: 'linkedin.com', landing: '/' });
    expect(sourceOf(new URL('https://app.example.com/signup?ref=newsletter'), null, own, at).label).toBe('newsletter');
    expect(sourceOf(new URL('https://app.example.com/blog/x'), 'https://www.google.com/', own, at)).toMatchObject({ label: 'google.com', landing: '/blog/x' });
    expect(sourceOf(new URL('https://app.example.com/'), 'https://app.example.com/blog', own, at).label).toBe('direct');
    expect(sourceOf(new URL('https://app.example.com/'), 'not a url', own, at).label).toBe('direct');
  });

  it('keeps the first visit, lets a real source replace direct or an older source, and keeps the first page', () => {
    const first = sourceOf(new URL('https://app.example.com/blog/a'), null, own, at);
    expect(nextSource(null, first)).toEqual(first);
    const later = new Date('2026-11-03T10:00:00Z');
    expect(nextSource(first, sourceOf(new URL('https://app.example.com/'), null, own, later))).toBeNull();
    const g = nextSource(first, sourceOf(new URL('https://app.example.com/'), 'https://google.com/', own, later))!;
    expect(g).toMatchObject({ label: 'google.com', landing: '/', firstLanding: '/blog/a', firstSeenAt: at.toISOString() });
    expect(nextSource(g, sourceOf(new URL('https://app.example.com/signup'), 'https://google.com/', own, later))).toBeNull();
  });

  it('round-trips through the cookie and refuses a tampered or oversized one', () => {
    const s = sourceOf(new URL('https://app.example.com/?ref=podcast'), null, own, at);
    expect(decodeSource(encodeSource(s))).toEqual(s);
    expect(decodeSource('garbage')).toBeNull();
    expect(decodeSource(Buffer.from(JSON.stringify({ label: 1 })).toString('base64url'))).toBeNull();
    expect(decodeSource('a'.repeat(4000))).toBeNull();
    const evil = decodeSource(Buffer.from(JSON.stringify({ label: '<script>x', landing: '/' })).toString('base64url'));
    expect(evil?.label).toBe('scriptx');
  });

  it('only records signed-out page views, not files, tracking or machine endpoints', () => {
    expect(tracksSource('GET', '/', 'text/html,application/xhtml+xml')).toBe(true);
    expect(tracksSource('GET', '/blog/how-to', 'text/html')).toBe(true);
    expect(tracksSource('POST', '/signup', 'text/html')).toBe(false);
    expect(tracksSource('GET', '/t/o/abc.gif', 'image/*')).toBe(false);
    expect(tracksSource('GET', '/media/0123.png', 'text/html')).toBe(false);
    expect(tracksSource('GET', '/sitemap.xml', 'text/html')).toBe(false);
    expect(tracksSource('GET', '/mcp', 'text/html')).toBe(false);
  });

  it('describes a source in one line', () => {
    expect(describeSource(null)).toContain('before sources were recorded');
    expect(describeSource({ label: 'newsletter', utmMedium: 'email', utmCampaign: 'spring', landing: '/', firstLanding: '/', firstSeenAt: '', seenAt: '' })).toBe('newsletter / email (spring), landed on /');
  });
});

describe('email templates', () => {
  it('fills known placeholders and leaves unknown ones visible', () => {
    expect(fillTemplate('Hi {{name}}, {{ email }} {{nope}}', { name: 'Ana', email: 'ana@example.com' })).toBe('Hi Ana, ana@example.com {{nope}}');
  });
  it('gives firstName from name: its first word, or "there"', () => {
    expect(fillTemplate('Hi {{firstName}}', { name: 'Ana María Ruiz' })).toBe('Hi Ana');
    expect(fillTemplate('Hi {{firstName}}', { name: '' })).toBe('Hi there');
    expect(fillTemplate('Hi {{firstName}}', { name: 'Ana', firstName: 'Annie' })).toBe('Hi Annie');
    expect(fillTemplate('Hi {{firstName}}', {})).toBe('Hi {{firstName}}');
  });
});

describe('Umami tags', () => {
  it('loads the recorder next to the script only when UMAMI_RECORDER is on, and nothing without a website id', async () => {
    const { umamiTag, umamiRecorderUrl } = await import('../../src/lib/server/env');
    const keep = { id: process.env.UMAMI_WEBSITE_ID, src: process.env.UMAMI_SCRIPT_URL, rec: process.env.UMAMI_RECORDER };
    try {
      process.env.UMAMI_WEBSITE_ID = '00000000-0000-4000-8000-000000000000';
      process.env.UMAMI_SCRIPT_URL = 'https://stats.example.com/script.js';
      delete process.env.UMAMI_RECORDER;
      expect(umamiRecorderUrl()).toBeNull();
      expect(umamiTag()).toBe('<script defer src="https://stats.example.com/script.js" data-website-id="00000000-0000-4000-8000-000000000000"></script>');
      process.env.UMAMI_RECORDER = '1';
      expect(umamiRecorderUrl()).toBe('https://stats.example.com/recorder.js');
      expect(umamiTag()).toContain('<script defer src="https://stats.example.com/recorder.js" data-website-id="00000000-0000-4000-8000-000000000000"></script>');
      process.env.UMAMI_SCRIPT_URL = 'http://stats.example.com/script.js';
      expect(umamiTag()).toContain('https://cloud.umami.is/script.js');
      delete process.env.UMAMI_WEBSITE_ID;
      expect(umamiTag()).toBe('');
      expect(umamiRecorderUrl()).toBeNull();
    } finally {
      for (const [k, v] of [['UMAMI_WEBSITE_ID', keep.id], ['UMAMI_SCRIPT_URL', keep.src], ['UMAMI_RECORDER', keep.rec]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});
