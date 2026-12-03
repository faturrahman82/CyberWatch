import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ChevronDown, Clock3, LogOut, RefreshCw, Shield } from 'lucide-react'
import { ApiError, clearSession } from './lib/api'
import type { User } from './app/model'
import { pages, pageInfo, read, write, getErrorMessage } from './app/model'
import { FullState } from './components/shared'
import { MonitorInventoryMenu } from './components/monitor-inventory'
import { PageEnvironmentContext } from './app/environment'

const DashboardPage = lazy(() => import('./pages/operations').then((module) => ({ default: module.DashboardPage })))
const MonitoringPage = lazy(() => import('./pages/operations').then((module) => ({ default: module.MonitoringPage })))
const AssetsPage = lazy(() => import('./pages/operations').then((module) => ({ default: module.AssetsPage })))
const SecurityPage = lazy(() => import('./pages/security').then((module) => ({ default: module.SecurityPage })))
const AlertsPage = lazy(() => import('./pages/security').then((module) => ({ default: module.AlertsPage })))
const IncidentsPage = lazy(() => import('./pages/incidents').then((module) => ({ default: module.IncidentsPage })))
const IncidentDetailPage = lazy(() => import('./pages/incidents').then((module) => ({ default: module.IncidentDetailPage })))
const BackupsPage = lazy(() => import('./pages/resilience').then((module) => ({ default: module.BackupsPage })))
const RecoveryPage = lazy(() => import('./pages/resilience').then((module) => ({ default: module.RecoveryPage })))
const ReportsPage = lazy(() => import('./pages/resilience').then((module) => ({ default: module.ReportsPage })))
const UsersPage = lazy(() => import('./pages/administration').then((module) => ({ default: module.UsersPage })))
const AuditPage = lazy(() => import('./pages/administration').then((module) => ({ default: module.AuditPage })))
const SettingsPage = lazy(() => import('./pages/administration').then((module) => ({ default: module.SettingsPage })))
const ProfilePage = lazy(() => import('./pages/administration').then((module) => ({ default: module.ProfilePage })))
const RulesPage = lazy(() => import('./pages/administration').then((module) => ({ default: module.RulesPage })))
const TopologyPage = lazy(() => import('./pages/administration').then((module) => ({ default: module.TopologyPage })))

function App() {
  return <BrowserRouter><AppRouter /></BrowserRouter>
}

