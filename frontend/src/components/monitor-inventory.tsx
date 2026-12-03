import { useQuery } from '@tanstack/react-query'
import { Activity, ChevronDown, Clock3, Globe, Monitor, Server } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import type { PageRecord } from '../app/model'
import { dateTime, fmt, LIVE_REFRESH_MS, percent, read, titleCase, TRAFFIC_DASHBOARD_REFRESH_MS } from '../app/model'
import { DataTable, Panel, PageState, Status } from './shared'
import { useWebsiteTraffic } from './website-traffic'

type InventoryRow = {
  id: string
  name: string
  source: string
  type: string
  status: string
  statusLabel?: string
  cpu: string
  memory: string
  disk: string
  sampledAt: unknown
  href?: string
  traffic?: string
}

function asRecord(value: unknown): PageRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as PageRecord : undefined
}

function ratio(used: unknown, total: unknown) {
  return typeof used === 'number' && typeof total === 'number' && total > 0 ? percent(used / total * 100) : 'N/A'
}

function getInventoryRows(assets: PageRecord[], snapshot: PageRecord | undefined): InventoryRow[] {
  const rows: InventoryRow[] = assets.map((asset) => ({
    id: `asset:${fmt(asset.id)}`,
    name: fmt(asset.name),
    source: asset.external_monitor_key && !asset.agent_seen_at
      ? (String(asset.external_monitor_key).startsWith('proxmox:') ? 'Proxmox' : 'HMPS')
      : 'Agent CyberWatch',
    type: titleCase(asset.type),
    status: asset.external_monitor_key && !asset.agent_seen_at ? 'unavailable' : fmt(asset.agent_status, 'unknown'),
    statusLabel: asset.external_monitor_key && !asset.agent_seen_at ? 'Sampel integrasi belum ada' : undefined,
    cpu: percent(asset.cpu_pct),
    memory: percent(asset.ram_pct),
    disk: percent(asset.disk_pct),
    sampledAt: asset.metric_at ?? asset.agent_seen_at,
  }))
  for (const asset of assets) {
    const services = Array.isArray(asset.services) ? asset.services.map(asRecord).filter((item): item is PageRecord => Boolean(item)) : []
    for (const service of services) rows.push({
      id: `service:${fmt(service.id)}`, name: fmt(service.name), source: 'Probe layanan', type: `Layanan · ${fmt(asset.name)}`,
      status: fmt(service.status, 'unknown'), cpu: 'N/A', memory: 'N/A', disk: 'N/A', sampledAt: service.checked_at,
    })
  }

  const hmps = asRecord(snapshot?.hmps)
  const hmpsMetrics = asRecord(hmps?.metrics)
  if (hmpsMetrics) {
    const cpu = asRecord(hmpsMetrics.cpu)
    const memory = asRecord(hmpsMetrics.memory)
    const disk = asRecord(hmpsMetrics.disk)
    rows.push({
      id: 'hmps:host', name: fmt(cpu?.hostname, 'Host Linux HMPS'), source: 'HMPS', type: 'Host Linux',
      status: fmt(hmps?.state, 'unknown'), cpu: percent(cpu?.usagePercent),
      memory: percent(memory?.usedPercent), disk: percent(disk?.usedPercent), sampledAt: hmps?.lastSuccessAt,
    })
  }

  const proxmox = asRecord(snapshot?.proxmox)
  const pveData = asRecord(proxmox?.data)
  const pveResources = Array.isArray(pveData?.resources) ? pveData.resources.map(asRecord).filter((item): item is PageRecord => Boolean(item)) : []
  const pveNode = asRecord(pveData?.node)
  const nodeName = fmt(pveNode?.name, 'home')
  const hasNode = pveResources.some((resource) => resource.type === 'node' && (resource.name === nodeName || resource.node === nodeName))

  for (const resource of pveResources) {
    const status = String(resource.status ?? 'unknown').toLowerCase()
    const statusLabel = status === 'running' ? 'Berjalan' : status === 'stopped' ? 'Berhenti' : status === 'online' ? 'Aktif' : undefined
    rows.push({
      id: `proxmox:${fmt(resource.id, `${resource.type}:${resource.node}:${resource.name}`)}`,
      name: fmt(resource.name, fmt(resource.id, 'Resource Proxmox')),
      source: 'Proxmox',
      type: ({ node: 'Node', lxc: 'Container LXC', qemu: 'Mesin virtual', storage: 'Penyimpanan', pool: 'Pool', openvz: 'Container OpenVZ' } as Record<string, string>)[String(resource.type)] ?? titleCase(resource.type),
      status: asRecord(proxmox?.endpoints)?.cluster !== 'online' ? 'stale' : ['offline', 'stale'].includes(String(proxmox?.state)) ? String(proxmox?.state) : status,
      statusLabel: asRecord(proxmox?.endpoints)?.cluster !== 'online' || ['offline', 'stale'].includes(String(proxmox?.state)) ? undefined : statusLabel,
      cpu: percent(resource.cpuPercent),
      memory: ratio(resource.memoryBytes, resource.memoryTotalBytes),
      disk: ratio(resource.diskBytes, resource.diskTotalBytes),
      sampledAt: pveData?.resourceSampledAt ?? proxmox?.lastSuccessAt,
    })
  }

  if (pveNode && !hasNode) {
    rows.push({
      id: `proxmox:node:${nodeName}`, name: nodeName, source: 'Proxmox', type: 'Node',
      status: fmt(proxmox?.state, 'unknown'), cpu: percent(pveNode.cpuPercent),
      memory: ratio(pveNode.memoryUsedBytes, pveNode.memoryTotalBytes), disk: 'N/A', sampledAt: proxmox?.lastSuccessAt,
    })
  }

  return rows
}

