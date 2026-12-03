import { type ReactNode } from 'react'
import { Activity, CircleAlert, Database, Shield } from 'lucide-react'
import { getErrorMessage, pages, pageInfo, titleCase } from '../app/model'

export function PageHeading({ page, children, hint }: { page: string; children?: ReactNode; hint?: string }) {
  const info = pageInfo[page] ?? pageInfo.incidents
  const item = pages.find((entry) => entry.id === page)
  const pageNumber = page === 'incident-detail' ? '08' : item?.number
  return <div className="page-heading">
    <div><div className="eyebrow">{pageNumber ? `HALAMAN ${pageNumber}` : 'AKUN'} <span>·</span> OPERASIONAL</div><h1>{info.title}</h1><p>{hint ?? info.description}</p></div>
    {children && <div className="page-actions">{children}</div>}
  </div>
}

export function Panel({ title, subtitle, children, action, className = '' }: { title: string; subtitle?: string; children: ReactNode; action?: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}><div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>
}

export function PageState({ loading, error, empty, children }: { loading?: boolean; error?: unknown; empty?: boolean; children?: ReactNode }) {
  if (loading) return <div className="state-block"><span className="loading-ring" /><span>Memuat data lab…</span></div>
  if (error) return <div className="state-block state-error"><CircleAlert size={19} /><span>{getErrorMessage(error)}</span></div>
  if (empty) return <div className="state-block"><span className="empty-mark"><Database size={18} /></span><span>{children ?? 'Belum ada data pada sumber ini.'}</span></div>
  return null
}

export function FullState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <main className="full-state"><div className="brand-emblem brand-emblem-small"><Shield size={23} /><span>BG</span></div><h1>{title}</h1><p>{description}</p>{action}</main>
}

export function Status({ value, label }: { value: unknown; label?: string }) {
  const raw = String(value ?? 'unknown').toLowerCase()
  const kind = ['fresh', 'online', 'connected', 'healthy', 'recovered', 'active', 'passed', 'succeeded', 'verified', 'acknowledged', 'resolved'].includes(raw) ? 'good' : ['critical', 'offline', 'unavailable', 'failed', 'dismissed'].includes(raw) ? 'bad' : ['high', 'medium', 'degraded', 'running', 'investigating', 'stale', 'pending', 'queued', 'waiting', 'warning', 'partial'].includes(raw) ? 'warn' : 'muted'
  const shown = label ?? ({ fresh: 'Aktif', online: 'Tersedia', connected: 'Terhubung', healthy: 'Sehat', degraded: 'Terganggu', unavailable: 'Tidak tersedia', recovered: 'Pulih', unknown: 'Belum diketahui', stale: 'Terlambat', waiting: 'Menunggu data', new: 'Baru', acknowledged: 'Ditinjau', investigating: 'Investigasi', contained: 'Terkendali', recovering: 'Pemulihan', resolved: 'Selesai', closed: 'Ditutup', succeeded: 'Berhasil', verified: 'Terverifikasi', pending: 'Menunggu verifikasi', queued: 'Antrean', failed: 'Gagal', active: 'Aktif', inactive: 'Nonaktif', critical: 'Kritis', high: 'Tinggi', medium: 'Sedang', low: 'Rendah', offline: 'Tidak tersedia', dismissed: 'Dihentikan', passed: 'Lulus', partial: 'Sebagian', connecting: 'Menghubungkan', not_configured: 'Belum dikonfigurasi' } as Record<string, string>)[raw] ?? titleCase(value)
  return <span className={`status status-${kind}`}><i />{shown}</span>
}

export function Kpi({ label, value, detail, icon: Icon, accent = false }: { label: string; value: ReactNode; detail: string; icon: typeof Activity; accent?: boolean }) {
  return <div className={`kpi-card ${accent ? 'kpi-accent' : ''}`}><div className="kpi-top"><span>{label}</span><Icon size={17} /></div><strong>{value}</strong><small>{detail}</small></div>
}

export function DataTable({ columns, rows, empty = 'Belum ada data pada sumber ini.', loading, error }: { columns: string[]; rows: ReactNode[][]; empty?: string; loading?: boolean; error?: unknown }) {
  if (loading || error || rows.length === 0) return <PageState loading={loading} error={error} empty={!loading && !error && rows.length === 0}>{empty}</PageState>
  return <div className="table-scroll"><table className="data-table"><thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={`${index}-${cellIndex}`}>{cell}</td>)}</tr>)}</tbody></table></div>
}

export function PageControls({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  const pagesCount = Math.max(1, Math.ceil(total / pageSize))
  if (total <= pageSize) return null
  return <div className="table-pagination"><span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} dari {total}</span><div><button className="button button-subtle" disabled={page <= 1} onClick={() => onPage(page - 1)}>Sebelumnya</button><span>Halaman {page} dari {pagesCount}</span><button className="button button-subtle" disabled={page >= pagesCount} onClick={() => onPage(page + 1)}>Berikutnya</button></div></div>
}

export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="field"><span>{label}</span>{children}</label> }
export function DetailItem({ label, value }: { label: string; value: ReactNode }) { return <div className="detail-item"><small>{label}</small><b>{value}</b></div> }
