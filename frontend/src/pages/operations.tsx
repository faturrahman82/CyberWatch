import type * as React from 'react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Activity, ArrowDownToLine, ArrowRight, Bell, Copy, Database, Plus, RefreshCw, Server, Shield, ShieldAlert, XCircle } from 'lucide-react'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { type ApiEnvelope } from '../lib/api'
import type { User, PageRecord } from '../app/model'
import { read, readEnvelope, write, fmt, dateTime, percent, titleCase, getErrorMessage, LIVE_REFRESH_MS } from '../app/model'
import { useEnvironment } from '../app/environment'
import { useRefresh } from '../app/hooks'
import { PageHeading, Panel, PageState, Status, Kpi, DataTable, PageControls, Field, DetailItem } from '../components/shared'
import { MonitorInventoryPanel, useMonitorInventory } from '../components/monitor-inventory'

import { WebsiteTrafficPanel } from '../components/website-traffic'

import { ExternalServerMonitor, useExternalServers } from '../components/external-server-monitor'

export function OverviewPage() {
  const { environmentId, environmentName, source } = useEnvironment()
  const query = useQuery<PageRecord>({ queryKey: ['overview', environmentId], queryFn: () => read(`/api/v1/overview?environment_id=${environmentId}`), refetchInterval: LIVE_REFRESH_MS, enabled: Boolean(environmentId) })
  const monitors = useMonitorInventory(environmentId, source)
  const snapshot = query.data
  const chart = Array.isArray(snapshot?.metrics) ? snapshot.metrics as PageRecord[] : []
  const pointCount = chart.filter((point) => Number(point.samples) > 0).length
  const latestUpdate = [snapshot?.last_updated_at, monitors.latestSampleAt].filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))).sort((left, right) => Date.parse(right) - Date.parse(left))[0]
  const monitorBreakdown = `${monitors.agentAssetCount} aset agent · ${monitors.hmpsCount} HMPS · ${monitors.proxmoxCount} Proxmox`
  const hasAgents = Number(snapshot?.total_agents ?? 0) > 0
  return <>
    <PageHeading page="overview" hint={source === 'demo' ? 'Demo · sumber terpisah dari operasi lab.' : undefined}><button className="button button-subtle" onClick={() => void query.refetch()}><RefreshCw size={14} /> Perbarui</button></PageHeading>
    <div className="source-note"><span className={`source-dot ${source === 'live' ? 'source-live' : 'source-demo'}`} />{source === 'live' ? `Data langsung · ${snapshot?.environment_name ?? environmentName}` : `Demo · ${environmentName} · Data ilustratif` }<span className="note-separator" />Pembaruan terakhir: {dateTime(latestUpdate)}</div>
    <div className="kpi-grid kpi-grid-four">
      <Kpi label="Sumber daya terpantau" value={monitors.loading ? '…' : monitors.resourceCount} detail={source === 'live' ? monitorBreakdown : 'Aset pada Demo · Data ilustratif'} icon={Server} />
      <Kpi label="Integrasi merespons" value={source === 'live' ? monitors.external.isPending ? '…' : `${monitors.integrationOnlineCount} / 2` : '—'} detail={source === 'live' ? monitors.integrationDetails : 'Sumber live dipisahkan dari Demo'} icon={Activity} accent />
      <Kpi label="Alert prioritas" value={fmt(snapshot?.critical_alerts, 'N/A')} detail="Alert CyberWatch · metrik eksternal tidak otomatis menjadi alert" icon={ShieldAlert} />
      <Kpi label="Insiden terbuka" value={fmt(snapshot?.open_incidents, 'N/A')} detail="Insiden dari alur triage CyberWatch" icon={Bell} />
    </div>
    {query.isPending || query.error ? <div className="panel"><PageState loading={query.isPending} error={query.error} /></div> : <>
      <WebsiteTrafficPanel key={environmentId} environmentId={environmentId} />
    <div className="dashboard-grid">
        <Panel className="chart-panel" title="Riwayat pemakaian agent" subtitle={`Rata-rata per 5 menit dari sampel agent internal · ${pointCount} bucket berisi data`} action={<span className="chart-window">12 jam terakhir</span>}>
          {pointCount ? <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><LineChart data={chart} margin={{ top: 10, right: 14, left: -16, bottom: 0 }}><CartesianGrid stroke="#272329" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="at" tickFormatter={(value) => new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).format(new Date(value))} tick={{ fill: '#8d8790', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} /><YAxis domain={[0, 100]} tick={{ fill: '#8d8790', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(value) => `${value}%`} /><Tooltip contentStyle={{ background: '#1b181c', border: '1px solid #3a343b', borderRadius: 9, color: '#f5f3f5' }} labelFormatter={(value) => dateTime(value)} formatter={(value, name) => [`${Number(value).toFixed(1)}%`, name]} /><Legend verticalAlign="top" align="right" height={34} iconType="circle" wrapperStyle={{ fontSize: 11, color: '#b7b1b9' }} /><Line type="monotone" dataKey="cpu" name="CPU" stroke="#8EBBFF" strokeWidth={2.1} dot={pointCount === 1 ? { r: 3 } : false} connectNulls={false} /><Line type="monotone" dataKey="memory" name="Memori" stroke="#C5A4FA" strokeWidth={2} dot={pointCount === 1 ? { r: 3 } : false} connectNulls={false} /><Line type="monotone" dataKey="disk" name="Disk" stroke="#F2C46F" strokeWidth={2} dot={pointCount === 1 ? { r: 3 } : false} connectNulls={false} /></LineChart></ResponsiveContainer></div> : <div className="chart-empty"><span className="empty-mark"><Activity size={18} /></span><b>{monitors.resourceCount ? 'Belum ada riwayat agent internal' : 'Belum ada sampel metrik'}</b><p>{monitors.resourceCount ? 'Sumber HMPS dan Proxmox tetap tampil di inventaris serta grafik masing-masing.' : 'Data riwayat muncul setelah agent host mengirim pengukuran nyata.'}</p><Link to={monitors.resourceCount ? '/monitoring' : '/assets'}>{monitors.resourceCount ? 'Lihat semua sumber monitor' : 'Lihat pendaftaran agent'} <ArrowRight size={14} /></Link></div>}
        </Panel>
        <Panel title="Cakupan agent internal" subtitle="Heartbeat CyberWatch · status HMPS dan Proxmox ditampilkan terpisah">
          <div className="coverage-content"><div className="coverage-ring" style={{ '--coverage': `${hasAgents ? Number(snapshot?.coverage ?? 0) : 0}%` } as React.CSSProperties}><div><strong>{hasAgents ? `${fmt(snapshot?.coverage, '0')}%` : 'N/A'}</strong><small>{hasAgents ? 'cakupan' : 'belum ada agent'}</small></div></div><div className="coverage-legend"><span><i className="legend-dot legend-green" />Agent aktif<b>{fmt(snapshot?.online_agents, '0')}</b></span><span><i className="legend-dot legend-amber" />Terlambat<b>{fmt(snapshot?.stale_agents, '0')}</b></span><span><i className="legend-dot legend-red" />Offline<b>{fmt(snapshot?.offline_agents, '0')}</b></span><span><i className="legend-dot legend-gray" />Belum diketahui<b>{fmt(snapshot?.unknown_agents, '0')}</b></span></div></div>
          <div className="panel-footnote">Agent dan layanan dinilai terpisah. Data kosong tidak dihitung sebagai sehat.</div>
        </Panel>
      </div>
      <ExternalMonitoringPanel source={source} />
      <MonitorInventoryPanel environmentId={environmentId} source={source} />
      <Panel title="Ringkasan operasional" subtitle="Nilai dihitung dari record lab yang tersedia.">
        <div className="summary-strip"><SummaryLink to="/monitoring" icon={<Activity size={17} />} label="Sumber monitor" value={`${monitors.resourceCount} sumber daya dipantau`} /><SummaryLink to="/security" icon={<Shield size={17} />} label="Event keamanan" value="Buka event terbaru" /><SummaryLink to="/backups" icon={<Database size={17} />} label="Cadangan lab" value="Periksa eksekusi terakhir" /><SummaryLink to="/reports" icon={<ArrowDownToLine size={17} />} label="Laporan" value="Atur rentang analisis" /></div>
      </Panel>
    </>}
  </>
}