function AppRouter() {
  const queryClient = useQueryClient()
  const location = useLocation()
  const navigate = useNavigate()
  const session = useQuery<User>({ queryKey: ['session'], queryFn: () => read('/api/v1/me'), retry: false })
  const signIn = (user: User) => { queryClient.setQueryData(['session'], user); navigate('/dashboard', { replace: true }) }

  if (location.pathname === '/login') return <Login onSuccess={signIn} />
  if (session.isPending) return <FullState title="Menghubungkan ke CyberWatch" description="Memeriksa sesi dan API lab." />
  if (session.isError && session.error instanceof ApiError && session.error.status === 401) return <Login onSuccess={signIn} />
  if (session.isError) return <FullState title="API lab belum tersedia" description={getErrorMessage(session.error)} action={<button className="button button-primary" onClick={() => void session.refetch()}><RefreshCw size={15} /> Coba lagi</button>} />
  if (!session.data) return <Login onSuccess={signIn} />

  const signOut = async () => {
    try { await write('/api/v1/logout', 'POST') } finally { clearSession(); queryClient.clear(); navigate('/login', { replace: true }) }
  }

  return <AppShell user={session.data} signOut={signOut}>
    <Suspense fallback={<FullState title="Memuat halaman" description="Menyiapkan tampilan dan data yang diminta." />}><Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/overview" element={<Navigate to="/dashboard" replace />} />
      <Route path="/profile" element={<ProfilePage user={session.data} />} />
      <Route path="/monitoring" element={<MonitoringPage user={session.data} />} />
      <Route path="/assets" element={<AssetsPage user={session.data} />} />
      <Route path="/security" element={<SecurityPage />} />
      <Route path="/alerts" element={<AlertsPage user={session.data} />} />
      <Route path="/incidents" element={<IncidentsPage user={session.data} />} />
      <Route path="/incidents/:id" element={<IncidentDetailPage user={session.data} />} />
      <Route path="/backups" element={<BackupsPage user={session.data} />} />
      <Route path="/recovery" element={<RecoveryPage user={session.data} />} />
      <Route path="/reports" element={<ReportsPage />} />
      <Route path="/users" element={<UsersPage user={session.data} />} />
      <Route path="/audit" element={<AuditPage />} />
      <Route path="/settings" element={<SettingsPage user={session.data} />} />
      <Route path="/rules" element={<RulesPage user={session.data} />} />
      <Route path="/topology" element={<TopologyPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes></Suspense>
  </AppShell>
}

function Login({ onSuccess }: { onSuccess: (user: User) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const mutation = useMutation({ mutationFn: async (body: { email: string; password: string }) => { await write('/api/v1/login', 'POST', body); return read<User>('/api/v1/me') } })
  const submit = (event: FormEvent) => {
    event.preventDefault(); setError('')
    mutation.mutate({ email, password }, { onSuccess, onError: (reason) => setError(getErrorMessage(reason)) })
  }
  return <main className="login-screen">
    <section className="login-brand">
      <div className="brand-emblem"><Shield size={34} strokeWidth={1.7} /><span>BG</span></div>
      <p className="eyebrow">BHUMI GARUDA</p>
      <h1>CyberWatch</h1>
      <p className="login-lede">Konsol operasional keamanan<br />untuk pusat data.</p>
      <div className="login-globe" aria-hidden="true"><span /></div>
      <div className="login-meta"><span className="status-dot status-dot-good" /> Lingkungan lab lokal</div>
    </section>
    <section className="login-form-wrap">
      <form className="login-card" onSubmit={submit}>
        <span className="eyebrow">AKSES OPERATOR</span>
        <h2>Masuk ke akun</h2>
        <p>Gunakan akun lab yang dibuat oleh administrator.</p>
        <label className="field-label" htmlFor="login-email">Email</label>
        <input id="login-email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} />
        <label className="field-label" htmlFor="login-password">Kata sandi</label>
        <input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128} />
        {error && <p className="inline-error" role="alert">{error}</p>}
        <button className="button button-primary button-wide" disabled={mutation.isPending}>{mutation.isPending ? 'Memeriksa…' : 'Masuk'} <ArrowRight size={16} /></button>
        <div className="secure-note"><Shield size={14} /> Sesi terenkripsi dan dibatasi untuk lab ini.</div>
      </form>
      <span className="login-copyright">BHUMI GARUDA CyberWatch · Akses internal</span>
    </section>
  </main>
}

function AppShell({ user, signOut, children }: { user: User; signOut: () => void; children: ReactNode }) {
  const location = useLocation()
  const [environmentId, setEnvironmentId] = useState(() => user.environments.find((environment) => environment.source === 'live')?.publicId ?? user.environments[0]?.publicId ?? '')
  const [today] = useState(() => new Date())
  const pathPage = location.pathname.split('/')[1]
  const activePage = !pathPage || pathPage === 'overview' ? 'dashboard' : pathPage
  const routePage = activePage === 'incidents' && location.pathname.split('/').filter(Boolean).length > 1 ? 'incident-detail' : activePage
  const selected = user.environments.find((environment) => environment.publicId === environmentId)
  const activeMeta = pageInfo[routePage] ?? pageInfo.incidents
  return <div className="app-shell">
    <aside className="sidebar">
      <Link className="sidebar-brand" to="/dashboard" aria-label="CyberWatch beranda"><span className="sidebar-mark"><Shield size={20} /><span>BG</span></span><span className="sidebar-brand-text"><b>BHUMI GARUDA</b><small>CyberWatch</small></span></Link>
      <div className="rail-caption">RUANG KERJA</div>
      <nav className="main-nav" aria-label="Navigasi utama">
        {pages.map((page) => {
          const Icon = page.icon
          const isActive = activePage === page.id || (page.id === 'incidents' && activePage === 'incidents')
          return <Link key={page.id} to={`/${page.id}`} className={`nav-link ${isActive ? 'nav-active' : ''}`} title={page.title} aria-current={isActive ? 'page' : undefined}>
            <Icon size={18} strokeWidth={1.8} /><span>{page.title}</span>
          </Link>
        })}
      </nav>
      <div className="sidebar-bottom"><Link className="sidebar-user-mark" to="/profile" aria-label="Profil pengguna">{user.name.slice(0, 1).toUpperCase()}</Link><span><b>{user.name}</b><small>{user.role}</small></span><button title="Keluar" aria-label="Keluar" onClick={() => void signOut()} className="icon-button"><LogOut size={16} /></button></div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="breadcrumb"><span>CyberWatch</span><span className="breadcrumb-sep">/</span><strong>{activeMeta.title}</strong></div>
        <div className="topbar-tools">
          <label className="environment-select"><span className={`source-dot ${selected?.source === 'live' ? 'source-live' : 'source-demo'}`} /><select aria-label="Pilih lingkungan data" value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)}>{user.environments.map((environment) => <option key={environment.publicId} value={environment.publicId}>{environment.source === 'live' ? 'LIVE' : 'DEMO · DATA ILUSTRATIF'} · {environment.name}</option>)}</select><ChevronDown size={13} /></label>
          <MonitorInventoryMenu environmentId={environmentId} source={selected?.source ?? 'live'} />
          <span className="topbar-date"><Clock3 size={14} /> {new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' }).format(today)}</span>
          <div className="topbar-person"><span className="avatar">{user.name.slice(0, 1).toUpperCase()}</span><span>{user.name.split(' ')[0]}</span></div>
        </div>
      </header>
      <main className="page-content"><PageEnvironmentContext.Provider value={{ environmentId, environmentName: selected?.name ?? '', source: selected?.source ?? 'live', role: user.role }}>{children}</PageEnvironmentContext.Provider></main>
    </div>
  </div>
}

function NotFound() { return <FullState title="Halaman tidak ditemukan" description="Alamat yang dibuka tidak terdaftar." action={<Link className="button button-primary" to="/dashboard"><ArrowLeft size={15} /> Kembali ke dashboard</Link>} /> }

export default App
