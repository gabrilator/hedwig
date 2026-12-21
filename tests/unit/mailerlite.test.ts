import { describe, expect, it } from 'vitest';
import { looksLikeBot } from '../../src/lib/server/mailerlite';

describe('names that look made by a bot', () => {
  it.each(['tEWbCRjQBAwbRttgZjq', 'GGhJOFTcLLmYJzZOLqwf', '* * * FREE MONEY: https://example.com/ * * *', 'visit www.example.com'])('%s', (n) => expect(looksLikeBot(n)).toBe(true));
  it.each(['Ana', 'Ana María Pérez-Ruiz', 'CHRISTOPHERSMITHSON', 'JohnPaulGeorgeRingo', 'cheesepizzalover22', 'Вікторія', '최민준', 'averyveryverylongname', ''])('not %s', (n) => expect(looksLikeBot(n)).toBe(false));
});
