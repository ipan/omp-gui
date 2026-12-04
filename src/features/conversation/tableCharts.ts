type Quantity = { value: number; unit: string };
type Cell = { text: string; quantity: Quantity | null };
type Axis = { min: number; max: number; ticks: number[] };

const SVG = 'http://www.w3.org/2000/svg';
const NUMBER = /^([$€£¥]?)\s*([+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%|ns|µs|μs|ms|s|min|h|B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)?$/;
const IDENTIFIER = /^(?:#|id|ids|index|row|rank|no\.?|number|version|year|port|pid|code|issue|pr|line|offset)$/i;
const SUMMARY = /^(?:total|grand total|subtotal|sum|average|avg|mean|median)\s*:?$/i;
const tickNumber = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 });

function readCell(cell: HTMLTableCellElement): Cell {
  const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
  // Linked numbers name their targets (issue IDs, for example), not quantities.
  const match = cell.querySelector('a') ? null : NUMBER.exec(text.replace(/−/g, '-'));
  if (!match || (match[1] && match[3])) return { text, quantity: null };
  const value = Number(match[2].replace(/,/g, ''));
  return { text, quantity: Number.isFinite(value) ? { value: value === 0 ? 0 : value, unit: match[1] || match[3] || '' } : null };
}

function axisFor(values: readonly Quantity[]): Axis | null {
  let min = 0, max = 0;
  for (const { value } of values) { min = Math.min(min, value); max = Math.max(max, value); }
  if (min === max) max = 1; // All zero: retain the zero baseline without inventing bars.
  const rough = (max - min) / 5;
  if (!Number.isFinite(rough) || rough <= 0) return null;
  const power = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / power;
  const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
  if (!Number.isFinite(step) || step <= 0) return null;
  min = Math.floor(min / step) * step;
  max = Math.ceil(max / step) * step;
  if (!Number.isFinite(max - min) || max <= min) return null;
  const count = Math.round((max - min) / step);
  if (count < 1 || count > 10) return null;
  const ticks = Array.from({ length: count + 1 }, (_, index) => {
    const value = min + index * step;
    return Math.abs(value) < step / 1000 ? 0 : value;
  });
  return { min, max, ticks };
}

function tickLabel(value: number, unit: string): string {
  const magnitude = Math.abs(value);
  const number = magnitude >= 1e6 || (magnitude > 0 && magnitude < 0.001) ? value.toExponential(2) : tickNumber.format(value);
  return '$€£¥'.includes(unit) && unit ? `${unit}${number}` : `${number}${unit ? ` ${unit}` : ''}`;
}

type SvgTag = 'svg' | 'g' | 'title' | 'desc' | 'text' | 'rect' | 'line';
function element(document: Document, tag: SvgTag, attributes: Record<string, string | number>, text?: string): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}

