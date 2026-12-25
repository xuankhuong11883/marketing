'use client'

/**
 * Chi tiết một website: điểm 5 trụ, Core Web Vitals, bảng 25 hạng mục (5 trụ × 5,
 * theo ảnh "cụm SEO hiện đại"), "Việc cần sửa" (gom theo tiêu chí, nghiêm trọng
 * lên đầu) và danh sách trang — bấm một trang để xem từng tiêu chí kèm cách sửa.
 */
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { Badge, Notice, PageTitle, useApp } from '@/components/Shell'
import { PillarTiles, RunStatus, ScoreChip, useSeoMeta } from '@/components/Seo'
import { api, errMsg, fmtTime } from '@/lib/api'
import {
  KIND_LABEL, PILLARS, PILLAR_NAME, SEVERITY, shortUrl,
  type CategoryMeta, type Pillar, type SeoCategory, type SeoIssue, type SeoPageDetail, type SeoPageRow, type SeoSite,
} from '@/lib/seo'

const PAGE_SIZE = 50

export default function SeoSitePage() {
  const id = Number(useParams<{ id: string }>().id)
  const { user } = useApp()
  const [site, setSite] = useState<SeoSite | null>(null)
  const [tab, setTab] = useState<'categories' | 'issues' | 'pages'>('categories')
  const [issueCategory, setIssueCategory] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [openPage, setOpenPage] = useState<number | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const loadSite = useCallback(async () => {
    const r = await api<{ data: SeoSite }>(`/admin/seo/sites/${id}`)
    setSite((prev) => {
      // Lượt quét vừa xong ⇒ tải lại danh sách việc + trang
      if (prev?.last_run?.status === 'running' && r.data.last_run?.status !== 'running') setReloadKey((k) => k + 1)
      return r.data
    })
  }, [id])
  useEffect(() => { loadSite().catch((e) => setMsg({ kind: 'error', text: errMsg(e) })) }, [loadSite])

  const running = site?.last_run?.status === 'running'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => { loadSite().catch(() => {}) }, 4000)
    return () => clearInterval(t)
  }, [running, loadSite])

  async function scan() {
    setMsg(null)
    try {
      await api(`/admin/seo/sites/${id}/scan`, { body: {} })
      await loadSite()
    } catch (e) {
      setMsg({ kind: 'error', text: errMsg(e) })
    }
  }

  if (!site) return <div className="text-sm text-gray-500">{msg ? <Notice kind="error">{msg.text}</Notice> : 'Đang tải…'}</div>

  const v = site.vitals
  return (
    <div className="max-w-6xl">
      <PageTitle title={site.name}
        sub={`${site.base_url} · ${site.tier === 'main' ? 'Site chính' : 'Chỉ giám sát'}${site.brand_name ? ` · ${site.brand_name}` : ''}`}
        actions={<>
          <Link href="/seo" className="btn">← Websites</Link>
          {user.role !== 'staff' && <button className="btn btn-primary" disabled={running} onClick={scan}>{running ? 'Đang quét…' : 'Quét ngay'}</button>}
        </>} />
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      <div className="text-sm mb-3"><RunStatus run={site.last_run} /></div>
      {!site.last_run && <Notice kind="info">Site chưa được quét. Bấm "Quét ngay" — mất vài phút tuỳ số trang.</Notice>}

      <PillarTiles scores={site.averages} />

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-600 mt-3 mb-5">
        <span>{site.averages?.pages ?? 0} trang</span>
        {!!site.averages?.blocked && <span className="text-red-700">{site.averages.blocked} trang dính lỗi chặn</span>}
        {!!site.averages?.errors && <span className="text-amber-700">{site.averages.errors} trang không tải được</span>}
        {v && !v.error && (
          <span title={`Đo ${fmtTime(v.fetched_at)} — người dùng Chrome thật trên điện thoại, 28 ngày`}>
            Core Web Vitals (di động): LCP {v.lcp != null ? `${(v.lcp / 1000).toFixed(1)}s` : '—'} · INP {v.inp ?? '—'}ms · CLS {v.cls != null ? v.cls.toFixed(2) : '—'}
          </span>
        )}
        {v?.error && <span>Core Web Vitals: {v.error}</span>}
      </div>

      <div className="flex gap-1 border-b border-[var(--line)] mb-4">
        {([['categories', 'Theo hạng mục'], ['issues', `Việc cần sửa${site.issue_counts ? ` (${site.issue_counts.critical + site.issue_counts.warning + site.issue_counts.info})` : ''}`], ['pages', 'Các trang']] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-4 py-2 text-sm -mb-px border-b-2 ${tab === k ? 'border-blue-600 text-blue-700 font-semibold' : 'border-transparent text-gray-600'}`}>{label}</button>
        ))}
      </div>

      {tab === 'categories' && <CategoriesTab siteId={id} reloadKey={reloadKey}
        onShowIssues={(key) => { setIssueCategory(key); setTab('issues') }} />}
      {tab === 'issues' && <IssuesTab siteId={id} reloadKey={reloadKey} onOpenPage={setOpenPage}
        category={issueCategory} onCategory={setIssueCategory} />}
      {tab === 'pages' && <PagesTab siteId={id} reloadKey={reloadKey} onOpenPage={setOpenPage} />}

      {openPage && <PageDrawer pageId={openPage} onClose={() => setOpenPage(null)} />}
    </div>
  )
}

/**
 * 25 hạng mục xếp thành 5 cột theo trụ, đúng bố cục ảnh. Điểm hạng mục = trung
 * bình có trọng số của các tiêu chí trong nó trên mọi trang; hạng mục chỉ có lỗi
 * audit cấp site thì hiện số lỗi; hạng mục chưa có cách đo ghi "Chưa đo".
 */
function CategoriesTab({ siteId, reloadKey, onShowIssues }: { siteId: number; reloadKey: number; onShowIssues: (key: string) => void }) {
  const [cats, setCats] = useState<SeoCategory[] | null>(null)
  const [scanned, setScanned] = useState(true)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    api<{ data: SeoCategory[]; scanned: boolean }>(`/admin/seo/sites/${siteId}/categories`)
      .then((r) => { setCats(r.data); setScanned(r.scanned) }).catch((e) => setError(errMsg(e)))
  }, [siteId, reloadKey])

  if (error) return <Notice kind="error">{error}</Notice>
  if (!cats) return <div className="text-sm text-gray-500">Đang tải…</div>
  const sel = cats.find((c) => c.key === open)
  const issuesOf = (c: SeoCategory) => c.issue_counts.critical + c.issue_counts.warning + c.issue_counts.info

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {PILLARS.map((pl) => (
          <div key={pl.key}>
            <div className="mb-2">
              <span className="font-bold">{pl.name}</span> <span className="text-xs text-gray-500">— {pl.sub}</span>
            </div>
            <div className="grid gap-2">
              {cats.filter((c) => c.pillar === pl.key).map((c) => {
                const n = issuesOf(c)
                const active = open === c.key
                return (
                  <button key={c.key} onClick={() => setOpen(active ? null : c.key)}
                    className={`card p-2.5 text-left transition ${active ? 'ring-2 ring-blue-500' : 'hover:bg-gray-50'} ${c.unmeasured ? 'opacity-60' : ''}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium leading-tight">{c.name}</div>
                        <div className="text-xs text-gray-500 leading-tight">{c.vi}</div>
                      </div>
                      <CategoryStatus c={c} scanned={scanned} />
                    </div>
                    {!c.unmeasured && c.score != null && n > 0 && (
                      <div className="text-xs mt-1" style={{ color: SEVERITY[c.issue_counts.critical ? 'critical' : c.issue_counts.warning ? 'warning' : 'info']!.color }}>
                        {n} việc cần sửa
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {sel && (
        <div className="card p-4 mt-4">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div>
              <div className="font-semibold">{PILLAR_NAME[sel.pillar]} · {sel.name} <span className="font-normal text-gray-500">— {sel.vi}</span></div>
              {sel.note && <div className="text-sm text-gray-600 mt-0.5">{sel.note}</div>}
            </div>
            <button className="btn btn-sm" onClick={() => setOpen(null)}>Đóng</button>
          </div>
          {sel.rules.length > 0 && (
            <table className="table mt-2">
              <thead><tr><th>Tiêu chí</th><th className="text-center">Điểm TB</th><th>Trang chưa đạt</th></tr></thead>
              <tbody>
                {sel.rules.map((r) => (
                  <tr key={r.id}>
                    <td>{r.label}{r.blocking && <span className="text-red-700 text-xs font-semibold"> (chặn)</span>}</td>
                    <td className="text-center"><ScoreChip value={r.score} /></td>
                    <td className="text-xs">{r.pages ? `${r.failing}/${r.pages} trang` : 'Không áp dụng cho trang nào'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {issuesOf(sel) > 0
            ? <button className="btn btn-primary btn-sm mt-3" onClick={() => onShowIssues(sel.key)}>Xem {issuesOf(sel)} việc cần sửa</button>
            : !sel.unmeasured && scanned && <div className="text-sm text-green-700 mt-3">Không có việc nào cần sửa trong hạng mục này.</div>}
        </div>
      )}
      <div className="text-xs text-gray-500 mt-4">
        Bấm một hạng mục để xem tiêu chí bên trong. Ô mờ là hạng mục chưa đo được ở bản hiện tại. Chỉ trụ SEO là điều kiện cứng;
        AEO, GEO, AIO, SXO là giả thuyết cho tới khi có số đo hiện diện trên AI.
      </div>
    </div>
  )
}

function CategoryStatus({ c, scanned }: { c: SeoCategory; scanned: boolean }) {
  if (c.unmeasured) return <span className="badge bg-gray-100 text-gray-600 shrink-0">Chưa đo</span>
  if (c.score != null) return <ScoreChip value={c.score} />
  if (!scanned) return <ScoreChip value={null} />
  const n = c.issue_counts.critical + c.issue_counts.warning + c.issue_counts.info
  if (!n) return <span className="text-xs font-semibold text-green-700 shrink-0">✓ Ổn</span>
  const sev = SEVERITY[c.issue_counts.critical ? 'critical' : c.issue_counts.warning ? 'warning' : 'info']!
  return <span className="text-xs font-semibold shrink-0" style={{ color: sev.color }}>{n} lỗi</span>
}

function IssuesTab({ siteId, reloadKey, onOpenPage, category, onCategory }: {
  siteId: number; reloadKey: number; onOpenPage: (id: number) => void; category: string; onCategory: (key: string) => void
}) {
  const meta = useSeoMeta()
  const catName = (key: string | null) => meta?.categories.find((c) => c.key === key)
  const [severity, setSeverity] = useState('')
  const [pillar, setPillar] = useState('')
  const [rows, setRows] = useState<SeoIssue[] | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<number | null>(null)

  useEffect(() => {
    const qs = new URLSearchParams({ limit: '200', ...(severity && { severity }), ...(pillar && { pillar }), ...(category && { category }) })
    api<{ data: SeoIssue[] }>(`/admin/seo/sites/${siteId}/issues?${qs}`).then((r) => setRows(r.data)).catch((e) => setError(errMsg(e)))
  }, [siteId, severity, pillar, category, reloadKey])

  return (
    <div>
      <div className="flex gap-2 mb-3">
        <select className="input max-w-[12rem]" value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="">Mọi mức</option>
          {Object.entries(SEVERITY).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
        </select>
        <select className="input max-w-[14rem]" value={pillar} onChange={(e) => setPillar(e.target.value)}>
          <option value="">Mọi trụ</option>
          {PILLARS.map((p) => <option key={p.key} value={p.key}>{p.name} — {p.sub}</option>)}
        </select>
        <select className="input max-w-[16rem]" value={category} onChange={(e) => onCategory(e.target.value)}>
          <option value="">Mọi hạng mục</option>
          {PILLARS.map((p) => (
            <optgroup key={p.key} label={p.name}>
              {meta?.categories.filter((c) => c.pillar === p.key && !c.unmeasured).map((c) => <option key={c.key} value={c.key}>{c.name} — {c.vi}</option>)}
            </optgroup>
          ))}
        </select>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {rows && rows.length === 0 && <div className="card p-5 text-sm text-gray-600">Không có việc nào{severity || pillar || category ? ' khớp bộ lọc' : ''}.</div>}
      <div className="grid gap-2">
        {rows?.map((i) => {
          const sev = SEVERITY[i.severity]!
          const expanded = open === i.id
          return (
            <div key={i.id} className="card p-3">
              <div className="flex items-start gap-3 cursor-pointer" onClick={() => setOpen(expanded ? null : i.id)}>
                <Badge label={sev.label} color={sev.color} />
                <span className="badge bg-gray-100 text-gray-700 shrink-0" title={catName(i.category)?.vi}>
                  {PILLAR_NAME[i.pillar]}{catName(i.category) ? ` · ${catName(i.category)!.name}` : ''}
                </span>
                <div className="flex-1 text-sm">
                  <div className="font-medium">{i.message}</div>
                  {i.url && i.affected <= 1 && <div className="text-xs text-gray-500 truncate">{shortUrl(i.url)}</div>}
                </div>
                <span className="text-xs text-gray-400">{expanded ? '▲' : '▼'}</span>
              </div>
              {expanded && (
                <div className="mt-2 pl-2 text-sm">
                  {i.hint && <div className="bg-blue-50 border border-blue-100 rounded px-3 py-2 mb-2 text-blue-900">Cách sửa: {i.hint}</div>}
                  {i.page_id && <button className="btn btn-sm" onClick={() => onOpenPage(i.page_id!)}>Xem chi tiết trang</button>}
                  {i.samples.length > 0 && (
                    <div>
                      <div className="text-xs text-gray-500 mb-1">{i.affected > i.samples.length ? `${i.samples.length} trang đầu trong ${i.affected}:` : 'Các trang:'}</div>
                      <ul className="space-y-0.5">
                        {i.samples.map((s) => (
                          <li key={s.id}><button className="text-blue-700 hover:underline text-left break-all" onClick={() => onOpenPage(s.id)}>{shortUrl(s.url)}</button></li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function PagesTab({ siteId, reloadKey, onOpenPage }: { siteId: number; reloadKey: number; onOpenPage: (id: number) => void }) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('worst')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<{ rows: SeoPageRow[]; total: number } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => { setPage(1) }, [q, kind, sort])
  useEffect(() => {
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE), sort, ...(q && { q }), ...(kind && { kind }) })
      api<{ data: SeoPageRow[]; total: number }>(`/admin/seo/sites/${siteId}/pages?${qs}`)
        .then((r) => setData({ rows: r.data, total: r.total })).catch((e) => setError(errMsg(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [siteId, q, kind, sort, page, reloadKey])

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1
  return (
    <div>
      <div className="flex gap-2 mb-3">
        <input className="input max-w-xs" placeholder="Tìm theo đường dẫn / tiêu đề" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input max-w-[10rem]" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Mọi loại trang</option>
          {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select className="input max-w-[14rem]" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="worst">Kém nhất trước (SEO)</option>
          {PILLARS.filter((p) => p.key !== 'seo').map((p) => <option key={p.key} value={p.key}>Kém nhất trước ({p.name})</option>)}
          <option value="best">Tốt nhất trước</option>
          <option value="changed">Mới đổi nội dung</option>
          <option value="url">Theo đường dẫn</option>
        </select>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="card overflow-x-auto">
        <table className="table">
          <thead>
            <tr><th>Trang</th><th>Loại</th>{PILLARS.map((p) => <th key={p.key} className="text-center">{p.name}</th>)}<th>Số từ</th></tr>
          </thead>
          <tbody>
            {data?.rows.map((r) => (
              <tr key={r.id} className="cursor-pointer hover:bg-gray-50" onClick={() => onOpenPage(r.id)}>
                <td className="max-w-md">
                  <div className="font-medium truncate">{r.title || shortUrl(r.url)}</div>
                  <div className="text-xs text-gray-500 truncate">
                    {shortUrl(r.url)}
                    {r.status_code !== 200 && <span className="text-red-700"> · {r.fetch_error ?? `HTTP ${r.status_code}`}</span>}
                    {r.blocked && <span className="text-red-700"> · dính lỗi chặn</span>}
                  </div>
                </td>
                <td className="text-xs">{r.kind ? KIND_LABEL[r.kind] : '—'}</td>
                {PILLARS.map((p) => <td key={p.key} className="text-center"><ScoreChip value={r[`score_${p.key}` as const]} /></td>)}
                <td className="text-xs tabular-nums">{r.word_count ?? '—'}</td>
              </tr>
            ))}
            {data && data.rows.length === 0 && <tr><td colSpan={8} className="text-gray-500">Không có trang nào.</td></tr>}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-2 mt-3 text-sm">
          <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>← Trước</button>
          <span>Trang {page}/{pages} · {data?.total} trang web</span>
          <button className="btn btn-sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Sau →</button>
        </div>
      )}
    </div>
  )
}

function PageDrawer({ pageId, onClose }: { pageId: number; onClose: () => void }) {
  const meta = useSeoMeta()
  const [p, setP] = useState<SeoPageDetail | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    setP(null)
    api<{ data: SeoPageDetail }>(`/admin/seo/pages/${pageId}`).then((r) => setP(r.data)).catch((e) => setError(errMsg(e)))
  }, [pageId])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const scores = p && (Object.fromEntries(PILLARS.map((x) => [x.key, p[`score_${x.key}` as const]])) as Record<Pillar, number | null>)
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/20" onClick={onClose}>
      <div className="w-full max-w-2xl h-full overflow-y-auto bg-white shadow-xl p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <div className="font-bold">{p?.title || 'Trang'}</div>
            {p && <a href={p.url} target="_blank" rel="noreferrer" className="text-xs text-blue-700 hover:underline break-all">{p.url}</a>}
          </div>
          <button className="btn btn-sm" onClick={onClose}>Đóng</button>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        {!p && !error && <div className="text-sm text-gray-500">Đang tải…</div>}
        {p && (
          <>
            <div className="text-xs text-gray-500 mb-3">
              {p.kind ? KIND_LABEL[p.kind] : '—'} · {p.word_count ?? 0} từ · quét {fmtTime(p.fetched_at)}
              {p.content_changed_at && <> · nội dung đổi lần cuối {fmtTime(p.content_changed_at)}</>}
            </div>
            {p.status_code !== 200 && <Notice kind="error">{p.fetch_error ?? `Trang trả về HTTP ${p.status_code}`}</Notice>}
            {p.blocked && <Notice kind="error">Trang dính lỗi chặn — xử lý trước mọi việc khác.</Notice>}
            {scores && p.status_code === 200 && <PillarTiles scores={scores} />}
            {PILLARS.map((pl) => {
              const fs = p.findings.filter((f) => f.pillar === pl.key)
              if (!fs.length) return null
              return (
                <div key={pl.key} className="mt-4">
                  <div className="font-semibold text-sm mb-1">{pl.name} <span className="font-normal text-gray-500">— {pl.sub}</span></div>
                  {groupByCategory(fs, meta?.categories.filter((c) => c.pillar === pl.key) ?? [], meta?.rule_category ?? {}).map(([cat, items]) => (
                    <div key={cat?.key ?? 'other'} className="mb-2">
                      {cat && <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mt-2 mb-0.5">{cat.name} · {cat.vi}</div>}
                      <ul className="space-y-1">
                        {items.map((f) => (
                          <li key={f.id} className={`text-sm rounded px-2 py-1.5 ${f.points === null ? 'text-gray-400' : f.points === 0 ? 'bg-red-50' : f.points === 1 ? 'bg-amber-50' : ''}`}>
                            <span className="mr-1.5">{f.points === null ? '·' : f.points === 2 ? '✓' : f.points === 1 ? '◐' : '✗'}</span>
                            <b className="font-medium">{f.label}</b>{f.blocking && <span className="text-red-700 font-semibold"> (chặn)</span>}: {f.message}
                            {f.hint && f.points !== 2 && f.points !== null && <div className="text-xs text-gray-600 mt-0.5 ml-5">→ {f.hint}</div>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )
            })}
            <div className="text-xs text-gray-400 mt-4">Bộ luật {p.rules_version ?? '—'}</div>
          </>
        )}
      </div>
    </div>
  )
}

/** Xếp tiêu chí của một trụ theo thứ tự hạng mục; trong mỗi hạng mục, tiêu chí trượt lên đầu. */
function groupByCategory(fs: SeoPageDetail['findings'], cats: CategoryMeta[], ruleCat: Record<string, string>) {
  const sorted = [...fs].sort((a, b) => (a.points ?? 3) - (b.points ?? 3))
  if (!cats.length) return [[null, sorted]] as Array<[CategoryMeta | null, typeof fs]>
  const out: Array<[CategoryMeta | null, typeof fs]> = cats
    .map((c) => [c, sorted.filter((f) => ruleCat[f.id] === c.key)] as [CategoryMeta, typeof fs])
    .filter(([, items]) => items.length > 0)
  const rest = sorted.filter((f) => !cats.some((c) => ruleCat[f.id] === c.key))
  if (rest.length) out.push([null, rest])
  return out
}
