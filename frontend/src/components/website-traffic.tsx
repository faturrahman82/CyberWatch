import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { dateTime, fmt, LIVE_REFRESH_MS, read } from '../app/model'
import { DataTable, Field, Panel, Status } from './shared'

type WebsiteTraffic = {
  asset_id: string
  server: string
  website: string | null
  status: 'online' | 'stale'
  received_at: string
  requests: number | null
  errors: number | null
  windows: number
}

export function useWebsiteTraffic(environmentId: string, interval = LIVE_REFRESH_MS) {
  return useQuery<WebsiteTraffic[]>({
    queryKey: ['website-traffic', environmentId],
    queryFn: () => read('/api/v1/monitoring/websites?environment_id=' + encodeURIComponent(environmentId)),
    enabled: Boolean(environmentId),
    staleTime: interval,
    refetchInterval: interval,
  })
}

export function WebsiteTrafficPanel({ environmentId, assetId, interval }: { environmentId: string; assetId?: string; interval?: number }) {
  const [serverFilter, setServerFilter] = useState('')
  const [websiteFilter, setWebsiteFilter] = useState('')
  const query = useWebsiteTraffic(environmentId, interval)
  const sources = (query.data ?? []).filter((row) => row.website || row.windows > 0)
  const servers = new Map(sources.map((row) => [row.asset_id, row.server]))
  const activeServer = assetId || (servers.has(serverFilter) ? serverFilter : '')
  const serverSources = sources.filter((row) => !activeServer || row.asset_id === activeServer)
  const results = serverSources.filter((row) => (row.website ?? 'log lama tanpa nama website').includes(websiteFilter.trim().toLowerCase()))
  const rows = results.map((row) => [
    row.server, row.website ?? 'Log lama tanpa nama website', fmt(row.requests), fmt(row.errors),
    row.windows + '/60 menit', <Status key={row.asset_id + ':' + row.website} value={row.status} />,
    dateTime(row.received_at),
  ])
  return <Panel title="Trafik per website" subtitle="Request HTTP dan respons 5xx dari web server dalam satu jam terakhir.">
    <div className="filter-grid">
      {!assetId && <Field label="Server trafik"><select value={activeServer} onChange={(event) => setServerFilter(event.target.value)}>
        <option value="">Semua server</option>
        {[...servers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></Field>}
      <Field label="Cari website"><input value={websiteFilter} onChange={(event) => setWebsiteFilter(event.target.value)} placeholder="Cari nama website" /></Field>
    </div>
    <DataTable columns={['Server', 'Website', 'Request', 'Error 5xx', 'Cakupan', 'Sumber log', 'Terakhir diterima']}
      rows={rows} loading={query.isPending} error={query.error}
      empty={serverSources.length ? 'Tidak ada website yang cocok.' : 'Belum ada trafik web yang diterima dari server ini.'} />
  </Panel>
}
