import { describe, expect, it } from 'vitest';
import { BrowserApprovals } from '../../src/http/browser-approvals.js';

describe('browser approvals', () => {
  it('requires an explicit browser decision and binds it to one exact write', () => {
    const approvals = new BrowserApprovals();
    const request = approvals.start('binding', 'Queue build 7?');
    expect(approvals.consume(request.id, 'binding')).toBe('pending');
    expect(approvals.decide(request.id, true)).toBe(false);
    expect(approvals.decide(request.secret, true)).toBe(true);
    expect(approvals.consume(request.id, 'different')).toBe('invalid');
    expect(approvals.consume(request.id, 'binding')).toBe('approved');
    expect(approvals.consume(request.id, 'binding')).toBe('invalid');
  });

  it('honours decline and expires unanswered requests', () => {
    let now = 0;
    const approvals = new BrowserApprovals(() => now);
    const request = approvals.start('binding', 'Deploy?');
    expect(approvals.decide(request.secret, false)).toBe(true);
    expect(approvals.decide(request.secret, true)).toBe(false);
    expect(approvals.consume(request.id, 'binding')).toBe('declined');
    const pending = approvals.start('binding', 'Deploy?');
    now += 600_001;
    expect(approvals.decide(pending.secret, true)).toBe(false);
    expect(approvals.consume(pending.id, 'binding')).toBe('invalid');
  });
});
