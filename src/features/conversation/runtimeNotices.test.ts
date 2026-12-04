import { expect, it } from 'vitest';
import { groupRuntimeNotices } from './runtimeNotices';
import { initialConversation, reduceConversation, type Notice } from './state';

it('coalesces nonadjacent repeats and shows the latest occurrence first with its receipt time', () => {
  const notices: Notice[] = [
    { id: 'first', kind: 'info', source: 'scheduler', text: 'Waiting', receivedAt: 1000 },
    { id: 'other', kind: 'warning', source: 'session', text: 'Journal changed', receivedAt: 2000 },
    { id: 'latest', kind: 'info', source: 'scheduler', text: 'Waiting', receivedAt: 3000 },
  ];
  const grouped = groupRuntimeNotices(notices);
  expect(grouped.map(group => [group.notice.id, group.count])).toEqual([['latest', 2], ['other', 1]]);
  expect(grouped[0].notice.receivedAt).toBe(3000);
  expect(notices.map(notice => notice.id)).toEqual(['first', 'other', 'latest']);
});

it('keeps severities, sources, and different required action URLs distinct', () => {
  const notices: Notice[] = [
    { id: 'info', kind: 'info', source: 'one', text: 'Check account' },
    { id: 'warning', kind: 'warning', source: 'one', text: 'Check account' },
    { id: 'source', kind: 'info', source: 'two', text: 'Check account' },
    { id: 'link-one', kind: 'info', source: 'one', text: 'Check account', url: 'https://one.example' },
    { id: 'link-two', kind: 'info', source: 'one', text: 'Check account', url: 'https://two.example' },
  ];
  const grouped = groupRuntimeNotices(notices);
  expect(grouped).toHaveLength(5);
  expect(grouped.filter(group => group.notice.url).map(group => group.notice.url)).toEqual(['https://two.example', 'https://one.example']);
  expect(grouped.every(group => group.count === 1)).toBe(true);
});

it('counts only retained events and clears them on a different-session connection', () => {
  let state = initialConversation(2);
  for (let sequence = 1; sequence <= 40; sequence++) state = reduceConversation(state, { generation: 2, sequence, type: 'backend', payload: { type: 'notice', level: 'info', source: 'scheduler', message: 'Waiting' } });
  expect(state.notices).toHaveLength(30);
  const groups = groupRuntimeNotices(state.notices);
  expect(groups).toHaveLength(1);
  expect(groups[0].count).toBe(30);
  const next = reduceConversation(state, { generation: 3, sequence: 1, type: 'connection', payload: { phase: 'connecting' } });
  expect(groupRuntimeNotices(next.notices)).toEqual([]);
});
