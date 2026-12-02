import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { dateTime, getErrorMessage, LIVE_REFRESH_MS, read, write, type PageRecord } from '../app/model'
import { useWebsiteTraffic } from './website-traffic'
import { DataTable, Panel, Status } from './shared'

type ExternalServer = {
  key: string
  name: string
  source: string
  kind: 'host' | 'node' | 'lxc' | 'qemu'
  status: string
  sampledAt: string | null
  cpuPercent: number | null
  memoryPercent: number | null
  diskPercent: number | null
  receiveBytesPerSecond: number | null
  transmitBytesPerSecond: number | null
  receiveBytesTotal: number | null
  transmitBytesTotal: number | null
}

export function useExternalServers(enabled: boolean) {
  return useQuery<{ servers?: ExternalServer[] }>({
    queryKey: ['external-monitoring'],
    queryFn: () => read('/api/v1/integrations/monitoring'),
    enabled,
    refetchInterval: LIVE_REFRESH_MS,
  })
}

function bytes(value: number | null) {
  if (value === null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 }).format(value) + ' ' + units[unit]
}

export function ExternalServerMonitor({ environmentId, assets, assetId, canRegister }: {
  environmentId: string
  assets: PageRecord[]
  assetId: string
  canRegister: boolean
}) {
  const client = useQueryClient()
  const registration = useMutation({
    mutationFn: (key: string) => write('/api/v1/integrations/monitoring/assets', 'POST', { environment_id: environmentId, key }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['monitoring', environmentId] }) },
  })
  const integrations = useExternalServers(true)
  const traffic = useWebsiteTraffic(environmentId)
  const byKey = new Map(assets.map((asset) => [asset.external_monitor_key, asset]))
  const servers = integrations.data?.servers ?? []
  const rows = servers.flatMap((server) => {
    const asset = byKey.get(server.key)
    if (assetId && asset?.id !== assetId) return []
    const hasRate = server.receiveBytesPerSecond !== null || server.transmitBytesPerSecond !== null
    const network = hasRate
      ? [server.receiveBytesPerSecond, server.transmitBytesPerSecond].map((value) => value === null ? '—' : bytes(value) + '/s').join(' / ')
      : server.receiveBytesTotal !== null || server.transmitBytesTotal !== null
        ? bytes(server.receiveBytesTotal) + ' / ' + bytes(server.transmitBytesTotal) + ' (total)'
        : '—'
    const websites = (traffic.data ?? []).filter((row) => row.asset_id === asset?.id && row.website)
    const services = Array.isArray(asset?.services) ? asset.services as PageRecord[] : []
    const freshLogs = websites.filter((row) => row.status === 'online').length
    return [[
      asset?.id ? <Link key={server.key} to={'/monitoring?asset=' + String(asset.id)}>{server.name}</Link> : server.name,
      <Status key={server.key + '-status'} value={server.status} />,
      network,
      traffic.isError ? 'Gagal memuat log' : traffic.isPending ? 'Memuat' : freshLogs
        ? freshLogs + ' website mengirim log' : websites.length ? 'Log terakhir terlambat' : 'Menunggu log website',
      services.length ? services.map((service) => <span className="service-stack" key={String(service.id)}><span>{String(service.name)} <Status value={service.status} /></span></span>) : 'Belum ada probe',
      dateTime(server.sampledAt),
      asset?.id ? <Link key={server.key + '-asset'} to={'/assets?asset=' + String(asset.id)}>Atur agent dan layanan</Link>
        : canRegister ? <button className="text-action" key={server.key + '-register'} disabled={registration.isPending} onClick={() => registration.mutate(server.key)}>Daftarkan sebagai aset</button> : 'Belum didaftarkan',
    ]]
  })
  return <Panel title="Server HMPS dan Proxmox" subtitle="Jaringan masuk / keluar, sumber log website, dan probe layanan per host atau VM.">
    {registration.isError && <p role="alert">{getErrorMessage(registration.error)}</p>}
    <DataTable columns={['Server', 'Status integrasi', 'Jaringan masuk / keluar', 'Log website', 'Probe layanan', 'Sampel integrasi', 'Pengaturan']}
      rows={rows} loading={integrations.isPending} error={integrations.error}
      empty="Belum ada data server eksternal untuk pilihan ini." />
  </Panel>
}
