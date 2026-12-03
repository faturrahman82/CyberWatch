import { Link } from 'react-router-dom'
import { dateTime, fmt, percent, type PageRecord } from '../app/model'
import { useMonitorInventory } from './monitor-inventory'
import { Panel, Status } from './shared'

type Inventory = ReturnType<typeof useMonitorInventory>

function readSource(value: unknown) {
  return value && typeof value === 'object' ? value as PageRecord : undefined
}

function Metrics({ values }: { values: string[] }) {
  return <dl className="dashboard-source-metrics">
    {['CPU', 'Memori', 'Disk'].map((label, index) => <div key={label}>
      <dt>{label}</dt><dd>{values[index] === 'N/A' ? '—' : values[index]}</dd>
    </div>)}
  </dl>
}

function assetLink(id: unknown) {
  return typeof id === 'string' && id ? '/monitoring?asset=' + encodeURIComponent(id) : '/monitoring'
}

export function DashboardSources({ inventory, live }: { inventory: Inventory; live: boolean }) {
  const assets = inventory.assets.data ?? []
  const local = assets.filter((asset) => asset.type === 'server' && !asset.external_monitor_key)
  const desktop = local.find((asset) => asset.name === 'DESKTOP-RD7HLQ5') ?? local[0]
  const services = Array.isArray(desktop?.services) ? desktop.services as PageRecord[] : []
  const hmps = readSource(inventory.external.data?.hmps)
  const proxmox = readSource(inventory.external.data?.proxmox)
  const pveNode = inventory.rows.find((row) => row.id.startsWith('proxmox:node/') || row.id.startsWith('proxmox:node:'))
  const hmpsHost = inventory.rows.find((row) => row.id === 'hmps:host')
  const linkedHmps = assets.find((asset) => asset.external_monitor_key === 'hmps:host')
  const linkedPve = assets.filter((asset) => String(asset.external_monitor_key ?? '').startsWith('proxmox:'))
  const proxmoxGuests = new Map(assets.flatMap((asset) => {
    const key = String(asset.external_monitor_key ?? '')
    return /^proxmox:(?:lxc|qemu)\/\d+$/.test(key)
      ? [[key, { name: fmt(asset.name).replace(/^Proxmox · /, ''), href: assetLink(asset.id), status: null as string | null }] as const] : []
  }))
  for (const row of inventory.rows) {
    if (!/^proxmox:(?:lxc|qemu)\/\d+$/.test(row.id)) continue
    proxmoxGuests.set(row.id, { name: row.name, href: row.href ?? '/monitoring', status: row.status })
  }
  const proxmoxNodeLink = pveNode?.href ?? assetLink(linkedPve.find((asset) => String(asset.external_monitor_key).startsWith('proxmox:node/'))?.id)
  const externalStatus = (provider: PageRecord | undefined) => !live ? 'not_configured'
    : inventory.external.isError ? 'unavailable' : provider?.state ?? (inventory.external.isPending ? 'connecting' : 'unknown')
  const externalLabel = !live ? 'Hanya di Live' : undefined

  return <Panel title="Status sumber monitoring">
    <div className="dashboard-source-grid">
      <article className="external-source-card">
        <header className="dashboard-source-header">
          <h3><Link to={assetLink(desktop?.id)}>Desktop</Link></h3>
          <Status value={inventory.assets.isError ? 'unavailable' : desktop?.agent_status ?? (inventory.assets.isPending ? 'connecting' : 'unknown')} />
        </header>
        <p className="dashboard-source-detail">{fmt(desktop?.name, 'Belum ada desktop terdaftar')}</p>
        <Metrics values={[percent(desktop?.cpu_pct), percent(desktop?.ram_pct), percent(desktop?.disk_pct)]} />
        {services.length > 0 && <ul className="dashboard-source-list">{services.map((service) =>
          <li key={String(service.id)}><span>{fmt(service.name)}</span><Status value={service.status} /></li>)}</ul>}
        <p className="dashboard-source-detail">{desktop?.metric_at ? 'Sampel ' + dateTime(desktop.metric_at) : 'Belum ada sampel desktop'}</p>
      </article>
      <article className="external-source-card">
        <header className="dashboard-source-header">
          <h3><Link to={proxmoxNodeLink}>Proxmox</Link></h3>
          <Status value={externalStatus(proxmox)} label={externalLabel} />
        </header>
        <p className="dashboard-source-detail">{pveNode?.name ?? 'Node dan kontainer Proxmox'}</p>
        <Metrics values={[pveNode?.cpu ?? '—', pveNode?.memory ?? '—', pveNode?.disk ?? '—']} />
        {live && proxmoxGuests.size > 0 && <ul className="dashboard-source-list">{[...proxmoxGuests].map(([key, guest]) =>
          <li key={key}><Link to={guest.href}>{guest.name}</Link><Status value={guest.status ?? 'unknown'} label={guest.status ? undefined : 'Belum ada sampel'} /></li>)}</ul>}
        <p className="dashboard-source-detail">{pveNode?.sampledAt ? 'Sampel ' + dateTime(pveNode.sampledAt) : 'Belum ada sampel node'}</p>
      </article>
      <article className="external-source-card">
        <header className="dashboard-source-header">
          <h3><Link to={hmpsHost?.href ?? assetLink(linkedHmps?.id)}>HMPS</Link></h3>
          <Status value={externalStatus(hmps)} label={externalLabel} />
        </header>
        <p className="dashboard-source-detail">{hmpsHost?.name ?? 'Host Linux HMPS'}</p>
        <Metrics values={[hmpsHost?.cpu ?? '—', hmpsHost?.memory ?? '—', hmpsHost?.disk ?? '—']} />
        <p className="dashboard-source-detail">{hmpsHost?.sampledAt ? 'Sampel ' + dateTime(hmpsHost.sampledAt) : 'Belum ada sampel HMPS'}</p>
      </article>
    </div>
  </Panel>
}
