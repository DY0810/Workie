import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { reconcileWait } from './leases.ts';
import { cleanLine, cleanText, PROFILE_FIELD_METADATA } from './profile.ts';
import { AnswerValueSchema } from './question-protocol.ts';
import { LEASE_MS } from './worker-protocol.ts';

describe('text an applicant never meant to type', () => {
  it('drops controls, bidi overrides, zero-width spaces and broken surrogates, and joins a one-line value', () => {
    expect(cleanLine('‮Dong​\nYeop\u0000')).toBe('Dong Yeop');
    expect(cleanText('line one\nline\ttwo⁦')).toBe('line one\nline\ttwo');
    expect(cleanText('\uD800x﻿')).toBe('x');
    // Composed form, and ZWJ kept: some scripts and emoji need it.
    expect(cleanText('é \u{1F469}‍\u{1F4BB}')).toBe('é \u{1F469}‍\u{1F4BB}');
    expect(AnswerValueSchema.parse({ type: 'text', value: 'ok​‮' })).toEqual({ type: 'text', value: 'ok' });
    // The profile still describes itself for the form (a transform there would have thrown).
    expect(JSON.stringify(PROFILE_FIELD_METADATA)).toContain('"maxLength":300');
  });
});

describe('reconcileWait', () => {
  // Given the submission's own start: an application that waited days on answers and was submitted a minute ago is fresh.
  it('re-checks a fresh unconfirmed submission within a lease, and a weeks-old one at most every 6 hours', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    expect(reconcileWait(now, now)).toBe(LEASE_MS);
    expect(reconcileWait(now, now - 60_000)).toBe(LEASE_MS);
    expect(reconcileWait(now, null)).toBe(LEASE_MS);
    expect(reconcileWait(now, now - 4 * 60 * 60_000)).toBe(60 * 60_000);
    expect(reconcileWait(now, now - 21 * 24 * 60 * 60_000)).toBe(6 * 60 * 60_000);
  });
});
