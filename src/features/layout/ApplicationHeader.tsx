import type { ConversationState } from '../conversation/state';
import { string } from '../conversation/normalize';
import { getSessionCost } from '../conversation/sessionCost';

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencyDisplay: 'code', minimumFractionDigits: 2, maximumFractionDigits: 4 });

type ApplicationHeaderProps = {
  state: ConversationState;
  backendVersion: string;
  usage?: unknown;
  usageError?: string;
};

export default function ApplicationHeader({ state, backendVersion, usage, usageError = '' }: ApplicationHeaderProps) {
  const title = string(state.metadata.sessionName) || (state.session ? 'Conversation' : 'Your work, in context.');
  const path = state.session?.cwd ?? 'Select an OMP session to continue';
  const profile = state.connectionProfile
    ? `${state.phase === 'connecting' ? 'Starting profile' : 'Runtime profile'}: ${state.connectionProfile.name ?? 'Environment / default'}`
    : '';
  const cost = getSessionCost(usage, state.session?.id);
  return <header className="application-header">
    <div className="application-brand" aria-label="OMP desktop">
      <span className="application-mark" aria-hidden="true">O</span>
      <div><strong>omp <span>DESKTOP</span></strong><small title="Bundled OMP backend version">{backendVersion ? `OMP ${backendVersion}` : 'OMP · checking backend…'}</small></div>
    </div>
    <div className="application-session">
      <h1 title={title}>{title}</h1>
      <p title={path}>{path}</p>
    </div>
    {profile && <p className="application-profile" title={profile}>{profile}</p>}
    <div className="application-status">
      <span className={`phase phase-${state.phase}`} role="status"><span />{state.generation ? state.phase : 'No session'}</span>
      {state.generation > 0 && <output className="session-cost" aria-label="Session cost in USD" title={usageError ? `Session cost unavailable: ${usageError}` : cost.title}><span>{cost.label}</span><strong>{cost.amountUsd === null ? '—' : usd.format(cost.amountUsd)}</strong></output>}
    </div>
  </header>;
}
