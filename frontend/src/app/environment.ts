import { createContext, useContext } from 'react'

export const PageEnvironmentContext = createContext({
  environmentId: '',
  environmentName: '',
  source: 'live' as 'live' | 'demo',
  role: 'AUD',
})

export const useEnvironment = () => useContext(PageEnvironmentContext)
