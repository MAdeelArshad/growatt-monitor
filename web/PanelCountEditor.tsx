import React, { useRef, useState } from 'react';
import type { PanelCounts } from '../server/panel-counts';

export function PanelCountEditor({counts, onSaved}: {counts:PanelCounts; onSaved:()=>void}) {
  const [editing,setEditing] = useState(false);
  const [values,setValues] = useState({pv1:'',pv2:''});
  const [saving,setSaving] = useState(false);
  const [message,setMessage] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const known = counts.pv1 !== null && counts.pv2 !== null;

  function edit() {
    setValues({pv1:String(counts.pv1 ?? ''),pv2:String(counts.pv2 ?? '')});
    setMessage('');
    setEditing(true);
  }
  function close() {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus({preventScroll:true}));
  }
  async function save(event:React.FormEvent) {
    event.preventDefault();
    const count = (value:string) => value.trim() === '' ? null : Number(value);
    const updated = {pv1:count(values.pv1),pv2:count(values.pv2)};
    if (Object.values(updated).some(n => n !== null && (!Number.isSafeInteger(n) || n < 1))) {
      setMessage('Use whole numbers greater than zero.');
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch('/api/device/panel-counts', {
        method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(updated), signal:AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error('Could not save panel counts');
      onSaved();
      setMessage('Panel counts saved.');
      close();
    } catch {
      setMessage('Could not confirm the save on this Mac. Try again.');
    } finally {
      setSaving(false);
    }
  }
  return <div className="panel-counts">
    {editing ? <form onSubmit={save}>
      <fieldset disabled={saving}><legend>How many panels are connected to each input?</legend>
        <div className="count-inputs">{(['pv1','pv2'] as const).map(input => <label key={input}>{input.toUpperCase()} panels
          <input type="number" min="1" step="1" inputMode="numeric" autoFocus={input === 'pv1'} value={values[input]}
            onChange={event => setValues({...values,[input]:event.target.value})}/>
        </label>)}</div>
        <small>Leave an unknown count blank.</small>
        <div className="count-actions"><button type="submit">{saving ? 'Saving…' : 'Save counts'}</button>
          <button type="button" onClick={close}>Cancel</button></div>
      </fieldset>
    </form> : <div className="count-summary">
      <span>{known ? 'Average = string power ÷ panel count.' : 'Enter panel counts to see average W/panel.'}</span>
      <button type="button" onClick={edit} ref={editButton}>{counts.pv1 !== null || counts.pv2 !== null ? 'Edit counts' : 'Set counts'}</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </div>;
}
