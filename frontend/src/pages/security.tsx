import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Bell, CircleAlert, Shield, SlidersHorizontal, XCircle } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { User, PageRecord } from '../app/model'
import { read, write, fmt, dateTime, titleCase, getErrorMessage, LIVE_REFRESH_MS } from '../app/model'
import { useEnvironment } from '../app/environment'
import { useRefresh } from '../app/hooks'
import { PageHeading, Panel, PageState, Status, Kpi, DataTable, Field } from '../components/shared'

import { WebsiteTrafficPanel } from '../components/website-traffic'

function evidenceText(alert: PageRecord) {
  const evidence = alert.evidence && typeof alert.evidence === 'object' ? alert.evidence as PageRecord : {}
  if (alert.category === 'security.http_traffic_anomaly') {
    const trigger = evidence.trigger_window && typeof evidence.trigger_window === 'object' ? evidence.trigger_window as PageRecord : evidence
    return `${trigger.website ? String(trigger.website) + " · " : ""}${fmt(trigger.request_count, '0')} request · ${trigger.detection_reason === 'request_burst' ? 'lonjakan trafik' : `${fmt(trigger.error_5xx_count, '0')} error 5xx (${fmt(trigger.error_rate_percent, '0')}%)`}`
  }
  if (alert.category === 'security.password_spray') return `${fmt(evidence.failed_attempts, '0')} percobaan · ${fmt(evidence.distinct_accounts, '0')} akun berbeda`
  return '—'
}

function SecuritySourcesPanel({ sources, loading, error }: { sources: PageRecord[]; loading: boolean; error: unknown }) {
  const apache = sources.find((source) => source.key === 'apache_access_log')
  const login = sources.find((source) => source.key === 'cyberwatch_login')
  return <div className="source-grid">
    <Panel title="Sumber trafik" subtitle="Jendela satu menit dari Apache access log; tidak menyimpan IP mentah.">
      {loading || error ? <PageState loading={loading} error={error} /> : <div className="source-summary">
        <Status value={apache?.status} label={apache?.status === 'waiting' ? 'Menunggu log Apache' : undefined} />
        <p>{fmt(apache?.asset, 'Aset belum mengirim data')} · terakhir diterima {dateTime(apache?.last_seen_at)}</p>
        <p>{fmt(apache?.requests_last_hour, '0')} request dan {fmt(apache?.errors_5xx_last_hour, '0')} error 5xx dalam satu jam.</p>
        <p>HMPS dan Proxmox belum mengirim access log website ke CyberWatch; trafiknya belum tampil di tabel.</p>
      </div>}
    </Panel>
    <Panel title="Sumber autentikasi" subtitle="Login yang dicatat oleh endpoint autentikasi CyberWatch.">
      {loading || error ? <PageState loading={loading} error={error} /> : <div className="source-summary">
        <Status value={login?.status} label={login?.status === 'connected' ? 'API CyberWatch aktif' : undefined} />
        <p>Event terakhir {dateTime(login?.last_event_at)}.</p>
        <p>{fmt(login?.failed_last_hour, '0')} login gagal dan {fmt(login?.succeeded_last_hour, '0')} berhasil dalam satu jam.</p>
        <p>Login website dan SSH di HMPS atau Proxmox belum tercakup; sumber log autentikasinya belum dihubungkan.</p>
      </div>}
    </Panel>
  </div>
}

