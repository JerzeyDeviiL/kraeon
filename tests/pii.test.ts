import { describe, expect, it } from 'vitest';
import { detectPiiBoxes, findPii } from '../src/shared/pii.js';

const types = (text: string) => findPii(text).map((m) => m.type);

describe('pii detectors', () => {
  it('detects emails', () => {
    expect(types('Contact ada.byron@example.com today')).toContain('email');
  });
  it('detects Luhn-valid cards and rejects invalid ones', () => {
    expect(types('card 4111 1111 1111 1111')).toContain('card');
    expect(types('card 4111-1111-1111-1111')).toContain('card');
    expect(types('card 4111 1111 1111 1112')).not.toContain('card');
  });
  it('detects US SSN', () => {
    expect(types('SSN 123-45-6789')).toContain('ssn');
  });
  it('detects IPv4, rejects invalid octets', () => {
    expect(types('server at 192.168.1.10')).toContain('ipv4');
    expect(types('version 999.888.777.666')).not.toContain('ipv4');
  });
  it('detects IBAN', () => {
    expect(types('IBAN GB29 NWBK 6016 1331 9268 19')).toContain('iban');
  });
  it('detects known secret prefixes and high-entropy tokens', () => {
    expect(types('key sk-abc123XYZdef456ghi789')).toContain('secret');
    expect(types('token ghp_abcdefghijklmnopqrstuvwxyz0123')).toContain('secret');
    expect(types('aws AKIAIOSFODNN7EXAMPLE')).toContain('secret');
    expect(types('tok 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c')).toContain('secret');
  });
  it('detects phone numbers, rejects short/garbage', () => {
    expect(types('call +1 (415) 555-0132')).toContain('phone');
    expect(types('order 12345')).not.toContain('phone');
  });
  it('does not flag ordinary prose', () => {
    expect(findPii('Click the Save button, then open Settings.')).toEqual([]);
  });
});

describe('detectPiiBoxes', () => {
  const imgW = 1000;
  const imgH = 500;
  it('maps detected text to normalized word boxes', () => {
    const words = [
      { text: 'Email:', bbox: { x0: 100, y0: 100, x1: 160, y1: 120 } },
      { text: 'ada@example.com', bbox: { x0: 170, y0: 100, x1: 330, y1: 120 } },
      { text: 'Card:', bbox: { x0: 100, y0: 200, x1: 150, y1: 220 } },
      { text: '4111', bbox: { x0: 160, y0: 200, x1: 210, y1: 220 } },
      { text: '1111', bbox: { x0: 215, y0: 200, x1: 265, y1: 220 } },
      { text: '1111', bbox: { x0: 270, y0: 200, x1: 320, y1: 220 } },
      { text: '1111', bbox: { x0: 325, y0: 200, x1: 375, y1: 220 } },
    ];
    const boxes = detectPiiBoxes(words, imgW, imgH);
    const email = boxes.find((b) => b.type === 'email');
    expect(email?.rect.x).toBeCloseTo(0.17, 2);
    expect(email?.rect.w).toBeCloseTo(0.16, 2);
    const card = boxes.find((b) => b.type === 'card');
    expect(card).toBeTruthy();
    expect(card!.rect.x).toBeCloseTo(0.16, 2);
    expect(card!.rect.x + card!.rect.w).toBeCloseTo(0.375, 2);
  });
  it('returns [] for empty input', () => {
    expect(detectPiiBoxes([], imgW, imgH)).toEqual([]);
  });
});
