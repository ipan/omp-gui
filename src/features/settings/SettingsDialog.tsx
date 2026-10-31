import { useEffect, useState } from 'react';
import { listSettings, resetSetting, setSetting } from '../../bridge/client';
import { errorText, type AppPreferences, type ProfileSelection, type SettingRow } from '../../bridge/contract';
import Modal from '../conversation/Modal';
import { readable } from '../conversation/normalize';
import { enumValues, parseSettingValue, settingKind } from './values';
function SettingEditor({ row, generation, onSaved }: { row: SettingRow; generation: number; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false), [value, setValue] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const kind = settingKind(row.type), choices = enumValues(row.type);
  const secret = row.credential || row.redacted;
  const write = async (reset: boolean) => {
    setBusy(true); setError(''); setNotice('');
    try {
      const result = reset ? await resetSetting(generation, row.key) : await setSetting(generation, row.key, secret ? value : parseSettingValue(row.type, value));
      setValue(''); setEditing(false);
      setNotice(result.overriddenBy ? `Saved globally; overridden by ${result.overriddenBy}.` : reset ? 'Global override reset.' : 'Saved globally.');
      await onSaved();
    } catch (failure) {
      setValue(secret ? '' : value);
      setError(secret ? 'Credential update failed. The replacement was cleared; check this profile’s configuration before retrying.' : errorText(failure));
    } finally { setBusy(false); }
  };
  return <article className="setting-row">
    <div className="setting-heading"><h3>{row.key}</h3><span className="badge">{secret ? 'credential' : kind || readable(row.type, 120)}</span></div>
    <p>{row.description}</p>
    <div className="setting-scope">
      <span>Effective: <code>{secret ? row.redacted ? '•••••••• (redacted)' : 'Not configured' : readable(row.value, 600)}</code></span>
      {!secret && row.projectValue !== undefined && <span className="override-label">Project override: <code>{readable(row.projectValue, 300)}</code></span>}
      {!secret && row.globalValue !== undefined && <span>Global: <code>{readable(row.globalValue, 300)}</code></span>}
    </div>
    {editing ? <form onSubmit={event => { event.preventDefault(); void write(false); }} className="setting-edit">
      <label className="field">
        <span>{secret ? 'New credential (never prefilled)' : 'New global value'}</span>
        {secret ? <input type="password" autoComplete="new-password" value={value} disabled={busy} onChange={event => setValue(event.target.value)} />
          : choices ? <select value={value} disabled={busy} onChange={event => setValue(event.target.value)}>{choices.map(choice => <option key={String(choice)} value={String(choice)}>{String(choice)}</option>)}</select>
          : kind === 'boolean' || kind === 'bool' ? <select value={value} disabled={busy} onChange={event => setValue(event.target.value)}><option value="true">true</option><option value="false">false</option></select>
          : <textarea value={value} disabled={busy} rows={kind === 'string' || kind === 'number' ? 2 : 4} onChange={event => setValue(event.target.value)} />}
      </label>
      <div className="button-row">
        <button type="button" disabled={busy} onClick={() => { setEditing(false); setValue(''); }}>Cancel</button>
        <button className="primary" disabled={busy || (secret && !value)} type="submit">{busy ? 'Saving…' : secret ? 'Replace credential globally' : 'Save globally'}</button>
      </div>
    </form> : <div className="button-row">
      <button disabled={busy} onClick={() => { setValue(secret ? '' : typeof row.value === 'string' ? row.value : row.value === undefined ? '' : JSON.stringify(row.value, null, 2)); setEditing(true); }}>{secret ? 'Replace credential…' : 'Edit global value'}</button>
      <button disabled={busy} onClick={() => void write(true)}>Reset global override</button>
    </div>}
    {error && <p className="error" role="alert">{error}</p>}{notice && <p className="success" role="status">{notice}</p>}
  </article>;
}
export default function SettingsDialog({ generation, activeProfile, preferences, onProfile, onPreferences, onClose }: { generation: number | null; activeProfile: ProfileSelection | null; preferences: AppPreferences; onProfile: (profile: ProfileSelection) => Promise<void>; onPreferences: (preferences: AppPreferences) => void; onClose: () => void }) {
  const [rows, setRows] = useState<SettingRow[]>([]), [query, setQuery] = useState(''), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [profile, setProfile] = useState(preferences.profile.name ?? ''), [root, setRoot] = useState(preferences.profile.sessionRoot ?? ''), [profileBusy, setProfileBusy] = useState(false);
  const reload = async () => { if (generation === null) return; setLoading(true); setError(''); try { setRows(await listSettings(generation)); } catch (e) { setError(errorText(e)); } finally { setLoading(false); } };
  useEffect(() => { let live = true; setRows([]); if (generation === null) return; setLoading(true); void listSettings(generation).then(value => { if (live) setRows(value); }, e => { if (live) setError(errorText(e)); }).finally(() => { if (live) setLoading(false); }); return () => { live = false; }; }, [generation]);
  return <Modal title="Settings" onClose={onClose} wide>
    <div className="settings-scroll">
      <section className="settings-section">
        <h3>Profile & discovery</h3>
        <p>Use OMP's profile and session roots. Selecting a conversation starts OMP in that profile; credentials are never merged. {preferences.profile.name === null ? 'Current selection follows the environment / default profile.' : `Current discovery profile: ${preferences.profile.name}.`} Saving a blank name explicitly selects the default profile.</p>
        <form onSubmit={e => { e.preventDefault(); setProfileBusy(true); void onProfile({ name: profile.trim() || 'default', sessionRoot: root.trim() || null }).catch(e => setError(errorText(e))).finally(() => setProfileBusy(false)); }}>
          <div className="profile-fields"><label className="field">Profile name<input value={profile} onChange={e => setProfile(e.target.value)} placeholder="default" /></label><label className="field">Session root override<input value={root} onChange={e => setRoot(e.target.value)} placeholder="Automatic profile roots" /></label></div>
          <button disabled={profileBusy} type="submit">{profileBusy ? 'Applying…' : 'Apply profile & discover'}</button>
        </form>
      </section>
      <section className="settings-section"><h3>Presentation</h3><label className="ask-option"><input type="checkbox" checked={preferences.thinkingVisible} onChange={e => onPreferences({ ...preferences, thinkingVisible: e.target.checked })} />Show assistant thinking</label><button onClick={() => onPreferences({ ...preferences, paneWidths: [248, 720, 360], browserMode: 'tree' })}>Reset layout</button></section>
      <section className="settings-section">
        <h3>OMP configuration <span className="badge">global writes</span></h3>
        {activeProfile && <p>Configuration context: runtime profile <strong>{activeProfile.name ?? 'Environment / default'}</strong>. Discovery profile changes do not change this running conversation until another session is opened.</p>}
        <p>Effective values can be overridden by project configuration. Model and thinking controls in the composer apply only to this session. Secret replacements are transient and masked.</p>
        <p className="muted">MCP authentication and some provider login flows require terminal setup. Terminal-only extension components cannot be rendered here.</p>
        {generation === null ? <div className="empty-state">Select a session to load its actual configuration.</div> : <>
          <input className="settings-search" type="search" placeholder="Search settings, descriptions, and types" aria-label="Search OMP settings" value={query} onChange={e => setQuery(e.target.value)} />
          {loading && <p role="status">Loading OMP settings…</p>}
          {rows.filter(row => `${row.key} ${row.description} ${readable(row.type)}`.toLowerCase().includes(query.toLowerCase())).map(row => <SettingEditor key={`${generation}:${row.key}`} row={row} generation={generation} onSaved={reload} />)}
          {!loading && !rows.length && !error && <p>No registered settings returned by OMP.</p>}
        </>}
        {error && <div className="notice notice-error" role="alert">{error}<button onClick={() => void reload()}>Reload settings</button></div>}
      </section>
    </div>
    <footer className="modal-footer"><button className="primary" onClick={onClose}>Done</button></footer>
  </Modal>;
}
