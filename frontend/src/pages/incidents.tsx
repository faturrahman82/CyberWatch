import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Plus, XCircle } from 'lucide-react'
import type { User, PageRecord } from '../app/model'
import { read, write, fmt, dateTime, titleCase, getErrorMessage } from '../app/model'
import { useEnvironment } from '../app/environment'
import { useRefresh } from '../app/hooks'
import { PageHeading, Panel, PageState, Status, DataTable, Field, DetailItem } from '../components/shared'

export function IncidentsPage({ user }: { user: User }) {
  const { environmentId } = useEnvironment()
  const [filters, setFilters] = useState({ status: '', severity: '', search: '' })
  const query = useQuery<PageRecord[]>({ queryKey: ['incidents', environmentId, filters], queryFn: () => { const params = new URLSearchParams({ environment_id: environmentId }); for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim()); return read(`/api/v1/incidents?${params}`) }, enabled: Boolean(environmentId) })
  const navigate = useNavigate()
  const [showForm, setShowForm] = useState(false)
  const [notice, setNotice] = useState('')
  const refresh = useRefresh()
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const values = new FormData(event.currentTarget)
    try { const incident = await write<PageRecord>('/api/v1/incidents', 'POST', { title: values.get('title'), category: values.get('category'), severity: values.get('severity'), severity_reason: values.get('reason'), environment_id: environmentId }); await refresh(); navigate(`/incidents/${incident.id}`) } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const rows = (query.data ?? []).map((incident) => [<button key={String(incident.id)} className="table-link" onClick={() => navigate(`/incidents/${incident.id}`)}><b>{fmt(incident.id).slice(0, 10)}</b></button>, <span key={`${String(incident.id)}-title`}>{fmt(incident.title)}</span>, titleCase(incident.category), <Status key={`${String(incident.id)}-severity`} value={incident.severity} />, <Status key={`${String(incident.id)}-status`} value={incident.status} />, fmt(incident.owner), dateTime(incident.updated_at)])
  return <><PageHeading page="incidents">{['ADM', 'ANA', 'OPS'].includes(user.role) && <button className="button button-primary" onClick={() => setShowForm((value) => !value)}><Plus size={15} /> Laporkan insiden</button>}</PageHeading>{notice && <div className="inline-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Tutup"><XCircle size={15} /></button></div>}{showForm && <form className="form-panel panel" onSubmit={create}><h2>Insiden baru</h2><div className="form-grid"><Field label="Judul"><input name="title" required minLength={5} maxLength={200} /></Field><Field label="Kategori"><select name="category"><option value="security">Keamanan</option><option value="infrastructure">Infrastruktur</option><option value="recovery">Pemulihan</option></select></Field><Field label="Severity"><select name="severity"><option value="medium">Sedang</option><option value="low">Rendah</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></Field><Field label="Alasan severity"><input name="reason" required minLength={5} maxLength={500} /></Field></div><div className="button-row"><button className="button button-primary">Simpan insiden</button><button type="button" className="button button-subtle" onClick={() => setShowForm(false)}>Batal</button></div></form>}<Panel title="Filter insiden" subtitle="Cari judul, kategori, status, atau severity."><div className="filter-grid"><Field label="Cari insiden"><input aria-label="Cari insiden" value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} maxLength={100} /></Field><Field label="Status"><select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}><option value="">Semua status</option>{['open', 'investigating', 'contained', 'recovering', 'resolved', 'closed'].map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}</select></Field><Field label="Severity"><select value={filters.severity} onChange={(event) => setFilters({ ...filters, severity: event.target.value })}><option value="">Semua severity</option>{['low', 'medium', 'high', 'critical'].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></Field></div></Panel><Panel title="Daftar insiden" subtitle="Status berubah melalui transisi yang tervalidasi server."><DataTable columns={['ID insiden', 'Judul', 'Kategori', 'Severity', 'Status', 'Penanggung jawab', 'Diperbarui']} rows={rows} loading={query.isPending} error={query.error} empty="Belum ada insiden pada lingkungan ini." /></Panel></>
}

