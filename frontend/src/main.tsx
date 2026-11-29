import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/inter/latin-700.css'
import './index.css'
import App from './App.tsx'
import { LIVE_REFRESH_MS } from './app/model'

const liveQueryKeys = new Set([
  'overview', 'monitoring', 'assets', 'asset', 'events', 'alerts', 'incidents', 'incident',
  'backup-jobs', 'backup-records', 'recovery-tests', 'reports', 'audit', 'topology',
  'operators', 'external-monitoring',
])

const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true,
      staleTime: LIVE_REFRESH_MS,
      refetchInterval: (query) => liveQueryKeys.has(String(query.queryKey[0])) ? LIVE_REFRESH_MS : false,
      refetchIntervalInBackground: false,
    },
    mutations: { retry: 0 },
  },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={client}><App /></QueryClientProvider>
  </React.StrictMode>,
)
