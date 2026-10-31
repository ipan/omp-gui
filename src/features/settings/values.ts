import { record } from '../conversation/normalize';
export const enumValues = (type: unknown): unknown[] | null => { const r = record(type); return Array.isArray(r.enum) ? r.enum : Array.isArray(r.values) ? r.values : Array.isArray(type) ? type : null; };
export function settingKind(type: unknown): string {
  if (enumValues(type)) return 'enum';
  const r = record(type), name = typeof type === 'string' ? type : typeof r.type === 'string' ? r.type : typeof r.kind === 'string' ? r.kind : '';
  return name.toLowerCase();
}
export function parseSettingValue(type: unknown, text: string): unknown {
  const kind = settingKind(type);
  if (kind === 'enum') { const choices = enumValues(type)!; const match = choices.find(v => String(v) === text); if (match === undefined) throw new Error('Choose a supported value'); return match; }
  if (kind === 'boolean' || kind === 'bool') { if (text !== 'true' && text !== 'false') throw new Error('Enter true or false'); return text === 'true'; }
  if (kind === 'number' || kind === 'integer') { const value = Number(text); if (!text.trim() || !Number.isFinite(value) || (kind === 'integer' && !Number.isInteger(value))) throw new Error(`Enter a valid ${kind}`); return value; }
  if (kind === 'string') return text;
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Enter valid JSON for this setting'); }
  if (kind === 'array' && !Array.isArray(value)) throw new Error('Enter a JSON array');
  if (kind === 'object' && (value === null || Array.isArray(value) || typeof value !== 'object')) throw new Error('Enter a JSON object');
  return value;
}
