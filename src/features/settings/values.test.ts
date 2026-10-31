import { describe, expect, it } from 'vitest';
import { parseSettingValue, settingKind } from './values';
describe('runtime-described settings', () => {
  it('parses actual boolean and numeric values instead of saving strings', () => {
    expect(parseSettingValue('boolean', 'false')).toBe(false);
    expect(parseSettingValue('number', '2.5')).toBe(2.5);
    expect(() => parseSettingValue('number', 'not a number')).toThrow();
  });
  it('keeps strings literal and validates complex JSON', () => {
    expect(parseSettingValue('string', 'false')).toBe('false');
    expect(parseSettingValue({ type: 'array' }, '[1,2]')).toEqual([1, 2]);
    expect(() => parseSettingValue({ type: 'object' }, '[]')).toThrow();
  });
  it('recognizes a runtime enum without assuming every type has choices', () => {
    expect(settingKind({ type: 'string', enum: ['a', 'b'] })).toBe('enum');
    expect(() => parseSettingValue({ type: 'string', enum: ['a', 'b'] }, 'c')).toThrow();
  });
});
