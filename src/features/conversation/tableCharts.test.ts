import { expect, it } from 'vitest';
import { appendTableCharts } from './tableCharts';

function render(rows: string, headers = '<th>Category</th><th>Value</th>'): Document {
  return new DOMParser().parseFromString(appendTableCharts(`<table data-auto-chart><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table>`), 'text/html');
}

it('keeps missing or prose values out of the scale instead of treating them as zero', () => {
  for (const value of ['', '—', 'N/A', '22 files pending', '12 → 15']) {
    const document = render(`<tr><td>A</td><td>12</td></tr><tr><td>B</td><td>${value}</td></tr>`);
    expect(document.querySelector('figure')).toBeNull();
    expect(document.querySelectorAll('tbody tr')).toHaveLength(2);
  }
});

it('preserves signs and uses one shared zero baseline for negative and positive bars', () => {
  const document = render('<tr><td>Loss</td><td>-2</td></tr><tr><td>Gain</td><td>3</td></tr>');
  const bars = [...document.querySelectorAll('rect.chart-bar')];
  expect(bars).toHaveLength(2);
  const [negative, positive] = bars.map(bar => ({ x: Number(bar.getAttribute('x')), width: Number(bar.getAttribute('width')) }));
  expect(negative.width).toBeGreaterThan(0);
  expect(positive.width).toBeGreaterThan(negative.width);
  expect(negative.x + negative.width).toBeCloseTo(positive.x);
});

it('renders zero values without inventing nonzero bars or invalid coordinates', () => {
  const document = render('<tr><td>A</td><td>0</td></tr><tr><td>B</td><td>0</td></tr>');
  const bars = [...document.querySelectorAll('rect.chart-bar')];
  expect(bars).toHaveLength(2);
  expect(bars.every(bar => Number(bar.getAttribute('width')) === 0 && Number.isFinite(Number(bar.getAttribute('x'))))).toBe(true);
  expect(document.querySelector('svg')?.textContent).not.toMatch(/NaN|Infinity/);
});

it('uses separate axes for different measures and refuses mixed units within one measure', () => {
  const document = render('<tr><td>A</td><td>$1,200.50</td><td>20%</td></tr><tr><td>B</td><td>$600</td><td>40%</td></tr>', '<th>Category</th><th>Cost</th><th>Share</th>');
  expect(document.querySelectorAll('figure')).toHaveLength(2);
  expect([...document.querySelectorAll('figcaption')].map(caption => caption.textContent)).toEqual(['Cost by Category', 'Share by Category']);
  const mixed = render('<tr><td>A</td><td>500 ms</td></tr><tr><td>B</td><td>1 s</td></tr>');
  expect(mixed.querySelector('figure')).toBeNull();
});

it('does not plot row identifiers or linked issue numbers as measurements', () => {
  const document = render('<tr><td>A</td><td>101</td><td><a href="/issues/1">1</a></td><td>22</td></tr><tr><td>B</td><td>102</td><td><a href="/issues/2">2</a></td><td>16</td></tr>', '<th>Name</th><th>ID</th><th>Issue</th><th>Files</th>');
  expect(document.querySelectorAll('figure')).toHaveLength(1);
  expect(document.querySelector('figcaption')?.textContent).toBe('Files by Name');
  expect(document.querySelectorAll('rect.chart-bar')).toHaveLength(2);
});

it('adds category labels as literal SVG text, never as markup or executable attributes', () => {
  const document = render('<tr><td>&lt;img src=x onerror=alert(1)&gt;</td><td>22</td></tr><tr><td>A &amp; B</td><td>16</td></tr>');
  const chart = document.querySelector('figure')!;
  expect(chart.querySelector('img,script,image,foreignObject,a')).toBeNull();
  expect([...chart.querySelectorAll('*')].flatMap(node => [...node.attributes]).some(attribute => /^on/i.test(attribute.name))).toBe(false);
  expect(chart.textContent).toContain('<img src=x onerror=alert(1)>');
  expect(chart.textContent).toContain('A & B');
});

it('leaves oversized tables intact rather than silently truncating the chart data', () => {
  const rows = Array.from({ length: 101 }, (_, index) => `<tr><td>Category ${index}</td><td>${index}</td></tr>`).join('');
  const document = render(rows);
  expect(document.querySelector('figure')).toBeNull();
  expect(document.querySelectorAll('tbody tr')).toHaveLength(101);
});
