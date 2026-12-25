'use client'

/** Mảnh giao diện dùng chung cho màn SEO: ô điểm 5 trụ, nhãn lượt quét. */
import { useEffect, useState } from 'react'
import { api, fmtTime } from '@/lib/api'
import { PILLARS, scoreColor, type Pillar, type ScanRun, type SeoMeta } from '@/lib/seo'

// Danh mục hạng mục / tiêu chí không đổi trong một phiên ⇒ tải một lần, dùng chung.
let metaPromise: Promise<SeoMeta> | null = null
export function useSeoMeta(): SeoMeta | null {
  const [meta, setMeta] = useState<SeoMeta | null>(null)
  useEffect(() => {
    metaPromise ??= api<{ data: SeoMeta }>('/admin/seo/meta').then((r) => r.data)
    metaPromise.then(setMeta).catch(() => { metaPromise = null })
  }, [])
  return meta
}

export function ScoreChip({ value, title }: { value: number | null | undefined; title?: string }) {
  const c = scoreColor(value)
  return (
    <span title={title} className="inline-block min-w-[2.4rem] text-center rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums"
      style={{ background: `${c}14`, color: c }}>
      {value == null ? '—' : value}
    </span>
  )
}

/** Năm ô điểm lớn (trung bình của site, hoặc điểm của một trang) */
export function PillarTiles({ scores }: { scores: Partial<Record<Pillar, number | null>> | null }) {
  return (
    <div className="grid grid-cols-5 gap-3">
      {PILLARS.map((p) => {
        const v = scores?.[p.key] ?? null
        const c = scoreColor(v)
        return (
          <div key={p.key} className="card p-3" title={p.help}>
            <div className="flex items-baseline justify-between">
              <span className="font-bold">{p.name}</span>
              <span className="text-2xl font-bold tabular-nums" style={{ color: c }}>{v ?? '—'}</span>
            </div>
            <div className="text-xs text-gray-500">{p.sub}</div>
            <div className="h-1.5 rounded bg-gray-100 mt-2 overflow-hidden">
              <div className="h-full rounded" style={{ width: `${v ?? 0}%`, background: c }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function RunStatus({ run }: { run: ScanRun | null }) {
  if (!run) return <span className="text-gray-500">Chưa quét</span>
  if (run.status === 'running') {
    return <span className="text-blue-700">Đang quét… {run.pages_fetched}/{run.pages_found || '?'} trang</span>
  }
  if (run.status === 'failed') return <span className="text-red-700" title={run.error ?? ''}>Quét lỗi: {(run.error ?? '').slice(0, 80)}</span>
  return <span className="text-gray-600">Quét lúc {fmtTime(run.finished_at)} · {run.pages_fetched} trang{run.pages_changed ? ` · ${run.pages_changed} trang đổi nội dung` : ''}</span>
}