export function useMonitorInventory(environmentId: string, source: string, interval = LIVE_REFRESH_MS) {
  const websites = useWebsiteTraffic(environmentId, interval)
  const assets = useQuery<PageRecord[]>({
    queryKey: ['monitoring', environmentId],
    queryFn: () => read(`/api/v1/monitoring?environment_id=${environmentId}`),
    enabled: Boolean(environmentId),
    refetchInterval: interval,
  })
  const external = useQuery<PageRecord>({
    queryKey: ['external-monitoring'],
    queryFn: () => read('/api/v1/integrations/monitoring'),
    enabled: source === 'live',
    refetchInterval: interval,
  })
  const rows = getInventoryRows(assets.data ?? [], source === 'live' ? external.data : undefined)
  for (const website of websites.data ?? []) {
    if (!website.website) continue
    rows.push({
      id: 'website:' + website.asset_id + ':' + website.website,
      name: website.website, source: 'Log Apache', type: 'Website · ' + website.server,
      status: website.status, sampledAt: website.received_at, cpu: 'N/A', memory: 'N/A', disk: 'N/A',
      href: '/monitoring?asset=' + encodeURIComponent(website.asset_id),
      traffic: fmt(website.requests) + ' request · ' + fmt(website.errors) + ' error 5xx / jam',
    })
  }
  const externalRows = new Map(rows.filter((row) => row.source === 'HMPS' || row.source === 'Proxmox').map((row) => [row.id, row]))
  const duplicateIds = new Set<string>()
  for (const asset of assets.data ?? []) {
    const row = externalRows.get(String(asset.external_monitor_key))
    if (!row) continue
    row.href = '/monitoring?asset=' + encodeURIComponent(String(asset.id))
    duplicateIds.add('asset:' + String(asset.id))
  }
  const visibleRows = rows.filter((row) => !duplicateIds.has(row.id))
  const resourceRows = visibleRows.filter((row) => row.source !== 'Probe layanan' && row.source !== 'Log Apache')
  const timestamps = rows.map((row) => row.sampledAt).filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)))
  const latestSampleAt = timestamps.sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null
  const loading = (!assets.data && assets.isPending) || (source === 'live' && !external.data && external.isPending)
  const error = (!assets.data ? assets.error : null) ?? (source === 'live' && !external.data ? external.error : null)
  const hmpsState = String(asRecord(external.data?.hmps)?.state ?? 'unknown')
  const proxmoxState = String(asRecord(external.data?.proxmox)?.state ?? 'unknown')
  const integrationOnlineCount = [hmpsState, proxmoxState].filter((state) => state === 'online' || state === 'partial').length
  const stateLabel = (state: string) => ({ online: 'aktif', partial: 'sebagian', stale: 'terlambat', offline: 'offline', not_configured: 'belum dikonfigurasi', connecting: 'menghubungkan' } as Record<string, string>)[state] ?? 'belum diketahui'
  const integrationDetails = `HMPS ${stateLabel(hmpsState)} · Proxmox ${stateLabel(proxmoxState)}`
  return {
    assets, external, websites, rows: visibleRows, resourceCount: resourceRows.length,
    websiteCount: rows.filter((row) => row.source === 'Log Apache').length,
    serviceCount: rows.filter((row) => row.source === 'Probe layanan').length,
    agentAssetCount: resourceRows.filter((row) => row.source === 'Agent CyberWatch').length,
    hmpsCount: resourceRows.filter((row) => row.source === 'HMPS').length,
    proxmoxCount: resourceRows.filter((row) => row.source === 'Proxmox').length,
    latestSampleAt, loading, error, integrationOnlineCount, integrationDetails,
  }
}

