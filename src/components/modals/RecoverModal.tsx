import { useEffect, useState } from 'react'
import { History, RotateCcw, Trash2, X } from 'lucide-react'
import { showToast } from '../CuteToast'
import { listTrash, listVersions, purgeMap, restoreVersion, untrashMap } from '../../hooks/useDiagram'

type Row = { id: string; name: string; when: string; count: number }

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// 1 list for both ways back: earlier copies of the open map, or maps in the Trash
export function RecoverModal({ mode, mapId, onClose }: { mode: 'history' | 'trash'; mapId?: string; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    const load = mode === 'history'
      ? listVersions(mapId!).then(v => v.map(r => ({ id: String(r.id), name: r.name, when: r.saved_at, count: r.count })))
      : listTrash().then(t => t.map(r => ({ id: r.id, name: r.name, when: r.deleted_at, count: r.count })))
    load.then(setRows).catch(() => { setRows([]); showToast('Could not load the list', { color: '#f59e0b' }) })
  }, [mode, mapId])

  async function restore(r: Row) {
    setBusy(r.id)
    try {
      if (mode === 'history') {
        await restoreVersion(mapId!, r.id)
        showToast(`Restored the copy from ${ago(r.when)}`, { color: '#22c55e' })
        onClose()
      } else {
        await untrashMap(r.id)
        window.location.assign(`/?map=${r.id}`)
      }
    } catch { showToast('Restore failed, try again', { color: '#ef4444' }) }
    setBusy(null)
  }

  async function purge(r: Row) {
    if (!window.confirm(`Delete "${r.name}" for good? This cannot be undone.`)) return
    setBusy(r.id)
    try { await purgeMap(r.id); setRows(rs => rs?.filter(x => x.id !== r.id) ?? null) }
    catch { showToast('Delete failed, try again', { color: '#ef4444' }) }
    setBusy(null)
  }

  const Icon = mode === 'history' ? History : Trash2
  return (
    <div data-testid={`recover-${mode}`} onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.25)', zIndex: 500,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: '#fff', borderRadius: 16, padding: 20, width: 440, maxWidth: '100%', maxHeight: '80vh',
        display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.15)', fontFamily: 'Inter, system-ui, sans-serif',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <Icon size={16} color="#6366f1" />
          <h3 style={{ fontSize: 15, fontWeight: 700, color: '#1e293b', margin: 0, flex: 1 }}>{mode === 'history' ? 'Version history' : 'Trash'}</h3>
          <button onClick={onClose} aria-label="Close" style={{ border: 0, background: 'none', cursor: 'pointer', padding: 4 }}><X size={16} color="#64748b" /></button>
        </div>
        <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 12px' }}>
          {mode === 'history' ? 'Earlier copies of this map. Restoring keeps the current one here too.' : 'Deleted maps stay here for 30 days.'}
        </p>
        <div style={{ overflowY: 'auto' }}>
          {rows === null && <p style={{ fontSize: 13, color: '#94a3b8' }}>Loading...</p>}
          {rows?.length === 0 && <p style={{ fontSize: 13, color: '#94a3b8' }}>{mode === 'history' ? 'No earlier copies yet.' : 'The Trash is empty.'}</p>}
          {rows?.map(r => (
            <div key={r.id} data-testid="recover-row" data-recover-id={r.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 0', borderTop: '1px solid #f1f5f9' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {mode === 'history' ? ago(r.when) : r.name}
                </div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                  {mode === 'history' ? `${r.name} . ${r.count} topics` : `Deleted ${ago(r.when)} . ${r.count} topics`}
                </div>
              </div>
              <button disabled={busy !== null} onClick={() => restore(r)} style={{
                display: 'flex', alignItems: 'center', gap: 5, padding: '6px 10px', borderRadius: 8, border: '1px solid #c7d2fe',
                background: '#eef2ff', color: '#4338ca', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
              }}><RotateCcw size={12} /> Restore</button>
              {mode === 'trash' && (
                <button disabled={busy !== null} onClick={() => purge(r)} aria-label={`Delete ${r.name} for good`} style={{
                  padding: 6, borderRadius: 8, border: '1px solid #fecaca', background: '#fff', cursor: 'pointer',
                }}><Trash2 size={12} color="#ef4444" /></button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
