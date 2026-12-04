export type SessionCostDisplay = {
  amountUsd: number | null;
  source: 'omp' | 'unavailable';
  label: string;
  title: string;
};

const unavailable: SessionCostDisplay = {
  amountUsd: null,
  source: 'unavailable',
  label: 'Session cost unavailable',
  title: 'No valid OMP cost data is available for the current session.',
};

/** Read the native aggregate only; summing transcript usage again would double-count it. */
export function getSessionCost(stats: unknown, sessionId?: string | null): SessionCostDisplay {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return unavailable;
  const value = stats as Record<string, unknown>;
  if (typeof value.sessionId !== 'string' || !value.sessionId) return unavailable;
  if (sessionId != null && value.sessionId !== sessionId) return unavailable;
  if (typeof value.cost !== 'number' || !Number.isFinite(value.cost) || value.cost < 0) return unavailable;

  // OMP preserves provider-reported charges when available, but its stats wire
  // format does not distinguish those from catalog-priced estimates or mixtures.
  return {
    amountUsd: value.cost === 0 ? 0 : value.cost,
    source: 'omp',
    label: 'Session cost (estimate)',
    title: 'OMP usage total in USD for the active transcript, including subagent usage when reported. '
      + 'Uses provider-reported charges when supplied, otherwise token-price estimates; '
      + 'not an exact billed charge or lifetime session invoice. '
      + 'OAuth/subscription billing may differ. Provider credits and ACUs are not converted to USD.',
  };
}
