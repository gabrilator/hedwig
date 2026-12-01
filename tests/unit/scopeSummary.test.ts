import { describe, expect, it } from 'vitest';
import { scopeSummary } from '../../src/lib/server/mcpAuth';

describe('what a connection may do, in short', () => {
  it('one line per area it can reach, levels in plain words', () => {
    expect(scopeSummary(['campaigns:read', 'campaigns:write', 'campaigns:send', 'research:read', 'inbox:read', 'inbox:send', 'offline_access'])).toEqual([
      { area: 'Campaigns', can: 'read, edit, launch' },
      { area: 'Lists', can: 'read' },
      { area: 'Inbox', can: 'read, send replies' }
    ]);
  });
  it('an area with no permission is left out; staying signed in is not listed', () => {
    expect(scopeSummary(['offline_access'])).toEqual([]);
    expect(scopeSummary([])).toEqual([]);
  });
});
