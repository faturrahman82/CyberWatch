export type ApiEnvelope<T> = { data: T; request_id?: string; total?: number; page?: number; page_size?: number; source?: string; environment_id?: string }

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
}

let csrfToken = ''
const apiBase = import.meta.env.VITE_API_BASE_URL ?? ''

async function refreshCsrf() {
  const response = await fetch(`${apiBase}/api/v1/csrf`, { credentials: 'include' })
  if (response.status === 429) throw new ApiError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan. Tunggu sebentar sebelum mencoba lagi.')
  if (!response.ok) throw new ApiError(response.status, 'API_UNAVAILABLE', 'Layanan API belum dapat dijangkau.')
  const result = await response.json() as ApiEnvelope<{ token: string }>
  csrfToken = result.data.token
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase()
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !csrfToken) await refreshCsrf()
  const run = () => fetch(`${apiBase}${path}`, {
    ...options,
    method,
    credentials: 'include',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(csrfToken && !['GET', 'HEAD', 'OPTIONS'].includes(method) ? { 'X-CSRF-Token': csrfToken } : {}),
      ...options.headers,
    },
  })
  let response = await run()
  if (response.status === 403 && method !== 'GET') {
    await refreshCsrf()
    response = await run()
  }
  if (response.status === 204) return undefined as T
  if (response.status === 429) throw new ApiError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan. Tunggu sebentar sebelum mencoba lagi.')
  const body = await response.json().catch(() => null) as { data?: T; error?: { code?: string; message?: string; field_errors?: Record<string, string> }; csrf_token?: string } | null
  if (!response.ok) throw new ApiError(response.status, body?.error?.code ?? 'REQUEST_FAILED', body?.error?.message ?? 'Permintaan tidak berhasil.')
  if (body && typeof body === 'object' && 'data' in body) {
    const result = body.data as T
    if (result && typeof result === 'object' && 'csrf_token' in result) csrfToken = String((result as { csrf_token: string }).csrf_token)
    return result
  }
  return body as T
}

export async function requestEnvelope<T>(path: string): Promise<ApiEnvelope<T>> {
  const response = await fetch(`${apiBase}${path}`, { credentials: 'include' })
  const body = await response.json().catch(() => null) as ApiEnvelope<T> & { error?: { code?: string; message?: string } } | null
  if (!response.ok) throw new ApiError(response.status, body?.error?.code ?? 'REQUEST_FAILED', body?.error?.message ?? 'Permintaan tidak berhasil.')
  if (!body || !('data' in body)) throw new ApiError(502, 'INVALID_RESPONSE', 'Format jawaban API tidak sesuai.')
  return body
}

export async function exportCsv(path: string) {
  const response = await fetch(`${apiBase}${path}`, { credentials: 'include' })
  if (!response.ok) throw new ApiError(response.status, 'EXPORT_FAILED', 'Ekspor belum dapat dibuat.')
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = 'cyberwatch-events.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export function clearSession() { csrfToken = '' }
