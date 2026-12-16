import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dashboard } from '../../shared/sessions'

// One dashboard read for every identity. The sequence guard prevents a slow
// in-flight read from restoring a stale button after a manual takeover.
export function useDashboard(): {
  dashboard: Dashboard | null
  dashboardError: string
  refreshDashboard: () => Promise<void>
} {
  const [dashboard, setData] = useState<Dashboard | null>(null)
  const [dashboardError, setError] = useState('')
  const sequence = useRef(0)
  const refreshDashboard = useCallback(async () => {
    const current = ++sequence.current
    try {
      const next = await window.api.command<Dashboard>('session_dashboard', {})
      if (current === sequence.current) {
        setData(next)
        setError('')
      }
    } catch (e) {
      if (current === sequence.current) setError(String(e))
    }
  }, [])
  useEffect(() => {
    const update = (): void => {
      if (!document.hidden) void refreshDashboard()
    }
    const off = window.api.app.onDashboardChanged(update)
    document.addEventListener('visibilitychange', update)
    const initial = window.setTimeout(update, 0)
    return () => {
      off()
      window.clearTimeout(initial)
      document.removeEventListener('visibilitychange', update)
    }
  }, [refreshDashboard])
  return { dashboard, dashboardError, refreshDashboard }
}
