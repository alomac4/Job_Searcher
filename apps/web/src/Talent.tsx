import { useEffect, useMemo, useRef, useState } from 'react';
import type { Resume } from '../../../packages/talent/src/index';
import { resumeDifference } from '../../../packages/talent/src/revision-diff';
import { resumeFieldSuggestions } from '../../../packages/talent/src/fields';
import type { revisionRecommendations } from '../../../packages/talent/src/recommendations';
import { ChatGPTPreparation } from './ChatGPTPreparation';
import { ApplicationProfile } from './ApplicationProfile';
import type { JobAnalysis } from '../../../packages/talent/src/job-analysis';
export type Api = <T>(url: string, method?: string, body?: unknown) => Promise<T>;
type Analysis = Awaited<ReturnType<JobAnalysis['page']>>;
export function Talent({ profileId, api }: { profileId: string; api: Api }) {
  const [unlocked, setUnlocked] = useState(() => document.visibilityState === 'visible'); const [session, setSession] = useState(0); const epoch = useRef(0);
  useEffect(() => {
    const hide = () => { epoch.current++; setUnlocked(false); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide); document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => { epoch.current++; window.removeEventListener('pagehide', hide); document.removeEventListener('visibilitychange', visibility); };
  }, []);
  // A hidden workspace is unmounted, dropping drafts, revisions, candidate fields,
  // provider consent and model output together. Old async work may not dispatch
  // another request or repopulate the newly mounted workspace after explicit reload.
  const scopedApi = useMemo<Api>(() => {
    const used = epoch.current;
    const check = () => {
      if (!unlocked || used !== epoch.current) throw new Error('Resume workspace locked. Reload before continuing.');
      if (document.visibilityState !== 'visible') { epoch.current++; setUnlocked(false); throw new Error('Resume workspace locked after hiding. Reload before continuing.'); }
    };
    return async <T,>(url: string, method?: string, body?: unknown) => {
      check();
      const result = await api<T>(url, method, body);
      check();
      return result;
    };
  }, [api, unlocked, session]);
  if (!unlocked) return <section className="card" aria-label="Locked resume workspace"><h2>Resume workspace locked after hiding</h2><p>Resume drafts, decrypted history, contact candidates, recommendations, model output and provider consent were cleared from this workspace. Reload explicitly to review saved data. Already dispatched saves, deletions or model requests cannot be recalled.</p><button onClick={() => { if (document.visibilityState !== 'visible') return; epoch.current++; setSession(value => value + 1); setUnlocked(true); }}>Reload resume workspace after hiding</button></section>;
  return <TalentWorkspace key={`${profileId}:${session}`} profileId={profileId} api={scopedApi}/>;
}
function TalentWorkspace({ profileId, api }: { profileId: string; api: Api }) {
  const [text, setText] = useState(''); const [skills, setSkills] = useState(''); const [matching, setMatching] = useState(false); const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [message, setMessage] = useState(''); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [models, setModels] = useState<string[]>([]); const [model, setModel] = useState(''); const [consent, setConsent] = useState(false); const [output, setOutput] = useState('');
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState<'ollama' | 'llama-cpp'>('ollama');
  const [loading, setLoading] = useState(true); const [loaded, setLoaded] = useState(false); const [loadAttempt, setLoadAttempt] = useState(0);
  const [revision, setRevision] = useState<string | null>(null); const [history, setHistory] = useState<{ id: string; updatedAt: string }[]>([]); const [historyLoaded, setHistoryLoaded] = useState(false);
  const [selectedRevision, setSelectedRevision] = useState(''); const [previous, setPrevious] = useState<Resume | null>(null);
  const [recommendations, setRecommendations] = useState<(ReturnType<typeof revisionRecommendations> & { resumeRevision: string | null; observationId: string }) | null>(null);
  const [fieldSnapshot, setFieldSnapshot] = useState<string | null>(null);
  const [analysisTitle, setAnalysisTitle] = useState(''); const [inventoryId, setInventoryId] = useState('');
  const [inventories, setInventories] = useState<{ _id: string; source: { employer: string }; status: string }[] | null>(null);
  const actionLock = useRef(false);
  const fields = fieldSnapshot === text ? resumeFieldSuggestions(text) : [];
  const confirmedSkills = () => [...new Set(skills.split(',').map(s => s.trim()).filter(Boolean))];
  const difference = previous ? resumeDifference(previous, { text, confirmedSkills: confirmedSkills(), useForMatching: matching }) : null;
  function clearHistory() { setHistory([]); setHistoryLoaded(false); setSelectedRevision(''); setPrevious(null); }
  async function action(fn: () => Promise<void>) { if (actionLock.current) return; actionLock.current = true; setError(''); setBusy(true); try { await fn(); } catch (e) { setError((e as Error).message); } finally { actionLock.current = false; setBusy(false); } }
  async function loadAnalysis(collectionId = '', title = '', before = '') {
    const params = new URLSearchParams(); if (title.trim()) params.set('title', title.trim()); if (before) params.set('before', before);
    const result = await api<Analysis>(`${collectionId ? `/inventory/${collectionId}` : `/profiles/${profileId}`}/analysis${params.size ? `?${params}` : ''}`);
    setAnalysis(result); setRecommendations(null); setOutput(''); setAnalysisTitle(result.query); setInventoryId(collectionId);
  }
  useEffect(() => {
    let live = true; setLoading(true); setLoaded(false); clearHistory(); setAnalysis(null); setOutput(''); setRecommendations(null); setFieldSnapshot(null);
    void api<{ resume: Resume | null; revision: string | null }>(`/profiles/${profileId}/resume`).then(data => {
      if (!live) return; setText(data.resume?.text ?? ''); setSkills(data.resume?.confirmedSkills.join(', ') ?? ''); setMatching(data.resume?.useForMatching ?? false); setRevision(data.revision); setLoaded(true);
    }).catch(async e => { if (live) { setError(e.message); try { const metadata = await api<{ revision: string | null }>(`/profiles/${profileId}/resume/revisions`); if (live) setRevision(metadata.revision); } catch { /* Retry remains available; never guess a deletion revision. */ } } }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [api, profileId, loadAttempt]);
  async function extract(file: File) {
    if (file.size > 1000000 || !/\.(pdf|docx)$/i.test(file.name)) throw new Error('Choose a PDF/DOCX file up to 1 MB; otherwise paste text.');
    const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte);
    const data = await api<{ text: string; warning: string; suggestedSkills: { skill: string }[] }>('/resume/extract', 'POST', { kind: /\.pdf$/i.test(file.name) ? 'pdf' : 'docx', data: btoa(binary) });
    setText(data.text); setSkills(''); setMessage(`${data.warning} Not saved. Suggested mentions: ${data.suggestedSkills.map(s => s.skill).join(', ') || 'none from the limited taxonomy'}. Confirm only accurate skills below.`);
  }
  return <>
    {error && <p role="alert" className="alert">{error}</p>}{message && <p role="status" className="notice">{message}</p>}
    <ApplicationProfile key={profileId} profileId={profileId} api={api} resumeText={loaded ? text : ''}/>
    <section className="card"><h2>Resume review</h2><p>Your raw file is processed in an isolated network-disabled container and not stored. Saved text is encrypted in the local database. Keep your original owner token for recovery. No cloud upload or hidden OCR.</p>
      {loading && <p role="status">Loading saved resume before editing…</p>}{!loading && !loaded && <p>Saved resume could not be loaded. <button disabled={busy} onClick={() => { setError(''); setLoadAttempt(n => n + 1); }}>Retry resume loading</button></p>}
      <label>Import resume (PDF or DOCX, 1 MB)<input type="file" accept=".pdf,.docx" disabled={busy || !loaded} onChange={e => { const file = e.target.files?.[0]; if (file) void action(() => extract(file)); e.target.value = ''; }}/></label>
      <button disabled={busy || loading} onClick={() => { setError(''); setMessage('Reloading replaces the editor with the latest saved resume.'); setLoadAttempt(n => n + 1); }}>Reload saved resume and discard draft</button>
      <form onSubmit={e => { e.preventDefault(); if (!loaded || busy) return; void action(async () => { const result = await api<{ revision: string }>(`/profiles/${profileId}/resume`, 'PUT', { text, confirmedSkills: confirmedSkills(), useForMatching: matching, expectedRevision: revision }); setRevision(result.revision); clearHistory(); setAnalysis(null); setOutput(''); setMessage('Reviewed resume saved locally with encryption. Matching remains advisory, not a publication filter.'); }); }}>
        <label>Reviewed resume text<textarea aria-label="Reviewed resume text" value={text} disabled={busy || !loaded} onChange={e => setText(e.target.value)} rows={12} maxLength={60000} required/></label>
        <label>Confirmed skills (comma separated)<input value={skills} disabled={busy || !loaded} onChange={e => setSkills(e.target.value)} placeholder="TypeScript, React, SQL"/></label>
        <label className="check"><input type="checkbox" checked={matching} disabled={busy || !loaded} onChange={e => setMatching(e.target.checked)}/>Use confirmed skills for advisory job matching</label>
        <button className="primary" disabled={busy || !loaded}>Save reviewed resume</button><button type="button" disabled={busy || loading} onClick={() => void action(async () => { await api(`/profiles/${profileId}/resume`, 'DELETE', { expectedRevision: revision }); setText(''); setSkills(''); setMatching(false); setRevision(null); clearHistory(); setLoaded(true); setAnalysis(null); setOutput(''); setRecommendations(null); setFieldSnapshot(null); setMessage('Saved resume, retained revision history and cached analyses deleted.'); })}>Delete saved resume</button>
      </form>
      <h3>Local contact field review</h3><p>Find literal email, phone and HTTPS link candidates in your draft, entirely in this browser. These are unconfirmed suggestions, not autofill data. Identity, addresses, work history and eligibility are never inferred. Nothing is separately stored or transmitted.</p>
      <button disabled={busy || !loaded || !text.trim()} onClick={() => setFieldSnapshot(text)}>Review literal contact field suggestions</button>
      {fieldSnapshot === text && <div className="run"><p>{fields.length} unconfirmed contact candidates (up to 30). Check every value and edit the resume text to correct it; no application will be filled.</p>{fields.map(f => <p key={`${f.field}:${f.start}`}><b>{f.field}</b>: {f.value} · exact draft characters {f.start}–{f.end}</p>)}</div>}
      <h3>Encrypted revision review</h3><p>Up to 10 previous saved versions are retained locally, encrypted with your owner token. Loading a version only previews it; restoring copies it into your draft and requires a separate save. No model request or claim verification.</p>
      <button disabled={busy || !loaded} onClick={() => void action(async () => { const data = await api<{ revisions: { id: string; updatedAt: string }[] }>(`/profiles/${profileId}/resume/revisions`); setHistory(data.revisions); setHistoryLoaded(true); setPrevious(null); setSelectedRevision(''); })}>List saved resume revisions</button>
      {historyLoaded && !history.length && <p>No previous saved versions retained.</p>}
      {!!history.length && <><label>Previous resume revision<select aria-label="Previous resume revision" disabled={busy} value={selectedRevision} onChange={e => { setSelectedRevision(e.target.value); setPrevious(null); }}><option value="">Choose a previous version</option>{history.map((r, i) => <option key={r.id} value={r.id}>{i + 1}. {r.updatedAt} · {r.id.slice(0, 8)}</option>)}</select></label><button disabled={busy || !selectedRevision} onClick={() => void action(async () => { const data = await api<{ resume: Resume }>(`/profiles/${profileId}/resume/revision?revision=${encodeURIComponent(selectedRevision)}`); setPrevious(data.resume); })}>Compare previous version with draft</button></>}
      {previous && difference && <div className="run"><h4>Previous saved version — comparison only</h4><p>{difference.textChanged ? 'Text differs.' : 'Text unchanged.'} {difference.previousChangedLines} previous / {difference.draftChangedLines} draft lines in the changed range. {difference.label}</p><p>Draft skills added: {difference.addedSkills.join(', ') || 'none'}. Removed: {difference.removedSkills.join(', ') || 'none'}. Matching preference {difference.matchingChanged ? 'differs' : 'unchanged'}.</p><label>Previous saved resume text<textarea aria-label="Previous saved resume text" readOnly rows={8} value={previous.text}/></label><p>Previously confirmed skills: {previous.confirmedSkills.join(', ') || 'none'}. Matching {previous.useForMatching ? 'enabled' : 'disabled'}.</p><button disabled={busy || !loaded} onClick={() => { setText(previous.text); setSkills(previous.confirmedSkills.join(', ')); setMatching(previous.useForMatching); setMessage('Previous version copied into draft only. Review it, then save explicitly.'); }}>Copy previous version into draft</button></div>}
    </section>
    <section className="card"><h2>Skills and job fit</h2><p>Literal mentions with evidence—not invented experience or a claim that every mention is required. A limited versioned skill taxonomy may miss skills.</p>
      <button disabled={busy} onClick={() => void action(() => loadAnalysis())}>Analyse observed jobs</button>
      <button disabled={busy} onClick={() => void action(async () => { const saved = await api<{ runs: { _id: string; source: { employer: string }; status: string }[] }>(`/profiles/${profileId}/inventory?runsOnly=true`); setInventories(saved.runs); })}>List saved inventory for skills review</button>
      {inventories && <><label>Skills review inventory<select aria-label="Skills review inventory" disabled={busy} value={inventoryId} onChange={e => { setInventoryId(e.target.value); setAnalysis(null); setRecommendations(null); setOutput(''); setAnalysisTitle(''); }}><option value="">Select saved inventory</option>{inventories.map(run => <option key={run._id} value={run._id}>{run.source.employer} · {run.status} · {run._id}</option>)}</select></label>{!inventories.length && <p>No saved inventory runs for this profile.</p>}<button disabled={busy || !inventoryId} onClick={() => void action(() => loadAnalysis(inventoryId))}>Analyse selected collected inventory</button><p>Saved local data only. Includes nonmatches and historical cycles, even if no report was delivered. No employer or model requests. Only the latest 100 run choices are listed.</p></>}
      {analysis && <form onSubmit={event => { event.preventDefault(); void action(() => loadAnalysis(inventoryId, analysisTitle)); }}><label>Filter skills review job titles<input maxLength={100} disabled={busy} value={analysisTitle} onChange={e => setAnalysisTitle(e.target.value)}/></label><button disabled={busy}>Search all skills review job titles</button><button type="button" disabled={busy} onClick={() => void action(() => loadAnalysis(inventoryId))}>Restart unfiltered skills review</button></form>}
      {analysis && <><p>{analysis.statistics.denominator} {analysis.statistics.denominatorLabel}. {analysis.partial && 'Capped at 10,000 jobs; partial statistics.'}</p><p>{analysis.advice}</p>
        <p>Observed range: {analysis.statistics.coverage.firstObservedAt ?? 'unknown'} to {analysis.statistics.coverage.lastObservedAt ?? 'unknown'}. Recorded publication range: {analysis.statistics.coverage.earliestPublicationAt ?? 'unknown'} to {analysis.statistics.coverage.latestPublicationAt ?? 'unknown'}. Unknown publication: {analysis.statistics.coverage.unknownPublication}; missing observation dates: {analysis.statistics.coverage.unknownObservationDates}; no recognized taxonomy skills: {analysis.statistics.coverage.withoutRecognizedSkills}. {analysis.statistics.coverage.label}</p>
        <div className="skill-grid">{analysis.statistics.skills.map(s => <div className="run" key={s.skill}><b>{s.skill}</b><p>{s.count} jobs · {s.percentage}%</p></div>)}</div>
        <p>Showing {analysis.jobsShown} job analyses on this page; continuation replaces this list. Applied title: {analysis.query || '(all titles)'}. Saved resume revision: {analysis.resumeRevision ?? 'none'}. {analysis.resumeRevision !== revision && 'Saved resume differs from the editor revision; reload before relying on this comparison.'}</p>
        {!analysis.jobs.length && <p>No stored jobs match this skills review.</p>}
        {analysis.jobs.map(job => <details className="run" key={job.id}><summary>{job.title} · {job.fit}</summary>{job.currentlyObserved !== null && <p>{job.currentlyObserved ? 'Observed in the inventory cycle read for this request' : 'Historical collected job; not confirmed in this cycle'}</p>}<p>Confirmed overlap: {job.matched.join(', ') || 'None'}</p>{job.suggestions.map(s => <p key={s.skill}><b>{s.skill}</b>: “{s.evidence}”<br/>{s.action}</p>)}<button disabled={busy || !loaded} onClick={() => void action(async () => setRecommendations(await api(inventoryId ? `/inventory/${inventoryId}/resume-recommendations?jobId=${encodeURIComponent(job.id)}` : `/profiles/${profileId}/resume-recommendations?observationId=${encodeURIComponent(job.id)}`)))}>Review evidence-linked resume recommendations</button>{!inventoryId && <button disabled={busy || !consent || !model} onClick={() => void action(async () => setOutput(JSON.stringify(await api(`/profiles/${profileId}/local-review`, 'POST', { observationId: job.id, model, consent, provider }), null, 2)))}>Review with selected local model</button>}</details>)}
        {analysis.nextCursor && <button disabled={busy} onClick={() => void action(() => loadAnalysis(inventoryId, analysis.query, analysis.nextCursor!))}>Next skills review jobs</button>}</>}
      {recommendations && <section className="run" aria-label="Resume recommendations"><h3>Saved-resume revision recommendations</h3><p>{recommendations.label} Based on saved revision {recommendations.resumeRevision ?? 'none'}, not unsaved draft edits. {recommendations.resumeRevision !== revision && 'The saved revision has changed; request recommendations again.'}</p>{recommendations.items.map(item => <div key={item.skill}><h4>{item.skill} · {item.state}</h4><p>Job evidence: “{item.jobEvidence}”</p><p>Resume evidence: {item.resumeEvidence ? `“${item.resumeEvidence}”` : 'No literal mention.'}</p><p>{item.action}</p></div>)}</section>}
    </section>
    <section className="card"><h2>Optional local model</h2><p>Off by default. Explicitly select Ollama on 127.0.0.1:11434 or the existing llama.cpp text server on 127.0.0.1:8020. No model download, server startup, media gateway, remote/cloud model, account-cache access or paid API fallback. Review sends job text and confirmed skill names—not your resume/contact details. The local server is trusted to process requests locally; Job Monitor cannot verify its internal routing. Synthetic embedding test does not install MongoDB vector search.</p>
      <label>Local provider<select aria-label="Local provider" value={provider} disabled={busy} onChange={e => { setProvider(e.target.value as typeof provider); setConsent(false); setModels([]); setModel(''); setOutput(''); setMessage(''); setError(''); }}><option value="ollama">Ollama — 127.0.0.1:11434</option><option value="llama-cpp">llama.cpp / Qwen3.8 — 127.0.0.1:8020</option></select></label>
      <label className="check"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)}/>{provider === 'ollama' ? 'Allow this page to contact my local Ollama service for the actions I request' : 'Allow this page to contact my local llama.cpp service for the actions I request'}</label>
      <button disabled={busy || !consent} onClick={() => void action(async () => { const result = await api<{ models: string[] }>('/providers/local/models', 'POST', { consent, provider }); setModels(result.models); setModel(result.models[0] ?? ''); if (!result.models.length) setMessage('No installed or loaded local models. Deterministic analysis is still available.'); })}>List installed local models</button>
      <label>Local model<select aria-label="Local model" value={model} disabled={busy} onChange={e => { setModel(e.target.value); setOutput(''); }}><option value="">Select installed model</option>{models.map(m => <option key={m}>{m}</option>)}</select></label>
      <p>Select a completion model such as your installed Qwen for reviews; select an embedding model for semantic retrieval. Connection testing sends fixed synthetic text only and does not connect a ChatGPT account.</p>
      <button disabled={busy || !consent || !model} onClick={() => void action(async () => { setOutput(''); setOutput(JSON.stringify(await api('/providers/local/connection-check', 'POST', { model, consent, provider }), null, 2)); })}>Test local connection with synthetic text</button>
      <p>llama.cpp is completion-only here and uses already loaded models, without changing server configuration or unloading a shared model. For embeddings, explicitly switch to Ollama and select an embedding model.</p>
      <button disabled={busy || !consent || !model || provider !== 'ollama'} onClick={() => void action(async () => setOutput(JSON.stringify(await api('/providers/local/embedding-spike', 'POST', { model, consent }), null, 2)))}>Test embeddings with synthetic text</button>{output && <pre>{output}</pre>}
      <h3>Optional semantic retrieval</h3><p>Real local embeddings, stored as versioned job chunks/vectors in MongoDB and compared by bounded application cosine ranking—not MongoDB native vector search. Each explicit batch indexes up to three observed jobs; repeat to resume. No resume text is embedded or sent. Model changes invalidate incompatible chunks.</p>
      <button disabled={busy || !consent || !model || provider !== 'ollama'} onClick={() => void action(async () => setOutput(JSON.stringify(await api(`/profiles/${profileId}/semantic-index`, 'POST', { model, consent }), null, 2)))}>Index next local embedding batch</button>
      <label>Semantic job query<input value={query} maxLength={2000} onChange={e => setQuery(e.target.value)} placeholder="TypeScript backend services"/></label><button disabled={busy || !consent || !model || !query.trim() || provider !== 'ollama'} onClick={() => void action(async () => setOutput(JSON.stringify(await api(`/profiles/${profileId}/semantic-search`, 'POST', { model, consent, query }), null, 2)))}>Search indexed job meaning</button>
      <h3>Subscription providers</h3><p>Neither provider falls back to billed API access. Development-agent access is not a product connection. Claude remains disabled pending a permitted subscription integration.</p><ChatGPTPreparation api={api}/>
    </section>
  </>;
}
