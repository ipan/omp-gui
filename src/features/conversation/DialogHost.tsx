import { useCallback, useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import type { Dialog } from './state';
import { errorText } from '../../bridge/contract';
export default function DialogHost({ dialog, onAnswer }: { dialog: Dialog; onAnswer: (id: string, answer: unknown) => Promise<void> }) {
  const [text, setText] = useState(dialog.prefill), [selected, setSelected] = useState<Record<string, string[]>>({}), [custom, setCustom] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [now, setNow] = useState(Date.now());
  const expired = useRef(false);
  const answer = useCallback(async (value: unknown) => {
    setBusy(true); setError('');
    try { await onAnswer(dialog.id, value); } catch (e) { if (dialog.secret) setText(''); setError(dialog.secret ? 'The response could not be submitted. The secret was cleared.' : errorText(e)); setBusy(false); }
  }, [dialog.id, dialog.secret, onAnswer]);
  const cancel = useCallback(() => { if (!busy) void answer({ cancelled: true }); }, [answer, busy]);
  useEffect(() => { if (!dialog.expiresAt) return; const timer = window.setInterval(() => setNow(Date.now()), 250); return () => clearInterval(timer); }, [dialog.expiresAt]);
  useEffect(() => { if (dialog.expiresAt && now >= dialog.expiresAt && !busy && !expired.current) { expired.current = true; void answer({ cancelled: true, timedOut: true }); } }, [now, dialog.expiresAt, busy, answer]);
  return <Modal title={dialog.title} onClose={cancel} wide={dialog.method === 'editor' || dialog.method === 'ask'}>
    <form onSubmit={e => { e.preventDefault(); if (dialog.method === 'ask') void answer({ answers: dialog.questions.map(q => ({ id: q.id, selectedOptions: selected[q.id] ?? [], ...(custom[q.id]?.trim() ? { customInput: custom[q.id] } : {}) })) }); else void answer({ value: text }); }}>
      <div className="modal-body dialog-content">
        {dialog.message && <p className="preserve-lines">{dialog.message}</p>}
        {dialog.expiresAt && <p className="muted" role="timer">Expires in {Math.max(0, Math.ceil((dialog.expiresAt - now) / 1000))} seconds</p>}
        {dialog.method === 'select' && <div className="dialog-options">{dialog.options.map((option, index) => <button key={`${index}:${option}`} type="button" disabled={busy} onClick={() => void answer({ value: option })}>{option}{dialog.optionDetails[index] && <small>{dialog.optionDetails[index]}</small>}</button>)}</div>}
        {dialog.method === 'input' && <label className="field">Your response<input autoComplete="off" type={dialog.secret ? 'password' : 'text'} value={text} onChange={e => setText(e.target.value)} disabled={busy} /></label>}
        {dialog.method === 'editor' && <label className="field">Your response<textarea className="editor-input" value={text} onChange={e => setText(e.target.value)} disabled={busy} /></label>}
        {dialog.method === 'ask' && dialog.questions.map(q => <fieldset key={q.id} disabled={busy}><legend>{q.header && <span className="eyebrow">{q.header}</span>}{q.question}</legend>{q.options.map((option, index) => <label className="ask-option" key={option.label}><input type={q.multi ? 'checkbox' : 'radio'} name={q.id} checked={(selected[q.id] ?? []).includes(option.label)} onChange={e => setSelected(current => ({ ...current, [q.id]: q.multi ? e.target.checked ? [...(current[q.id] ?? []), option.label] : (current[q.id] ?? []).filter(x => x !== option.label) : [option.label] }))} /><span>{option.label}{q.recommended === index && <span className="badge">recommended</span>}{option.description && <small>{option.description}</small>}{option.preview && <pre>{option.preview}</pre>}</span></label>)}<label className="field">Other / additional context<input value={custom[q.id] ?? ''} onChange={e => setCustom(v => ({ ...v, [q.id]: e.target.value }))} /></label></fieldset>)}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-footer"><button type="button" disabled={busy} onClick={cancel}>Cancel</button>{dialog.method === 'confirm' ? <><button type="button" disabled={busy} onClick={() => void answer({ confirmed: false })}>Deny</button><button type="button" className="primary" disabled={busy} onClick={() => void answer({ confirmed: true })}>Allow</button></> : dialog.method !== 'select' && <button className="primary" disabled={busy || (dialog.method === 'ask' && dialog.questions.some(q => !(selected[q.id]?.length || custom[q.id]?.trim())))} type="submit">{busy ? 'Sending…' : 'Submit response'}</button>}</footer>
    </form>
  </Modal>;
}
