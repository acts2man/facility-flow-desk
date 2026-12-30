// /training/<token>: the emailed-link page for a caregiver with no CRM login. Same isolation as /pay/<token>:
// no CRM providers, no Supabase client, one anonymous edge function over plain fetch. The token is the only identity.
import React, { useEffect, useState } from 'react';
import QuizForm from '@/components/training/QuizForm';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || window.env?.SUPABASE_URL || '';
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY || window.env?.SUPABASE_ANON_KEY || '';

async function call(body) {
  const r = await fetch(`${SUPABASE_URL}/functions/v1/training-signoff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return r.ok ? { ok: true, data: j } : { ok: false, error: j.error || 'Something went wrong.' };
}

const box = { maxWidth: 560, margin: '0 auto', padding: 20, fontFamily: 'Arial, sans-serif', color: '#0f172a' };

export default function TrainingSignoffPage() {
  const token = window.location.pathname.split('/')[2] || '';
  const [t, setT] = useState(null);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [answers, setAnswers] = useState([]);

  useEffect(() => {
    // keep the link out of the Referer header of anything this page opens
    const prevTitle = document.title; document.title = 'Training sign-off';
    const m = document.createElement('meta'); m.name = 'referrer'; m.content = 'no-referrer'; document.head.appendChild(m);
    return () => { m.remove(); document.title = prevTitle; };
  }, []);

  useEffect(() => {
    call({ action: 'get', token }).then((r) => (r.ok ? setT(r.data.training) : setErr(r.error)));
  }, [token]);

  async function sign() {
    setBusy(true);
    const r = await call({ action: 'signoff', token, name, answers: qs.length ? answers : undefined });
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    const d = r.data;
    if (d.ok || d.code === 'already') { setDone(true); return; }
    if (d.code === 'failed') {
      setErr(`Not passed yet (you need ${t.pass_percent}%). ${d.attempts_left} tries left. Review the training and try again.`);
      setT({ ...t, attempts_left: d.attempts_left });
    } else if (d.code === 'locked') {
      setErr('Too many tries. Ask your overseer to send you a new link.');
      setT({ ...t, attempts_left: 0 });
    }
  }

  if (err && !t) return <div style={box}><h2>Training</h2><p>{err}</p></div>;
  if (!t) return <div style={box}>Loading...</div>;
  const finished = done || !!t.completed_at;
  const qs = t.questions || [];
  const locked = qs.length > 0 && (t.attempts_left ?? 5) <= 0;
  const incomplete = qs.length > 0 && (answers.length < qs.length || Array.from(answers).some((a) => !Number.isInteger(a) || a < 0));
  return (
    <div style={box}>
      <h2 style={{ marginBottom: 4 }}>Required training</h2>
      <p style={{ fontSize: 18, fontWeight: 600, marginTop: 0 }}>{t.topic}</p>
      {t.complete_due && <p style={{ color: '#64748b' }}>Please finish by {t.complete_due}.</p>}
      {t.instructions && <p style={{ whiteSpace: 'pre-wrap' }}>{t.instructions}</p>}
      {t.delivery === 'video' && t.video_url && (
        <p><a href={t.video_url} target="_blank" rel="noreferrer">Watch the training video</a></p>
      )}
      {t.delivery === 'documents' && (t.doc_urls || []).map((u, i) => (
        <p key={u}><a href={u} target="_blank" rel="noreferrer">Open document {i + 1}</a></p>
      ))}
      {t.delivery === 'in_person' && (
        <p>This training is held in person{t.session_date ? ` on ${t.session_date}` : ''}. Sign below to confirm you attended.</p>
      )}
      {finished ? (
        <p style={{ background: '#ecfdf5', padding: 12, borderRadius: 6 }}>Thank you. Your sign-off is recorded.</p>
      ) : (
        <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
          <QuizForm questions={qs} answers={answers} onChange={setAnswers} disabled={busy || locked} />
          <p>By typing your full name you confirm you completed this training.</p>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name"
            style={{ width: '100%', padding: 10, fontSize: 16, boxSizing: 'border-box' }} />
          {err && <p style={{ color: '#b91c1c' }}>{err}</p>}
          <button onClick={sign} disabled={busy || locked || incomplete || name.trim().length < 3}
            style={{ marginTop: 10, padding: '10px 18px', background: '#0f766e', color: '#fff', border: 0, borderRadius: 6, fontSize: 16, opacity: busy || locked || incomplete || name.trim().length < 3 ? 0.5 : 1 }}>
            Sign and finish
          </button>
        </div>
      )}
    </div>
  );
}
