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
    let timer: ReturnType<typeof setTimeout>
    let disposed = false
    async function tick(): Promise<void> {
      await refreshDashboard()
      if (!disposed) timer = setTimeout(tick, document.hidden ? 5000 : 1500)
    }
    function update(): void {
      if (!document.hidden) void refreshDashboard()
    }
    void tick()
    document.addEventListener('visibilitychange', update)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [refreshDashboard])
  return { dashboard, dashboardError, refreshDashboard }
}
