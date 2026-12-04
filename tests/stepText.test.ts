import { describe, expect, it } from 'vitest';
import { stepTitle } from '../src/shared/stepText.js';
import type { CaptureEvent } from '../src/shared/types.js';

const base: CaptureEvent = {
  type: 'click',
  x: 100,
  y: 100,
  vw: 1280,
  vh: 800,
  dpr: 1,
  ts: '2026-11-30T00:00:00Z',
};

describe('stepTitle', () => {
  it('Click "Label"', () => {
    expect(stepTitle({ ...base, label: 'Save changes' })).toBe('Click "Save changes"');
  });
  it('Click with role hint', () => {
    expect(stepTitle({ ...base, label: 'Save', role: 'button' })).toBe('Click button "Save"');
    expect(stepTitle({ ...base, label: 'Docs', tag: 'a' })).toBe('Click link "Docs"');
    expect(stepTitle({ ...base, label: 'Profile', role: 'tab' })).toBe('Click tab "Profile"');
    expect(stepTitle({ ...base, label: 'Agree', role: 'checkbox' })).toBe(
      'Click checkbox "Agree"',
    );
    expect(stepTitle({ ...base, label: 'Export', role: 'menuitem' })).toBe(
      'Click menu item "Export"',
    );
  });
  it('Type "value" into "Field"', () => {
    expect(
      stepTitle({ ...base, type: 'input', label: 'Email', value: 'ada@x.dev' }),
    ).toBe('Type "ada@x.dev" into "Email"');
  });
  it('sensitive input omits the value', () => {
    expect(
      stepTitle({ ...base, type: 'input', label: 'Password', value: 'secret', sensitive: true }),
    ).toBe('Type into "Password"');
  });
  it('Select "Option" from "Field"', () => {
    expect(
      stepTitle({ ...base, type: 'select', label: 'Country', value: 'Canada' }),
    ).toBe('Select "Canada" from "Country"');
  });
  it('Press Enter / key combos', () => {
    expect(stepTitle({ ...base, type: 'key', value: 'Enter' })).toBe('Press Enter');
    expect(stepTitle({ ...base, type: 'key', value: 'Ctrl+S' })).toBe('Press Ctrl+S');
  });
  it('Navigate to "Page title"', () => {
    expect(
      stepTitle({ ...base, type: 'navigate', pageTitle: 'Dashboard — Acme' }),
    ).toBe('Navigate to "Dashboard — Acme"');
  });
  it('desktop click/type use window title', () => {
    expect(
      stepTitle({ ...base, type: 'click', windowTitle: 'Report.xlsx - Excel' }),
    ).toBe('Click in "Report.xlsx - Excel"');
    expect(
      stepTitle({ ...base, type: 'input', windowTitle: 'Notepad', value: 'hello' }),
    ).toBe('Type text in "Notepad"');
  });
  it('desktop click prefers the element name over the window title', () => {
    expect(
      stepTitle({ ...base, windowTitle: 'Kraeon', label: 'Heading', role: 'button' }),
    ).toBe('Click button "Heading"');
    expect(stepTitle({ ...base, windowTitle: 'Notepad', label: 'Search', role: 'field' })).toBe(
      'Click field "Search"',
    );
    expect(stepTitle({ ...base, windowTitle: 'Notepad', label: '' })).toBe('Click in "Notepad"');
    expect(stepTitle({ ...base })).toBe('Click');
  });
  it('truncates long labels and collapses whitespace', () => {
    const long = 'a'.repeat(80);
    const t = stepTitle({ ...base, label: long });
    expect(t.length).toBeLessThan(70);
    expect(stepTitle({ ...base, label: 'Save\n\n   changes' })).toBe('Click "Save changes"');
  });
});