export function SecurityPage() {
  const { environmentId } = useEnvironment()
  const [filters, setFilters] = useState({ search: '', category: '', source: '', from: '', to: '' })
  const sourceQuery = useQuery<{ sources: PageRecord[] }>({ queryKey: ['security-sources', environmentId], queryFn: () => read(`/api/v1/security/sources?environment_id=${encodeURIComponent(environmentId)}`), refetchInterval: LIVE_REFRESH_MS, enabled: Boolean(environmentId) })
  const query = useQuery<PageRecord[]>({ queryKey: ['events', environmentId, filters], queryFn: () => {
    const params = new URLSearchParams({ environment_id: environmentId, page_size: '100' })
    if (filters.search.trim()) params.set('search', filters.search.trim())
    if (filters.category) params.set('category', filters.category)
    if (filters.source) params.set('source', filters.source)
    if (filters.from) params.set('from', `${filters.from}T00:00:00.000Z`)
    if (filters.to) params.set('to', `${filters.to}T23:59:59.999Z`)
    return read(`/api/v1/events?${params}`)
  }, enabled: Boolean(environmentId) })
  const sourceNames = Array.from(new Set((query.data ?? []).map((event) => String(event.source))))
  const buckets = useMemo(() => {
    const counts = new Map<string, number>()
    for (const event of query.data ?? []) counts.set(String(event.category), (counts.get(String(event.category)) ?? 0) + 1)
    return Array.from(counts, ([category, count]) => ({ category, count }))
  }, [query.data])
  const rows = (query.data ?? []).map((event) => [<b key={`${String(event.id)}-category`}>{fmt(event.category)}</b>, fmt(event.source), fmt(event.asset), fmt(event.actor_ref, 'Disamarkan/tidak tersedia'), dateTime(event.observed_at), <span key={`${String(event.id)}-received`} className="muted-text">{dateTime(event.received_at)}</span>])
  return <><PageHeading page="security" /><WebsiteTrafficPanel key={environmentId} environmentId={environmentId} /><SecuritySourcesPanel sources={sourceQuery.data?.sources ?? []} loading={sourceQuery.isPending} error={sourceQuery.error} /><div className="kpi-grid kpi-grid-three"><Kpi label="Event diterima" value={query.data?.length ?? 'N/A'} detail="Record tersimpan pada filter ini" icon={Shield} /><Kpi label="Kategori teramati" value={buckets.length} detail="Kategori berasal dari event yang ada" icon={SlidersHorizontal} /><Kpi label="Sumber" value={sourceNames.length ? sourceNames.map(titleCase).join(', ') : 'N/A'} detail="Sumber pada lingkungan terpilih" icon={Activity} /></div><Panel title="Filter event" subtitle="Kategori, sumber, aktor tersamarkan, aset, dan waktu diterima server."><div className="filter-grid"><Field label="Cari kategori, aktor, atau aset"><input aria-label="Cari event" value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} maxLength={100} placeholder="Cari event…" /></Field><Field label="Kategori"><select value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })}><option value="">Semua kategori</option>{Array.from(new Set((query.data ?? []).map((event) => String(event.category)))).map((category) => <option key={category} value={category}>{titleCase(category)}</option>)}</select></Field><Field label="Sumber"><select value={filters.source} onChange={(event) => setFilters({ ...filters, source: event.target.value })}><option value="">Semua sumber</option><option value="agent">Agent</option><option value="application">Aplikasi</option></select></Field><Field label="Dari"><input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></Field><Field label="Sampai"><input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></Field><button className="button button-subtle" onClick={() => setFilters({ search: '', category: '', source: '', from: '', to: '' })}>Bersihkan filter</button></div></Panel><div className="dashboard-grid"><Panel title="Event menurut kategori" subtitle="Jumlah record sesuai filter · tanpa interpolasi"><div className="mini-chart">{buckets.length ? <ResponsiveContainer width="100%" height="100%"><AreaChart data={buckets}><CartesianGrid stroke="#28242a" vertical={false} /><XAxis dataKey="category" tick={{ fill: '#a8a2aa', fontSize: 10 }} axisLine={false} tickLine={false} /><YAxis allowDecimals={false} tick={{ fill: '#a8a2aa', fontSize: 10 }} axisLine={false} tickLine={false} /><Tooltip contentStyle={{ background: '#1b181c', border: '1px solid #3a343b', borderRadius: 9 }} /><Area type="monotone" dataKey="count" stroke="#F05270" fill="#881C30" fillOpacity={0.33} /></AreaChart></ResponsiveContainer> : <PageState empty>Belum ada event keamanan yang diterima.</PageState>}</div></Panel><Panel title="Cakupan data" subtitle="Event pada lingkungan yang dipilih"><div className="coverage-content"><div className="category-total"><strong>{query.data?.length ?? '—'}</strong><span>record tersimpan</span></div><div className="panel-footnote">Aktor dan metadata sensitif ditampilkan dengan redaksi sesuai kebijakan.</div></div></Panel></div><Panel title="Event terbaru" subtitle="Urutan waktu observasi · semua waktu ditampilkan Asia/Jakarta"><DataTable columns={['Kategori', 'Sumber', 'Aset', 'Aktor', 'Terjadi', 'Diterima']} rows={rows} loading={query.isPending} error={query.error} empty="Belum ada event. Data akan muncul dari sumber yang mengirim event." /></Panel></>
}

