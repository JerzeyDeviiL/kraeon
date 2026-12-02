// Rule-based sensitive-data detectors (no AI). Two layers:
//   findPii(text)         — raw text scanning, returns matches with types
//   detectPiiBoxes(words) — maps OCR word boxes to normalized blur regions
// Detectors: email, phone, credit card (Luhn), US SSN, IPv4, IBAN,
// high-entropy/known-prefix secret tokens.

export type PiiType =
  | 'email'
  | 'phone'
  | 'card'
  | 'ssn'
  | 'ipv4'
  | 'iban'
  | 'secret';

export interface PiiMatch {
  type: PiiType;
  text: string;
  index: number;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<!\d)(?:\+?\d[\d\s().-]{7,}\d)(?!\d)/g;
const CARD = /(?<![\d])[13-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}(?![\d])/g;
const SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}\b/g;
const SECRET_PREFIX = /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b/g;
const LONG_TOKEN = /\b[A-Za-z0-9+/=_-]{24,}\b/g;

function luhn(digits: string): boolean {
  const d = digits.replace(/\D/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Shannon entropy of a string (bits/char). */
function entropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of freq.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function collect(
  out: PiiMatch[],
  type: PiiType,
  re: RegExp,
  text: string,
  filter?: (m: string) => boolean,
): void {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!filter || filter(m[0])) {
      out.push({ type, text: m[0], index: m.index });
    }
  }
}

export function findPii(text: string): PiiMatch[] {
  const out: PiiMatch[] = [];
  collect(out, 'email', EMAIL, text);
  collect(out, 'card', CARD, text, (m) => luhn(m));
  collect(out, 'ssn', SSN, text);
  collect(out, 'ipv4', IPV4, text);
  collect(out, 'iban', IBAN, text, (m) => m.replace(/\s/g, '').length >= 15);
  collect(out, 'secret', SECRET_PREFIX, text);
  // long high-entropy tokens; exclude matches already covered and plain words
  const covered = (i: number, len: number) =>
    out.some((p) => i >= p.index && i + len <= p.index + p.text.length);
  collect(out, 'secret', LONG_TOKEN, text, (m) => {
    const i = text.indexOf(m);
    if (/^[a-z]+$/.test(m) || /^[A-Z]+$/.test(m)) return false; // plain words
    return entropy(m) > 3.6 && !covered(i, m.length);
  });
  collect(out, 'phone', PHONE, text, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return false;
    // exclude things already flagged as card/ssn/ip
    const i = text.indexOf(m);
    return !covered(i, m.length);
  });
  return out;
}

// ---------- OCR word-box mapping ----------

export interface OcrWord {
  text: string;
  /** box in image pixels */
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface PiiBox {
  type: PiiType;
  text: string;
  /** normalized 0..1 rect relative to the image */
  rect: { x: number; y: number; w: number; h: number };
}

/**
 * Group OCR words into lines, run detectors per line, and map each match back
 * to the union of the covered word boxes (normalized 0..1 of the image).
 */
export function detectPiiBoxes(words: OcrWord[], imgW: number, imgH: number): PiiBox[] {
  if (imgW <= 0 || imgH <= 0 || words.length === 0) return [];
  // group words into lines by vertical overlap
  const sorted = [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const lines: OcrWord[][] = [];
  for (const w of sorted) {
    const last = lines[lines.length - 1];
    const midY = (w.bbox.y0 + w.bbox.y1) / 2;
    if (
      last &&
      last.some((o) => Math.abs((o.bbox.y0 + o.bbox.y1) / 2 - midY) < (w.bbox.y1 - w.bbox.y0) * 0.7)
    ) {
      last.push(w);
    } else {
      lines.push([w]);
    }
  }
  const boxes: PiiBox[] = [];
  for (const line of lines) {
    const text = line.map((w) => w.text).join(' ');
    // char offset where each word starts in the joined line text
    let pos = 0;
    const spans = line.map((w) => {
      const s = pos;
      pos += w.text.length + 1;
      return { w, s, e: s + w.text.length };
    });
    for (const m of findPii(text)) {
      const hit = spans.filter((sp) => sp.s < m.index + m.text.length && sp.e > m.index);
      if (hit.length === 0) continue;
      const x0 = Math.min(...hit.map((sp) => sp.w.bbox.x0));
      const y0 = Math.min(...hit.map((sp) => sp.w.bbox.y0));
      const x1 = Math.max(...hit.map((sp) => sp.w.bbox.x1));
      const y1 = Math.max(...hit.map((sp) => sp.w.bbox.y1));
      boxes.push({
        type: m.type,
        text: m.text,
        rect: {
          x: x0 / imgW,
          y: y0 / imgH,
          w: (x1 - x0) / imgW,
          h: (y1 - y0) / imgH,
        },
      });
    }
  }
  return boxes;
}

/** Flatten a tesseract.js recognize() result (blocks→paragraphs→lines→words)
 * into a flat word list. Accepts the loosely-typed Page shape so this stays
 * usable in both the renderer and node tests. */
export function wordsFromPage(data: unknown): OcrWord[] {
  const page = data as {
    blocks?: {
      paragraphs?: { lines?: { words?: OcrWord[] }[] }[];
    }[];
  };
  const out: OcrWord[] = [];
  for (const b of page.blocks ?? [])
    for (const p of b.paragraphs ?? [])
      for (const l of p.lines ?? [])
        for (const w of l.words ?? [])
          if (w.text?.trim()) out.push({ text: w.text.trim(), bbox: w.bbox });
  return out;
}
