import { Activity, BarChart3, Bell, Database, FileClock, LayoutDashboard, RefreshCw, Server, Settings, Shield, ShieldAlert, SlidersHorizontal, Users, Workflow } from 'lucide-react'
import { ApiError, request, requestEnvelope } from '../lib/api'

export type Environment = { id: string; publicId: string; name: string; source: 'live' | 'demo'; active: boolean }
export type User = { id: string; publicId: string; name: string; email: string; role: string; environments: Environment[] }
export type PageRecord = Record<string, unknown>
export const LIVE_REFRESH_MS = 15_000
export const TRAFFIC_DASHBOARD_REFRESH_MS = 5_000

export const pages = [
  { id: 'dashboard', number: '02', title: 'Dashboard', icon: LayoutDashboard },
  { id: 'monitoring', number: '03', title: 'Monitoring Infrastruktur', icon: Activity },
  { id: 'assets', number: '04', title: 'Daftar Aset', icon: Server },
  { id: 'security', number: '05', title: 'Monitoring Keamanan', icon: Shield },
  { id: 'alerts', number: '06', title: 'Alert', icon: Bell },
  { id: 'incidents', number: '07', title: 'Insiden', icon: ShieldAlert },
  { id: 'backups', number: '09', title: 'Cadangan', icon: Database },
  { id: 'recovery', number: '10', title: 'Uji Pemulihan', icon: RefreshCw },
  { id: 'reports', number: '11', title: 'Laporan & Analitik', icon: BarChart3 },
  { id: 'users', number: '12', title: 'Pengguna', icon: Users },
  { id: 'audit', number: '13', title: 'Audit Log', icon: FileClock },
  { id: 'settings', number: '14', title: 'Pengaturan Umum', icon: Settings },
  { id: 'rules', number: '15', title: 'Aturan Deteksi', icon: SlidersHorizontal },
  { id: 'topology', number: '16', title: 'Topologi Infrastruktur', icon: Workflow },
]

export const pageInfo: Record<string, { title: string; description: string }> = {
  dashboard: { title: 'Dashboard', description: 'Trafik web per menit dan kondisi operasional lingkungan yang dipilih.' },
  monitoring: { title: 'Monitoring Infrastruktur', description: 'Heartbeat agent, penggunaan host, dan pemeriksaan layanan.' },
  assets: { title: 'Daftar Aset + Detail Server', description: 'Inventaris host, enrollment agent, dan riwayat pengukuran.' },
  security: { title: 'Monitoring Keamanan', description: 'Event keamanan yang diterima dari sumber lab.' },
  alerts: { title: 'Alert', description: 'Tinjau alert, catat triage, dan hubungkan alert ke insiden.' },
  incidents: { title: 'Manajemen Insiden', description: 'Kelola penugasan dan siklus penanganan insiden.' },
  'incident-detail': { title: 'Detail Insiden', description: 'Informasi dampak, assignment, timeline, evidence, dan transisi.' },
  backups: { title: 'Cadangan', description: 'Jalankan backup database lab dan periksa integritas berkas.' },
  recovery: { title: 'Uji Pemulihan', description: 'Pulihkan backup terverifikasi ke database sandbox khusus.' },
  reports: { title: 'Laporan & Analitik', description: 'Ringkasan dengan sumber data dan cakupan yang terlihat.' },
  users: { title: 'Pengguna', description: 'Akun operator, peran, dan status akses.' },
  profile: { title: 'Profil Akun', description: 'Informasi akun dan keamanan kata sandi.' },
  audit: { title: 'Audit Log', description: 'Riwayat tindakan aplikasi dengan metadata yang disamarkan.' },
  settings: { title: 'Pengaturan Umum', description: 'Zona waktu, masa retensi, dan ambang notifikasi.' },
  rules: { title: 'Aturan Deteksi', description: 'Konfigurasi aturan berversi untuk event yang diterima.' },
  topology: { title: 'Topologi Infrastruktur', description: 'Relasi aset yang sudah dikonfigurasi · Pratinjau P2.' },
}

export const read = <T>(path: string) => request<T>(path)
export const readEnvelope = <T>(path: string) => requestEnvelope<T>(path)
export const write = <T>(path: string, method: string, body?: unknown) => request<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
export const fmt = (value: unknown, empty = '—') => value === null || value === undefined || value === '' ? empty : String(value)
export const dateTime = (value: unknown) => value ? new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(String(value))) : 'Belum ada data'
export const percent = (value: unknown) => typeof value === 'number' ? `${value.toFixed(1)}%` : 'N/A'
export const titleCase = (value: unknown) => fmt(value).replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())

export function getErrorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : 'Permintaan belum berhasil.'
}
