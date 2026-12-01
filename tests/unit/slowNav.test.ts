import { describe, expect, it } from 'vitest';
import { breakdown } from '../../src/lib/ui/slowNav';
import { slowNavCause } from '../../src/lib/server/system';

describe('slow page change breakdown', () => {
  it('splits a data request into the browser queue, the server, and the download', () => {
    const b = breakdown({ startTime: 1000, requestStart: 21000, responseStart: 21300, responseEnd: 21310, nextHopProtocol: 'h2', transferSize: 900, serverTiming: [{ name: 'app', duration: 120 }] });
    expect(b).toEqual({ queue: 20000, server: 300, app: 120, download: 10, protocol: 'h2', bytes: 900 });
    expect(slowNavCause({ total: 20400, ...b })).toBe('waiting in the browser before sending');
  });

  it('names the server when its own work is the bulk of it', () => {
    expect(slowNavCause({ total: 9000, queue: 5, server: 8800, app: 8700, download: 20 })).toBe('the server working');
  });

  it('names the network when the server answered fast but the reply took long to arrive', () => {
    expect(slowNavCause({ total: 9000, queue: 5, server: 8800, app: 100, download: 20 })).toBe('the network');
  });

  it('a preloaded page has no request timing to split', () => {
    expect(breakdown(undefined)).toMatchObject({ queue: null, server: null });
    expect(slowNavCause({ total: 3000, queue: null, server: null, app: null, download: null })).toMatch(/no data request timing/);
  });
});
