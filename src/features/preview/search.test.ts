// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findPdfTextMatches, highlightPdfText } from './search';

describe('PDF text search', () => {
  it('finds nonoverlapping occurrences case insensitively, including across text runs', () => {
    expect(findPdfTextMatches(['An OMP', 'GUI omp', 'guide'], 'omp gui')).toEqual([3, 11]);
    expect(findPdfTextMatches(['aaaa'], 'aa')).toEqual([0, 2]);
    expect(findPdfTextMatches(['anything'], '  ')).toEqual([]);
  });
  it('highlights a cross-run phrase and the selected occurrence without changing selectable text', () => {
    const first = document.createElement('span'); first.textContent = 'An OMP';
    const second = document.createElement('span'); second.textContent = 'GUI omp';
    const third = document.createElement('span'); third.textContent = 'guide';
    highlightPdfText([first, second, third], ['An OMP','GUI omp','guide'], 'omp gui', 11);
    expect(first.textContent).toBe('An OMP'); expect(second.textContent).toBe('GUI omp'); expect(third.textContent).toBe('guide');
    expect(first.querySelector('mark')?.textContent).toBe('OMP');
    expect(second.querySelector('mark')?.textContent).toBe('GUI');
    expect(second.querySelector('mark[data-active]')?.textContent).toBe('omp');
    expect(third.querySelector('mark[data-active]')?.textContent).toBe('gui');
  });
});