function figure(document: Document, title: string, labels: readonly string[], cells: readonly Cell[], quantities: readonly Quantity[], summaries: readonly string[]): HTMLElement | null {
  const axis = axisFor(quantities);
  if (!axis) return null;
  const width = 800, left = 280, right = 60, top = 18, rowHeight = 32;
  const bottom = top + labels.length * rowHeight;
  const x = (value: number) => left + ((value - axis.min) / (axis.max - axis.min)) * (width - left - right);
  const chart = document.createElement('figure');
  chart.className = 'table-chart';
  const caption = document.createElement('figcaption');
  caption.textContent = title;
  chart.append(caption);
  const svg = element(document, 'svg', { viewBox: `0 0 ${width} ${bottom + 34}`, width, height: bottom + 34, role: 'img', 'aria-label': title });
  svg.append(element(document, 'title', {}, title));
  svg.append(element(document, 'desc', {}, 'Horizontal bar chart. Exact values and other columns are preserved in the preceding table.'));
  for (const tick of axis.ticks) {
    svg.append(element(document, 'line', { x1: x(tick), x2: x(tick), y1: top, y2: bottom, stroke: 'var(--border)' }));
    svg.append(element(document, 'text', { x: x(tick), y: bottom + 22, 'text-anchor': 'middle', 'font-size': 12, fill: 'var(--muted)' }, tickLabel(tick, quantities[0].unit)));
  }
  svg.append(element(document, 'line', { x1: x(0), x2: x(0), y1: top, y2: bottom, stroke: 'var(--muted)' }));
  for (let index = 0; index < labels.length; index++) {
    const y = top + index * rowHeight, value = quantities[index].value;
    const label = labels[index].length > 38 ? `${labels[index].slice(0, 37)}…` : labels[index];
    const valueLabel = cells[index].text.length > 24 ? `${cells[index].text.slice(0, 23)}…` : cells[index].text;
    const row = element(document, 'g', {});
    row.append(element(document, 'title', {}, `${labels[index]}: ${cells[index].text}`));
    row.append(element(document, 'text', { x: left - 12, y: y + 21, 'text-anchor': 'end', 'font-size': 13, fill: 'var(--fg, currentColor)' }, label));
    row.append(element(document, 'rect', { class: 'chart-bar', x: Math.min(x(0), x(value)), y: y + 5, width: Math.abs(x(value) - x(0)), height: 22, rx: 3, fill: 'var(--accent)' }));
    const end = x(value) + (value < 0 ? -7 : 7);
    row.append(element(document, 'text', { x: Math.max(left + 4, Math.min(width - 4, end)), y: y + 21, 'text-anchor': value < 0 && end > left + 4 ? 'end' : 'start', 'font-size': 12, fill: 'var(--muted)' }, valueLabel));
    svg.append(row);
  }
  chart.append(svg);
  if (summaries.length) {
    const totals = document.createElement('div');
    totals.className = 'table-chart-totals';
    totals.textContent = summaries.join(' · ');
    chart.append(totals);
  }
  return chart;
}

function chartsFor(document: Document, table: HTMLTableElement): HTMLElement[] {
  const header = table.tHead?.rows[0];
  const body = Array.from(table.tBodies).flatMap(section => Array.from(section.rows));
  // Preserve the table alone when it is too large or structurally ambiguous.
  if (!header || header.cells.length < 2 || header.cells.length > 12 || body.length < 2 || body.length > 100) return [];
  const headers = Array.from(header.cells, cell => (cell.textContent ?? '').trim());
  if ([header, ...body].some(row => row.cells.length !== headers.length || Array.from(row.cells).some(cell => cell.colSpan !== 1 || cell.rowSpan !== 1))) return [];
  const rows = body.map(row => Array.from(row.cells, readCell));
  const label = headers.findIndex((name, column) => !IDENTIFIER.test(name) && rows.every(row => row[column].text) && rows.some(row => row[column].quantity === null));
  if (label < 0) return [];
  const data = rows.filter(row => !SUMMARY.test(row[label].text));
  const totals = rows.filter(row => SUMMARY.test(row[label].text));
  if (data.length < 2) return [];
  const charts: HTMLElement[] = [];
  for (let column = 0; column < headers.length; column++) {
    if (column === label || IDENTIFIER.test(headers[column])) continue;
    const cells = data.map(row => row[column]);
    const quantities = cells.map(cell => cell.quantity);
    if (!quantities.every((value): value is Quantity => value !== null) || quantities.some(value => value.unit !== quantities[0].unit)) continue;
    const summaries = totals.filter(row => row[column].quantity?.unit === quantities[0].unit).map(row => `${row[label].text}: ${row[column].text}`);
    const chart = figure(document, `${headers[column] || 'Value'} by ${headers[label] || 'category'}`, data.map(row => row[label].text), cells, quantities, summaries);
    if (chart) charts.push(chart);
  }
  return charts;
}

/** Input and output are sanitized by the Markdown renderer. SVG uses only fixed primitives and textContent, never model-supplied markup or URLs. */
export function appendTableCharts(html: string): string {
  if (!html.includes('data-auto-chart')) return html;
  const document = new DOMParser().parseFromString(html, 'text/html');
  for (const table of document.querySelectorAll<HTMLTableElement>('table[data-auto-chart]')) {
    table.removeAttribute('data-auto-chart');
    let after: Element = table;
    for (const chart of chartsFor(document, table)) { after.after(chart); after = chart; }
  }
  return document.body.innerHTML;
}