export function MonitorInventoryPanel({ environmentId, source }: { environmentId: string; source: string }) {
  const { rows, resourceCount, websiteCount, serviceCount, loading, error } = useMonitorInventory(environmentId, source)
  const tableRows = rows.map((row) => [
    <b key={`${row.id}-name`}>{row.name}</b>, row.source, row.type,
    <Status key={`${row.id}-status`} value={row.status} label={row.statusLabel} />,
    row.cpu, row.memory, row.disk, dateTime(row.sampledAt),
  ])

  return <Panel title="Semua monitor" subtitle={`${resourceCount} sumber daya · ${serviceCount} layanan · ${websiteCount} website`}>
    {rows.length > 0 && error && <p className="monitor-source-warning">Sebagian sumber monitor belum berhasil dimuat. Data yang tersedia tetap ditampilkan.</p>}
    <div className="monitor-inventory-table"><DataTable columns={['Nama', 'Sumber', 'Jenis', 'Status', 'CPU', 'Memori', 'Disk', 'Sampel terakhir']} rows={tableRows} loading={loading} error={rows.length ? undefined : error} empty={source === 'demo' ? 'Belum ada aset pada lingkungan Demo · Data ilustratif.' : 'Belum ada monitor yang terdaftar atau terhubung.'} /></div>
  </Panel>
}

export function MonitorInventoryMenu({ environmentId, source }: { environmentId: string; source: string }) {
  const { pathname } = useLocation()
  const interval = pathname === '/dashboard' ? TRAFFIC_DASHBOARD_REFRESH_MS : LIVE_REFRESH_MS
  const { rows, loading, error } = useMonitorInventory(environmentId, source, interval)
  const groups = [
    { label: 'Server dan infrastruktur', icon: Server, rows: rows.filter((row) => row.source !== 'Probe layanan' && row.source !== 'Log Apache') },
    { label: 'Layanan', icon: Activity, rows: rows.filter((row) => row.source === 'Probe layanan') },
    { label: 'Website', icon: Globe, rows: rows.filter((row) => row.source === 'Log Apache') },
  ]

  return <details className="monitor-menu">
    <summary aria-label={`Semua monitor, ${rows.length} sumber daya`}><Monitor size={16} /><span className="monitor-menu-label">Monitor</span><b>{loading ? '…' : rows.length}</b><ChevronDown size={13} /></summary>
    <div className="monitor-popover">
      <div className="monitor-popover-heading"><div><strong>Semua monitor</strong><small>{source === 'demo' ? 'Demo · Data ilustratif' : 'Cek data tiap ' + interval / 1000 + ' detik'}</small></div><span className="monitor-live-mark"><i />{source === 'live' ? 'LIVE' : 'DEMO'}</span></div>
      {loading || (error && !rows.length) ? <PageState loading={loading} error={error} /> : rows.length ? <>
        {error && <p className="monitor-source-warning">Sebagian sumber monitor belum berhasil dimuat.</p>}
        <div className="monitor-popover-list">
        {groups.filter((group) => group.rows.length).map(({ label, icon: Icon, rows: groupRows }) => <section key={label}>
          <h3 className="monitor-group-heading">{label} <small>{groupRows.length}</small></h3>
          {groupRows.map((row) => {
            const metrics = row.traffic ?? [['CPU', row.cpu], ['Memori', row.memory], ['Disk', row.disk]]
              .filter(([, value]) => value !== 'N/A').map((pair) => pair.join(' ')).join(' · ')
            return <div className="monitor-popover-row" key={row.id}>
              <span className="monitor-popover-icon"><Icon size={15} /></span>
              <span className="monitor-popover-main">{row.href ? <Link to={row.href} onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>{row.name}</Link> : <b>{row.name}</b>}
                <small>{row.source} · {row.type}</small>{metrics && <small className="monitor-popover-metrics">{metrics}</small>}
              </span>
              <span className="monitor-popover-state"><Status value={row.status} label={row.statusLabel} />
                {row.sampledAt ? <small><Clock3 size={11} />{dateTime(row.sampledAt)}</small> : null}
              </span>
            </div>
          })}
        </section>)}
        </div>
      </> : <PageState empty>Belum ada monitor pada lingkungan ini.</PageState>}
      <div className="monitor-popover-footer"><Link to="/monitoring" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>Monitoring lengkap</Link><Link to="/assets" onClick={(event) => event.currentTarget.closest('details')?.removeAttribute('open')}>Inventaris aset</Link></div>
    </div>
  </details>
}