export function AlertsPage({ user }: { user: User }) {
  const { environmentId } = useEnvironment()
  const [filters, setFilters] = useState({ status: '', severity: '', search: '' })
  const query = useQuery<PageRecord[]>({ queryKey: ['alerts', environmentId, filters], queryFn: () => { const params = new URLSearchParams({ environment_id: environmentId }); for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim()); return read(`/api/v1/alerts?${params}`) }, refetchInterval: LIVE_REFRESH_MS, enabled: Boolean(environmentId) })
  const refresh = useRefresh()
  const [notice, setNotice] = useState('')
  const triage = async (alert: PageRecord, action: string) => {
    let reason: string | undefined
    if (action === 'dismissed') { reason = window.prompt('Alasan menghentikan alert ini?') ?? undefined; if (!reason?.trim()) return }
    try { await write(`/api/v1/alerts/${alert.id}/triage`, 'POST', { action, reason, version: alert.version }); setNotice('Status triage tersimpan.'); await refresh() } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const incident = async (alert: PageRecord) => {
    const website = (alert.evidence as PageRecord | null)?.website
    try { const created = await write<PageRecord>(`/api/v1/alerts/${alert.id}/incident`, 'POST', { title: `${fmt(alert.category)} pada ${fmt(alert.asset)}${website ? ' / ' + String(website).slice(0, 60) : ''}`, category: alert.category, severity: ['high', 'critical'].includes(String(alert.severity)) ? alert.severity : 'medium', severity_reason: `Dibuat dari alert ${alert.id}` }); setNotice('Insiden dibuat dari alert.'); await refresh(); window.location.assign(`/incidents/${created.id}`) } catch (error) { setNotice(getErrorMessage(error)) }
  }
  const rows = (query.data ?? []).map((alert) => [<b key={`${String(alert.id)}-rule`}>{fmt(alert.rule)}</b>, `v${fmt(alert.rule_version)}`, fmt(alert.asset), <Status key={`${String(alert.id)}-severity`} value={alert.severity} />, <Status key={`${String(alert.id)}-status`} value={alert.status} />, <Status key={`${String(alert.id)}-condition`} value={alert.condition} />, fmt(alert.event_count, '0'), evidenceText(alert), dateTime(alert.last_seen_at), <div key={`${String(alert.id)}-actions`} className="row-actions">{['ADM', 'ANA'].includes(user.role) && <><button className="text-action" onClick={() => void triage(alert, 'acknowledged')}>Tinjau</button><button className="text-action" onClick={() => void triage(alert, 'dismissed')}>Abaikan</button><button className="text-action" onClick={() => void incident(alert)}>Buat insiden</button></>}</div>])
  return <><PageHeading page="alerts" /><div className="kpi-grid kpi-grid-three"><Kpi label="Alert aktif" value={query.data?.filter((alert) => alert.condition === 'active' && !['resolved', 'dismissed'].includes(String(alert.status))).length ?? 'N/A'} detail="Condition dan triage adalah status berbeda" icon={Bell} accent /><Kpi label="Kondisi terpicu" value={query.data?.filter((alert) => alert.condition === 'active').length ?? 'N/A'} detail="Dari event terdeduplikasi" icon={CircleAlert} /><Kpi label="Rule aktif" value="Terkonfigurasi" detail="Lihat aturan dan versi pada Aturan Deteksi" icon={SlidersHorizontal} /></div><Panel title="Filter alert" subtitle="Triage, severity, dan kondisi ditampilkan terpisah."><div className="filter-grid"><Field label="Cari aturan, server, atau website"><input aria-label="Cari alert" value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} maxLength={100} /></Field><Field label="Triage"><select value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}><option value="">Semua status</option>{['new', 'acknowledged', 'confirmed', 'dismissed', 'resolved'].map((status) => <option key={status} value={status}>{titleCase(status)}</option>)}</select></Field><Field label="Severity"><select value={filters.severity} onChange={(event) => setFilters({ ...filters, severity: event.target.value })}><option value="">Semua severity</option>{['low', 'medium', 'high', 'critical'].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}</select></Field></div></Panel>{notice && <div className="inline-notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Tutup"><XCircle size={15} /></button></div>}<Panel title="Antrean triage" subtitle="Episode duplikat digabung pada rule dan jendela yang sama."><DataTable columns={['Aturan', 'Versi', 'Aset', 'Severity', 'Triage', 'Kondisi', 'Event', 'Bukti ringkas', 'Terakhir terlihat', 'Tindakan']} rows={rows} loading={query.isPending} error={query.error} empty="Belum ada alert yang cocok untuk sumber ini." /></Panel></>
}
