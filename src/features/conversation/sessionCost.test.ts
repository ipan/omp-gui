import { expect, it } from 'vitest';
import { getSessionCost } from './sessionCost';

const stats = {
  sessionId: 'session-one',
  userMessages: 1,
  assistantMessages: 1,
  toolCalls: 0,
  toolResults: 0,
  totalMessages: 2,
  tokens: { input: 10, output: 20, reasoning: 0, cacheRead: 30, cacheWrite: 40, total: 100 },
  premiumRequests: 0,
  cost: 0.125,
};

it('uses the native aggregate without repricing tokens or adding credit meters', () => {
  const result = getSessionCost({
    ...stats,
    credits: { cost: 4, committedCost: 5, acuCost: 6 },
    routedModels: { 'routed-model': 1 },
  }, 'session-one');
  expect(result.amountUsd).toBe(0.125);
});


it('preserves a valid zero rather than treating it as unavailable or a credit charge', () => {
  const result = getSessionCost({ ...stats, cost: 0, credits: { cost: 7, committedCost: 8, acuCost: 9 } });
  expect(result.amountUsd).toBe(0);
});

it.each([undefined, null, '0.125', -1, NaN, Infinity, -Infinity, {}, false])(
  'does not present an invalid USD amount (%s) as zero or a billed cost', cost => {
    const result = getSessionCost({ ...stats, cost });
    expect(result.amountUsd).toBeNull();
  },
);

it.each([undefined, null, false, [], 1, 'stats', {}, { sessionId: 'session-one', credits: { cost: 2 } }])(
  'does not invent a dollar amount from missing or malformed native stats (%s)', value => {
    expect(getSessionCost(value).amountUsd).toBeNull();
  },
);

it.each([undefined, null, '', 123])('requires a native session identity (%s)', sessionId => {
  expect(getSessionCost({ ...stats, sessionId }).amountUsd).toBeNull();
});

it('rejects a late stats response for another session', () => {
  const result = getSessionCost(stats, 'session-two');
  expect(result.amountUsd).toBeNull();
  expect(getSessionCost(stats, 'session-one').amountUsd).toBe(0.125);
});

it('allows a native snapshot when no expected session identity is supplied', () => {
  expect(getSessionCost(stats).amountUsd).toBe(0.125);
  expect(getSessionCost(stats, null).amountUsd).toBe(0.125);
});