function SummaryLink({ to, icon, label, value }: { to: string; icon: ReactNode; label: string; value: string }) { return <Link to={to} className="summary-link"><span className="summary-icon">{icon}</span><span><small>{label}</small><b>{value}</b></span><ArrowRight size={15} /></Link> }

function ExternalMonitoringPanel({ source }: { source: string }) {
  const query = useQuery<PageRecord>({
    queryKey: ['external-monitoring'],
    queryFn: () => read('/api/v1/integrations/monitoring'),
    enabled: source === 'live',
    refetchInterval: LIVE_REFRESH_MS,
  })
  const hmps = query.data?.hmps as PageRecord | undefined
  const hmpsMetrics = hmps?.metrics as PageRecord | undefined
  const cpu = hmpsMetrics?.cpu as PageRecord | undefined
  const memory = hmpsMetrics?.memory as PageRecord | undefined
  const disk = hmpsMetrics?.disk as PageRecord | undefined
  const network = hmpsMetrics?.network as PageRecord | undefined
  const pve = query.data?.proxmox as PageRecord | undefined
  const pveData = pve?.data as PageRecord | undefined
  const node = pveData?.node as PageRecord | undefined
  const thermal = pveData?.thermal as PageRecord | undefined
  const container = pveData?.container as PageRecord | undefined
  const storage = pveData?.storage as PageRecord | undefined
  const endpoints = pve?.endpoints as Record<string, unknown> | undefined
  const history = Array.isArray(hmps?.history) ? hmps.history as PageRecord[] : []
  const proxmoxHistory = Array.isArray(pve?.history) ? pve.history as PageRecord[] : []
  const sensors = thermal?.sensors && typeof thermal.sensors === 'object' ? Object.entries(thermal.sensors as Record<string, unknown>) : []

  return <>
    <Panel title="Sumber monitoring eksternal" subtitle="Kredensial berada di backend. Status dan waktu pembaruan ditampilkan bersama nilai.">
      {source === 'demo' ? <PageState empty>Data HMPS dan Proxmox tidak dicampur ke lingkungan Demo · Data ilustratif.</PageState> : query.isPending || query.error ? <PageState loading={query.isPending} error={query.error} /> : <div className="external-grid">
        <section className="external-source-card" aria-label="Monitoring HMPS">
          <div className="external-source-heading"><div><b>HMPS · Host Linux</b><small>Telemetry dari API monitoring teman</small></div><Status value={hmps?.state} /></div>
          {hmpsMetrics ? <>
            <div className="external-stat-grid">
              <ExternalStat label="CPU" value={percent(cpu?.usagePercent)} />
              <ExternalStat label="Memori" value={percent(memory?.usedPercent)} />
              <ExternalStat label="Disk" value={percent(disk?.usedPercent)} />
              <ExternalStat label="CPU load 1m" value={fmt(cpu?.load1, 'N/A')} />
            </div>
            <div className="external-source-foot">{fmt(cpu?.model, 'Model CPU belum diketahui')} · {fmt(cpu?.cores, 'N/A')} core · diterima {dateTime(hmps?.lastSuccessAt)}</div>
            <div className="external-source-foot">Jaringan masuk {formatRate(network?.receiveBytesPerSecond)} · keluar {formatRate(network?.transmitBytesPerSecond)}</div>
          </> : <PageState empty>Belum ada telemetry HMPS yang berhasil diterima.</PageState>}
        </section>
        <section className="external-source-card" aria-label="Monitoring Proxmox">
          <div className="external-source-heading"><div><b>Proxmox · Node home</b><small>Cluster, host, suhu, CT 101, dan local-lvm</small></div><Status value={pve?.state} /></div>
          {pveData ? <>
            <div className="external-stat-grid">
              <ExternalStat label="Suhu CPU" value={thermal?.cpuCelsius == null ? 'N/A' : `${fmt(thermal.cpuCelsius)} °C`} />
              <ExternalStat label="CPU node" value={percent(node?.cpuPercent)} />
              <ExternalStat label="CT 101" value={fmt(container?.status, 'N/A')} />
              <ExternalStat label="local-lvm" value={percent(storage?.usedPercent)} />
            </div>
            <div className="external-sensors">{sensors.map(([name, value]) => <span key={name}>{name}<b>{value == null ? 'N/A' : `${fmt(value)} °C`}</b></span>)}</div>
            <div className="external-source-foot">Node diperbarui {dateTime(pve?.lastSuccessAt)} · memori {formatBytes(node?.memoryUsedBytes)} / {formatBytes(node?.memoryTotalBytes)}</div>
          </> : <PageState empty>{pve?.state === 'not_configured' ? 'Token Proxmox belum tersedia. Tempelkan token penuh melalui backend/.env untuk mengaktifkan pengambilan data.' : 'Belum ada data Proxmox yang berhasil diterima.'}</PageState>}
          <div className="external-endpoints" aria-label="Status endpoint Proxmox">{['cluster', 'node', 'thermal', 'container', 'storage'].map((key) => <span key={key}>{key}<Status value={endpoints?.[key] ?? pve?.state} /></span>)}</div>
        </section>
      </div>}
    </Panel>
    {source === 'live' && <Panel title="Riwayat host HMPS" subtitle={`Riwayat nyata dari endpoint HMPS · pengambilan CyberWatch setiap ${fmt(query.data?.refreshIntervalSeconds, '15')} detik`}>
      {query.isPending || query.error ? <PageState loading={query.isPending} error={query.error} /> : history.length ? <>
        <p className="chart-accessible-summary">Grafik memperlihatkan pemakaian CPU dan memori pada setiap sampel yang disediakan sumber HMPS.</p>
        <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><LineChart accessibilityLayer data={history} margin={{ top: 10, right: 14, left: -16, bottom: 0 }}><CartesianGrid stroke="#272329" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="at" tickFormatter={(value) => new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).format(new Date(value))} tick={{ fill: '#a4a1a7', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} /><YAxis domain={[0, 100]} tick={{ fill: '#a4a1a7', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(value) => `${value}%`} /><Tooltip contentStyle={{ background: '#1b181c', border: '1px solid #3a343b', borderRadius: 9, color: '#f5f3f5' }} labelFormatter={(value) => dateTime(value)} formatter={(value, name) => [`${Number(value).toFixed(1)}%`, name]} /><Legend verticalAlign="top" align="right" height={34} iconType="circle" wrapperStyle={{ fontSize: 11, color: '#c9c5ca' }} /><Line type="monotone" dataKey="cpu" name="CPU" stroke="#F05270" strokeWidth={2.2} dot={false} connectNulls={false} /><Line type="monotone" dataKey="memory" name="Memori" stroke="#8EBBFF" strokeWidth={2} dot={false} connectNulls={false} /></LineChart></ResponsiveContainer></div>
      </> : <PageState empty>API HMPS belum menyediakan titik riwayat.</PageState>}
    </Panel>}
    {source === 'live' && proxmoxHistory.length > 0 && <Panel title="Riwayat node Proxmox" subtitle="Sampel nyata sejak API CyberWatch berjalan · dikumpulkan setiap 15 detik">
      <p className="chart-accessible-summary">Grafik memperlihatkan pemakaian CPU dalam persen dan suhu CPU dalam derajat Celsius.</p>
      <div className="chart-wrap"><ResponsiveContainer width="100%" height="100%"><LineChart accessibilityLayer data={proxmoxHistory} margin={{ top: 10, right: 14, left: -16, bottom: 0 }}><CartesianGrid stroke="#272329" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="at" tickFormatter={(value) => new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).format(new Date(value))} tick={{ fill: '#a4a1a7', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} /><YAxis yAxisId="percent" domain={[0, 100]} tick={{ fill: '#a4a1a7', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(value) => `${value}%`} /><YAxis yAxisId="temperature" orientation="right" tick={{ fill: '#a4a1a7', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(value) => `${value}°`} /><Tooltip contentStyle={{ background: '#1b181c', border: '1px solid #3a343b', borderRadius: 9, color: '#f5f3f5' }} labelFormatter={(value) => dateTime(value)} formatter={(value, name) => [`${Number(value).toFixed(1)}${name === 'Suhu CPU' ? ' °C' : '%'}`, name]} /><Legend verticalAlign="top" align="right" height={34} iconType="circle" wrapperStyle={{ fontSize: 11, color: '#c9c5ca' }} /><Line yAxisId="percent" type="monotone" dataKey="cpu" name="CPU" stroke="#F05270" strokeWidth={2.2} dot={false} connectNulls={false} /><Line yAxisId="temperature" type="monotone" dataKey="temperature" name="Suhu CPU" stroke="#F2C46F" strokeWidth={2} dot={false} connectNulls={false} /></LineChart></ResponsiveContainer></div>
    </Panel>}
  </>
}

function ExternalStat({ label, value }: { label: string; value: string }) {
  return <div className="external-stat"><small>{label}</small><b>{value}</b></div>
}

function formatBytes(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1 }
  return `${amount.toFixed(unit ? 1 : 0)} ${units[unit]}`
}

function formatRate(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? `${formatBytes(value)}/s` : 'N/A'
}

export function MonitoringPage({ user }: { user: User }) {
  const { environmentId, source } = useEnvironment()
  const [params, setParams] = useSearchParams()
  const requestedAsset = params.get('asset') ?? ''
  const query = useQuery<PageRecord[]>({
    queryKey: ['monitoring', environmentId],
    queryFn: () => read('/api/v1/monitoring?environment_id=' + encodeURIComponent(environmentId)),
    refetchInterval: LIVE_REFRESH_MS,
    enabled: Boolean(environmentId),
  })
  const integrations = useExternalServers(source === 'live')
  const external = new Map((source === 'live' ? integrations.data?.servers ?? [] : []).map((server) => [server.key, server]))
  const assets = query.data ?? []
  const assetId = assets.some((item) => item.id === requestedAsset) ? requestedAsset : ''
  const rows = assets.filter((item) => !assetId || item.id === assetId).map((item) => {
    const provider = external.get(String(item.external_monitor_key))
    const providerMetrics = [provider?.cpuPercent, provider?.memoryPercent, provider?.diskPercent]
    const agentMetrics = [item.cpu_pct, item.ram_pct, item.disk_pct]
    const hasAgentMetrics = agentMetrics.some((value) => typeof value === 'number')
    const hasProviderMetrics = providerMetrics.some((value) => typeof value === 'number')
    const agentFresh = item.agent_status === 'fresh'
    const providerFresh = Boolean(provider && !['stale', 'offline', 'unknown'].includes(provider.status))
    const useProvider = hasProviderMetrics && (!hasAgentMetrics || (!agentFresh && providerFresh))
    const metrics = useProvider ? providerMetrics : agentMetrics
    const sampledAt = useProvider ? provider?.sampledAt : item.metric_at
    const metricSource = useProvider ? provider?.source : hasAgentMetrics ? 'Agent CyberWatch' : '—'
    const services = item.services as PageRecord[]
    const id = String(item.id)
    return [
      <b key={id + '-name'}>{fmt(item.name)}</b>,
      titleCase(provider?.kind ?? item.type),
      <Status key={id + '-agent'} value={item.agent_status}
        label={item.external_monitor_key && !item.agent_seen_at ? 'Belum ada heartbeat' : undefined} />,
      percent(metrics[0]), percent(metrics[1]), percent(metrics[2]),
      <div key={id + '-source'} className="service-stack">
        <small>{metricSource}</small>
        {useProvider && !providerFresh && <Status value={provider?.status} />}
      </div>,
      dateTime(sampledAt),
      <div key={id + '-services'} className="service-stack">{services.length ? services.map((service) =>
        <span key={String(service.id)}>
          <small>{fmt(service.name)}</small><Status value={service.status} />
          {service.status === 'unknown' && Boolean(service.last_known_status) && <><small>Terakhir</small><Status value={service.last_known_status} /></>}
        </span>) : <small>Belum ada probe</small>}</div>,
    ]
  })
  return <>
    <PageHeading page="monitoring">
      <Field label="Server"><select value={assetId} onChange={(event) => setParams(event.target.value ? { asset: event.target.value } : {})}>
        <option value="">Semua server</option>
        {assets.map((item) => <option key={String(item.id)} value={String(item.id)}>{fmt(item.name)}</option>)}
      </select></Field>
    </PageHeading>
    <Panel title="Host terpantau" subtitle="CPU, memori, dan disk mengikuti kolom Sumber metrik. Status agent dan probe ditampilkan terpisah.">
      <DataTable columns={['Aset', 'Jenis', 'Agent', 'CPU', 'Memori', 'Disk', 'Sumber metrik', 'Sampel terakhir', 'Layanan']}
        rows={rows} loading={query.isPending} error={query.error} empty="Belum ada aset atau sampel pada lingkungan ini." />
      {source === 'live' && integrations.isError && <p className="monitor-source-warning">Metrik HMPS dan Proxmox gagal dimuat.</p>}
    </Panel>
    <WebsiteTrafficPanel key={environmentId + assetId} environmentId={environmentId} assetId={assetId} />
    {source === 'live' && <ExternalServerMonitor environmentId={environmentId} assets={assets} assetId={assetId} canRegister={user.role === 'ADM'} />}
    {!assetId && <ExternalMonitoringPanel source={source} />}
  </>
}

export function AssetsPage({ user }: { user: User }) {
  const { environmentId } = useEnvironment()
  const [params] = useSearchParams()
  const [search, setSearch] = useState('')
  const [assetFilters, setAssetFilters] = useState({ type: '', criticality: '' })
  const [page, setPage] = useState(1)
  const pageSize = 25
  const [selected, setSelected] = useState(() => params.get('asset') ?? '')
  const [showCreate, setShowCreate] = useState(false)
  const [editing, setEditing] = useState(false)
  const [agentToken, setAgentToken] = useState('')
  const [message, setMessage] = useState('')
  const query = useQuery<ApiEnvelope<PageRecord[]>>({ queryKey: ['assets', environmentId, search, assetFilters, page], queryFn: () => { const params = new URLSearchParams({ environment_id: environmentId, page: String(page), page_size: String(pageSize) }); if (search.trim()) params.set('search', search.trim()); if (assetFilters.type) params.set('type', assetFilters.type); if (assetFilters.criticality) params.set('criticality', assetFilters.criticality); return readEnvelope(`/api/v1/assets?${params}`) }, enabled: Boolean(environmentId) })
  const detail = useQuery<PageRecord>({ queryKey: ['asset', selected], queryFn: () => read(`/api/v1/assets/${selected}`), refetchInterval: LIVE_REFRESH_MS, enabled: Boolean(selected) })
  const refresh = useRefresh()
  const rows = (query.data?.data ?? []).map((asset) => [<button key={String(asset.id)} className="table-link" onClick={() => { setSelected(String(asset.id)); setAgentToken('') }}><b>{fmt(asset.name)}</b></button>, titleCase(asset.type), titleCase(asset.criticality), fmt(asset.location, 'Belum diatur'), <Status key={`${String(asset.id)}-agent`} value={asset.agent_status} />, fmt(asset.services, '0'), dateTime(asset.agent_seen_at)])
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const values = new FormData(event.currentTarget)
    try { await write('/api/v1/assets', 'POST', { name: values.get('name'), type: values.get('type'), criticality: values.get('criticality'), location: values.get('location'), environment_id: environmentId }); setMessage('Aset tersimpan.'); setShowCreate(false); await refresh() } catch (error) { setMessage(getErrorMessage(error)) }
  }
  const enroll = async () => {
    try { const token = await write<PageRecord>(`/api/v1/assets/${selected}/agents`, 'POST', { name: `Agent ${String(detail.data?.name ?? 'lab')}` }); setAgentToken(String(token.token)); setMessage('Kredensial agent dibuat. Salin sekarang; token hanya muncul sekali.') } catch (error) { setMessage(getErrorMessage(error)) }
  }
  const updateAsset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const values = new FormData(event.currentTarget)
    try { await write(`/api/v1/assets/${selected}`, 'PATCH', { name: values.get('name'), type: values.get('type'), criticality: values.get('criticality'), location: values.get('location') || null }); setEditing(false); setMessage('Perubahan aset disimpan dan tercatat.'); await refresh() } catch (error) { setMessage(getErrorMessage(error)) }
  }
  const archiveAsset = async () => {
    if (!window.confirm('Arsipkan aset ini? Agent akan dicabut dan layanan dinonaktifkan; histori tetap tersimpan.')) return
    try { await write(`/api/v1/assets/${selected}/archive`, 'POST', {}); setSelected(''); setMessage('Aset diarsipkan. Histori tetap tersedia di catatan operasional.'); await refresh() } catch (error) { setMessage(getErrorMessage(error)) }
  }
  const addService = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    try {
      await write('/api/v1/assets/' + selected + '/services', 'POST', {
        name: values.get('name'),
        probe_config_key: values.get('probe_config_key'),
      })
      form.reset()
      setMessage('Layanan terdaftar. Tambahkan kode yang sama pada tcp_probes di konfigurasi agent server.')
      await refresh()
    } catch (error) {
      setMessage(getErrorMessage(error))
    }
  }
  const revokeAgent = async (agentId: string) => {
    if (!window.confirm('Cabut kredensial agent ini? Pengiriman berikutnya akan ditolak.')) return
    try { await write(`/api/v1/agents/${agentId}/revoke`, 'POST', {}); setMessage('Kredensial agent dicabut.'); await refresh() } catch (error) { setMessage(getErrorMessage(error)) }
  }
  return <>
    <PageHeading page="assets">{user.role === 'ADM' && <button className="button button-primary" onClick={() => setShowCreate((value) => !value)}><Plus size={15} /> Tambah aset</button>}</PageHeading>
    {message && <div className="inline-notice" role="status">{message}<button onClick={() => setMessage('')} aria-label="Tutup"><XCircle size={15} /></button></div>}
    {showCreate && <form className="form-panel panel" onSubmit={create}><div className="form-panel-title"><h2>Daftarkan aset</h2><button type="button" className="icon-button" onClick={() => setShowCreate(false)} aria-label="Tutup"><XCircle size={17} /></button></div><div className="form-grid"><Field label="Nama host"><input name="name" required minLength={2} maxLength={120} /></Field><Field label="Jenis"><select name="type"><option value="server">Server</option><option value="database">Database</option><option value="network">Jaringan</option><option value="application">Aplikasi</option><option value="backup">Cadangan</option></select></Field><Field label="Kritikalitas"><select name="criticality"><option value="medium">Sedang</option><option value="low">Rendah</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></Field><Field label="Lokasi"><input name="location" maxLength={120} placeholder="Contoh: Lab lokal" /></Field></div><button className="button button-primary">Simpan aset</button></form>}
    <Panel title="Filter aset" subtitle="Pencarian dan filter hanya menampilkan aset aktif pada environment terpilih."><div className="filter-grid"><Field label="Cari nama aset"><input aria-label="Cari aset" placeholder="Cari nama host…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} /></Field><Field label="Jenis aset"><select value={assetFilters.type} onChange={(event) => { setAssetFilters({ ...assetFilters, type: event.target.value }); setPage(1) }}><option value="">Semua jenis</option>{['server', 'database', 'network', 'application', 'backup'].map((value) => <option value={value} key={value}>{titleCase(value)}</option>)}</select></Field><Field label="Kritikalitas"><select value={assetFilters.criticality} onChange={(event) => { setAssetFilters({ ...assetFilters, criticality: event.target.value }); setPage(1) }}><option value="">Semua tingkat</option>{['low', 'medium', 'high', 'critical'].map((value) => <option value={value} key={value}>{titleCase(value)}</option>)}</select></Field><button className="button button-subtle" onClick={() => { setSearch(''); setAssetFilters({ type: '', criticality: '' }); setPage(1) }}>Bersihkan</button></div></Panel>
    <Panel title="Inventaris aset" subtitle={`${query.data?.total ?? 0} aset · halaman ${query.data?.page ?? page} · lingkungan terpilih`}>
      <DataTable columns={['Nama host', 'Jenis', 'Kritikalitas', 'Lokasi', 'Agent', 'Layanan', 'Heartbeat terakhir']} rows={rows} loading={query.isPending} error={query.error} empty="Tidak ada aset yang cocok." />
      <PageControls page={query.data?.page ?? page} pageSize={pageSize} total={query.data?.total ?? 0} onPage={setPage} />
    </Panel>
    {selected && <Panel title={String(detail.data?.name ?? 'Detail aset')} subtitle="Status agent dan layanan dibaca dari heartbeat serta probe tersimpan." action={<div className="row-actions">{user.role === 'ADM' && detail.data?.source === 'live' && <><button className="text-action" onClick={() => setEditing((value) => !value)}>{editing ? 'Batal edit' : 'Edit aset'}</button><button className="text-action danger-text" onClick={() => void archiveAsset()}>Arsipkan</button></>}<button className="icon-button" onClick={() => setSelected('')} aria-label="Tutup detail"><XCircle size={17} /></button></div>}>
      {detail.isPending || detail.error ? <PageState loading={detail.isPending} error={detail.error} /> : <div className="asset-detail">
        {editing && <form className="form-panel panel" onSubmit={updateAsset}><div className="form-grid"><Field label="Nama host"><input name="name" defaultValue={String(detail.data.name)} required minLength={2} maxLength={120} /></Field><Field label="Jenis"><select name="type" defaultValue={String(detail.data.type)}><option value="server">Server</option><option value="database">Database</option><option value="network">Jaringan</option><option value="application">Aplikasi</option><option value="backup">Cadangan</option></select></Field><Field label="Kritikalitas"><select name="criticality" defaultValue={String(detail.data.criticality)}><option value="low">Rendah</option><option value="medium">Sedang</option><option value="high">Tinggi</option><option value="critical">Kritis</option></select></Field><Field label="Lokasi"><input name="location" defaultValue={String(detail.data.location ?? '')} maxLength={120} /></Field></div><button className="button button-primary">Simpan perubahan</button></form>}
        <div className="detail-grid"><DetailItem label="Jenis aset" value={titleCase(detail.data?.type)} /><DetailItem label="Kritikalitas" value={titleCase(detail.data?.criticality)} /><DetailItem label="Environment" value={fmt(detail.data?.environment)} /><DetailItem label="Status agent" value={<Status value={detail.data?.agent_status} />} /></div>
        <div className="detail-actions">{user.role === 'ADM' && <button className="button button-secondary" onClick={() => void enroll()}><Plus size={14} /> Enroll agent</button>}</div>
        {agentToken && <div className="credential-box"><b>Kredensial ditampilkan satu kali</b><code>{agentToken}</code><button className="button button-subtle" onClick={() => void navigator.clipboard?.writeText(agentToken)}><Copy size={14} /> Salin token</button><p>Letakkan token ini di konfigurasi privat agent; jangan masukkan ke repo atau tiket.</p></div>}
        <Panel title="Agent terdaftar" subtitle="Kredensial terkait hanya pada aset ini."><DataTable columns={['Nama agent', 'Status kredensial', 'Heartbeat terakhir', 'Tindakan']} rows={(detail.data.agents as PageRecord[]).map((agent) => [fmt(agent.name), <Status key={`${String(agent.id)}-status`} value={agent.revoked ? 'revoked' : 'active'} />, dateTime(agent.last_seen_at), user.role === 'ADM' && !agent.revoked ? <button key={`${String(agent.id)}-revoke`} className="text-action danger-text" onClick={() => void revokeAgent(String(agent.id))}>Cabut kredensial</button> : '—'])} empty="Belum ada agent yang di-enroll." /></Panel>
        {user.role === 'ADM' && detail.data?.source === 'live' && <details className="form-panel panel">
          <summary>Tambah layanan TCP</summary>
          <form className="form-grid" onSubmit={addService}>
            <Field label="Nama layanan"><input name="name" placeholder="PostgreSQL" minLength={2} maxLength={120} required /></Field>
            <Field label="Kode probe pada agent"><input name="probe_config_key" placeholder="tcp_postgresql" pattern="tcp_[a-z0-9_]{1,48}" required /></Field>
            <button className="button button-secondary"><Plus size={14} /> Daftarkan layanan</button>
          </form>
        </details>}
        <div className="service-list">{(detail.data?.services as PageRecord[] ?? []).map((service) => <div className="service-row" key={String(service.id)}><span><b>{fmt(service.name)}</b><small>{fmt(service.probeConfigKey)} · {dateTime(service.checkedAt)}</small></span><div><Status value={service.status} />{service.status === 'unknown' && Boolean(service.lastKnownStatus) && <><small>Terakhir </small><Status value={service.lastKnownStatus} /></>}</div></div>)}</div>
        <WebsiteTrafficPanel key={selected} environmentId={environmentId} assetId={selected} />
        <Panel title="Riwayat metrik host" subtitle="Sampel aktual; nilai yang tidak diterima tidak diganti nol."><div className="chart-wrap asset-chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={(detail.data.metrics as PageRecord[]).slice().reverse()} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}><CartesianGrid stroke="#272329" strokeDasharray="3 5" vertical={false} /><XAxis dataKey="at" tickFormatter={(value) => new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).format(new Date(value))} tick={{ fill: '#8d8790', fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={24} /><YAxis domain={[0, 100]} tick={{ fill: '#8d8790', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(value) => `${value}%`} /><Tooltip labelFormatter={(value) => dateTime(value)} /><Legend /><Line type="monotone" dataKey="cpu" name="CPU" stroke="#8EBBFF" dot={false} connectNulls={false} /><Line type="monotone" dataKey="memory" name="Memori" stroke="#C5A4FA" dot={false} connectNulls={false} /><Line type="monotone" dataKey="disk" name="Disk" stroke="#F2C46F" dot={false} connectNulls={false} /></LineChart></ResponsiveContainer></div>{(detail.data.metrics as PageRecord[]).length === 0 && <p className="inline-hint">Belum ada sampel metrik untuk aset ini.</p>}</Panel>
      </div>}
    </Panel>}
  </>
}