export function IncidentDetailPage({ user }: { user: User }) {
  const { id = '' } = useParams()
  const query = useQuery<PageRecord>({ queryKey: ['incident', id], queryFn: () => read(`/api/v1/incidents/${id}`), enabled: Boolean(id) })
  const refresh = useRefresh()
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [evidenceType, setEvidenceType] = useState('note')
  const [assignee, setAssignee] = useState<string | undefined>()
  const [notice, setNotice] = useState('')
  const operators = useQuery<PageRecord[]>({ queryKey: ['operators'], queryFn: () => read('/api/v1/operators'), enabled: ['ADM', 'ANA'].includes(user.role) })
  const backupRecords = useQuery<PageRecord[]>({ queryKey: ['backup-records'], queryFn: () => read('/api/v1/backup-records'), enabled: ['ADM', 'ANA', 'OPS'].includes(user.role) })
  const recoveryTests = useQuery<PageRecord[]>({ queryKey: ['recovery-tests'], queryFn: () => read('/api/v1/recovery-tests'), enabled: ['ADM', 'ANA', 'OPS'].includes(user.role) })
  const transitions: Record<string, string[]> = { open: ['investigating'], investigating: ['contained', 'recovering', 'resolved'], contained: ['recovering', 'resolved'], recovering: ['resolved'], resolved: ['closed', 'investigating'], closed: ['investigating'] }
  const transition = async (status: string) => {
    try { await write(`/api/v1/incidents/${id}/transition`, 'POST', { to_status: status, reason: reason || undefined, version: query.data?.version }); setReason(''); setNotice('Transisi insiden tersimpan.'); await refresh() } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const assign = async (event: FormEvent) => {
    event.preventDefault()
    try { await write(`/api/v1/incidents/${id}/assignment`, 'POST', { assignee_id: assignee || null, reason: 'Perubahan penugasan melalui detail insiden.', version: query.data?.version }); setNotice('Penugasan insiden diperbarui.'); await refresh() } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const addNote = async (event: FormEvent) => {
    event.preventDefault()
    try { await write(`/api/v1/incidents/${id}/activities`, 'POST', { note }); setNote(''); setNotice('Catatan ditambahkan ke timeline.'); await refresh() } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const addEvidence = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const form = event.currentTarget; const values = new FormData(form)
    const body = evidenceType === 'note' ? { type: 'note', note: values.get('note') } : evidenceType === 'backup' ? { type: 'backup', backup_record_id: values.get('backup_record_id') } : { type: 'recovery_test', recovery_test_id: values.get('recovery_test_id') }
    try { await write(`/api/v1/incidents/${id}/evidence`, 'POST', body); form.reset(); setEvidenceType('note'); setNotice('Bukti tersimpan pada timeline insiden.'); await refresh() } catch (error) { setNotice(getErrorMessage(error)) }
  }
  if (query.isPending || query.error) return <><PageHeading page="incidents" /><Panel title="Detail insiden"><PageState loading={query.isPending} error={query.error} /></Panel></>
  const choices = transitions[String(query.data.status)] ?? []
  return <>
    <PageHeading page="incident-detail"><Link className="button button-subtle" to="/incidents"><ArrowLeft size={15} /> Semua insiden</Link></PageHeading>
    {notice && <div className="inline-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Tutup"><XCircle size={15} /></button></div>}
    <div className="incident-header panel"><div><span className="eyebrow">INSIDEN · {fmt(query.data.id)}</span><h2>{fmt(query.data.title)}</h2><p>{fmt(query.data.category)} · {fmt(query.data.environment)}</p></div><div className="incident-status"><Status value={query.data.severity} /><Status value={query.data.status} /></div></div>
    <div className="dashboard-grid detail-columns">
      <Panel title="Informasi insiden" subtitle="Pemilik dan aset terdampak">
        <div className="detail-grid"><DetailItem label="Severity" value={titleCase(query.data.severity)} /><DetailItem label="Penanggung jawab" value={fmt((query.data.owner as PageRecord | null)?.name, 'Belum ditugaskan')} /><DetailItem label="Pelapor" value={fmt(query.data.reported_by)} /><DetailItem label="Versi" value={fmt(query.data.version)} /></div>
        <p className="detail-note">{fmt(query.data.severity_reason)}</p>
        <div className="linked-assets"><b>Aset terdampak</b>{(query.data.assets as PageRecord[]).length ? (query.data.assets as PageRecord[]).map((asset) => <Status key={String(asset.id)} value="muted" label={String(asset.name)} />) : <span className="muted-text">Belum ada aset yang dihubungkan.</span>}</div>
        {['ADM', 'ANA'].includes(user.role) && <form className="assignment-form" onSubmit={assign}><Field label="Tugaskan kepada"><select value={assignee ?? String((query.data.owner as PageRecord | null)?.publicId ?? '')} onChange={(event) => setAssignee(event.target.value)}><option value="">Belum ditugaskan</option>{(operators.data ?? []).map((operator) => <option value={String(operator.publicId)} key={String(operator.publicId)}>{String(operator.name)} · {String((operator.role as PageRecord).key)}</option>)}</select></Field><button className="button button-subtle" disabled={operators.isPending}>Simpan penugasan</button></form>}
      </Panel>
      <Panel title="Progres penanganan" subtitle="Transisi memerlukan izin dan versi terbaru.">
        <div className="incident-timeline">{['open', 'investigating', 'contained', 'recovering', 'resolved', 'closed'].map((step) => <span className={step === query.data.status ? 'timeline-current' : ''} key={step}><i />{titleCase(step)}</span>)}</div>
        {choices.length > 0 && ['ADM', 'ANA'].includes(user.role) && <div className="transition-actions"><Field label="Catatan transisi"><input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Alasan untuk status selesai wajib diisi" /></Field><div className="button-row">{choices.map((status) => <button className="button button-secondary" key={status} onClick={() => void transition(status)}>{titleCase(status)} <ArrowRight size={14} /></button>)}</div></div>}
      </Panel>
    </div>
    <Panel title="Timeline aktivitas" subtitle="Catatan operator dan perubahan status bertanggal.">
      {['ADM', 'ANA', 'OPS'].includes(user.role) && <form className="activity-form" onSubmit={addNote}><Field label="Catatan operator"><input value={note} onChange={(event) => setNote(event.target.value)} minLength={3} maxLength={1000} placeholder="Tambahkan catatan yang sudah disamarkan…" /></Field><button className="button button-secondary" disabled={!note.trim()}>Tambah catatan</button></form>}
      <DataTable columns={['Waktu', 'Tindakan', 'Petugas', 'Catatan']} rows={(query.data.activities as PageRecord[]).map((entry) => [dateTime(entry.at), titleCase(entry.action), fmt(entry.actor), fmt(entry.reason)])} empty="Belum ada aktivitas." />
    </Panel>
    <Panel title="Bukti insiden" subtitle="Simpan catatan atau rujukan backup dan uji pemulihan yang sudah terverifikasi.">
      {['ADM', 'ANA', 'OPS'].includes(user.role) && <form className="evidence-form" onSubmit={addEvidence}><Field label="Jenis bukti"><select value={evidenceType} onChange={(event) => setEvidenceType(event.target.value)}><option value="note">Catatan</option><option value="backup">Backup terverifikasi</option><option value="recovery_test">Uji pemulihan selesai</option></select></Field>{evidenceType === 'note' ? <Field label="Catatan tersanitasi"><input name="note" minLength={3} maxLength={1000} required /></Field> : evidenceType === 'backup' ? <Field label="Backup"><select name="backup_record_id" required defaultValue=""><option value="">Pilih backup</option>{(backupRecords.data ?? []).filter((record) => record.status === 'succeeded' && record.verificationStatus === 'verified').map((record) => <option key={String(record.publicId)} value={String(record.publicId)}>{String(record.publicId).slice(0, 10)} · {dateTime(record.finishedAt)}</option>)}</select></Field> : <Field label="Uji pemulihan"><select name="recovery_test_id" required defaultValue=""><option value="">Pilih uji selesai</option>{(recoveryTests.data ?? []).filter((record) => record.status === 'completed').map((record) => <option key={String(record.publicId)} value={String(record.publicId)}>{String(record.publicId).slice(0, 10)} · {titleCase(record.outcome)}</option>)}</select></Field>}<button className="button button-secondary">Tambahkan bukti</button></form>}
      <DataTable columns={['Jenis', 'Rujukan/catatan', 'Status bukti', 'Petugas', 'Waktu']} rows={(query.data.evidence as PageRecord[]).map((entry) => [titleCase(entry.type), fmt(entry.note, fmt(entry.backup_id, fmt(entry.recovery_test_id))), fmt(entry.backup_status, fmt(entry.recovery_outcome, 'Tersimpan')), fmt(entry.author), dateTime(entry.at)])} empty="Belum ada bukti yang ditautkan." />
    </Panel>
  </>
}
