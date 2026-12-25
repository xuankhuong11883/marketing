/**
 * Tải trang web công khai một cách an toàn (chặn SSRF). MỌI request ra ngoài của
 * phần SEO đi qua đây: URL do admin nhập, sitemap và link trong trang đều là dữ
 * liệu không tin được — một sitemap trỏ tới `http://127.0.0.1:5435` hay
 * `http://169.254.169.254/` là đủ để máy chủ tự đọc hộ dịch vụ nội bộ.
 *
 *   · chỉ http/https, chỉ cổng 80/443;
 *   · kiểm IP NGAY LÚC KẾT NỐI (hàm `lookup` của socket), không phải kiểm trước
 *     rồi để thư viện tự phân giải lại — DNS đổi giữa hai lần là lọt (DNS rebinding);
 *   · tự theo chuyển hướng, tối đa 3 lần, kiểm lại từng bước;
 *   · trần dung lượng + thời gian.
 */
import dns from 'dns'
import http from 'http'
import https from 'https'
import net from 'net'
import zlib from 'zlib'
import type { LookupFunction } from 'net'

export const CRAWLER_UA = 'Mozilla/5.0 (compatible; MarketingHubSEO/1.0; +https://remak.vn)'

export class SafeFetchError extends Error {
  constructor(message: string, public code: 'blocked' | 'network' | 'timeout' | 'too_large' | 'redirects') {
    super(message)
    this.name = 'SafeFetchError'
  }
}

export interface SafeResponse {
  status:     number
  url:        string            // URL cuối cùng sau chuyển hướng
  redirects:  string[]          // các URL đã đi qua
  headers:    http.IncomingHttpHeaders
  body:       string
}

export interface SafeFetchOptions {
  maxBytes?:     number
  timeoutMs?:    number
  maxRedirects?: number
  userAgent?:    string
  method?:       'GET' | 'HEAD'
  accept?:       string
}

/** IP thuộc dải nội bộ / đặc biệt — không bao giờ được kết nối tới */
export function isBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number]
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)        // CGNAT
      || (a === 169 && b === 254)                  // link-local + metadata cloud
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)                    // 192.0.0.0/24 + 192.0.2.0/24
      || (a === 198 && (b === 18 || b === 19))     // benchmark
      || (a === 198 && b === 51) || (a === 203 && b === 0)
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase()
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isBlockedIp(mapped[1]!)
    return v === '::' || v === '::1' || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')
      || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('ff') || v.startsWith('64:ff9b') || v.startsWith('2001:db8')
  }
  return true
}

/** Kiểm URL trước khi gọi: giao thức, cổng, tên máy chủ là IP nội bộ */
export function checkUrl(raw: string): URL {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new SafeFetchError(`URL không hợp lệ: ${raw}`, 'blocked')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SafeFetchError(`Chỉ nhận http/https: ${raw}`, 'blocked')
  if (u.username || u.password) throw new SafeFetchError('URL không được chứa tài khoản/mật khẩu.', 'blocked')
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80)
  if (port !== 80 && port !== 443) throw new SafeFetchError(`Chỉ nhận cổng 80/443: ${raw}`, 'blocked')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host) && isBlockedIp(host)) throw new SafeFetchError(`Địa chỉ nội bộ bị chặn: ${host}`, 'blocked')
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) throw new SafeFetchError(`Tên máy nội bộ bị chặn: ${host}`, 'blocked')
  return u
}

/** `lookup` cho socket: phân giải rồi loại mọi IP nội bộ — kết nối dùng ĐÚNG IP đã kiểm */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as any)(err)
    const list = (addresses as dns.LookupAddress[]).filter((a) => !isBlockedIp(a.address))
    if (!list.length) {
      return (callback as any)(new SafeFetchError(`${hostname} trỏ tới địa chỉ nội bộ — bị chặn.`, 'blocked'))
    }
    if ((options as dns.LookupOptions).all) return (callback as any)(null, list)
    ;(callback as any)(null, list[0]!.address, list[0]!.family)
  })
}

function requestOnce(u: URL, opts: Required<SafeFetchOptions>): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request(u, {
      method: opts.method,
      lookup: guardedLookup,
      headers: {
        'User-Agent': opts.userAgent,
        Accept: opts.accept,
        'Accept-Encoding': 'gzip, deflate, br',
        'Accept-Language': 'vi,en;q=0.8',
      },
      timeout: opts.timeoutMs,
    }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400 || opts.method === 'HEAD') {
        res.resume()
        return resolve({ status, headers: res.headers, body: '' })
      }
      const enc = String(res.headers['content-encoding'] ?? '').toLowerCase()
      const stream = enc.includes('br') ? res.pipe(zlib.createBrotliDecompress())
        : enc.includes('gzip') ? res.pipe(zlib.createGunzip())
        : enc.includes('deflate') ? res.pipe(zlib.createInflate())
        : res
      const chunks: Buffer[] = []
      let size = 0
      stream.on('data', (c: Buffer) => {
        size += c.length
        if (size > opts.maxBytes) {
          req.destroy(new SafeFetchError(`Trang lớn hơn ${Math.round(opts.maxBytes / 1e6)}MB — bỏ qua.`, 'too_large'))
          return
        }
        chunks.push(c)
      })
      stream.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
      stream.on('error', (e: Error) => reject(e instanceof SafeFetchError ? e : new SafeFetchError(`Lỗi giải nén: ${e.message}`, 'network')))
    })
    req.on('timeout', () => req.destroy(new SafeFetchError(`Quá ${opts.timeoutMs / 1000} giây không phản hồi.`, 'timeout')))
    req.on('error', (e) => reject(e instanceof SafeFetchError ? e : new SafeFetchError(e.message, 'network')))
    req.end()
  })
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeResponse> {
  const opts: Required<SafeFetchOptions> = {
    maxBytes: options.maxBytes ?? 5_000_000,
    timeoutMs: options.timeoutMs ?? 20_000,
    maxRedirects: options.maxRedirects ?? 3,
    userAgent: options.userAgent ?? CRAWLER_UA,
    method: options.method ?? 'GET',
    accept: options.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  }
  let url = checkUrl(rawUrl)
  const redirects: string[] = []
  for (let hop = 0; ; hop++) {
    const r = await requestOnce(url, opts)
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      if (hop >= opts.maxRedirects) throw new SafeFetchError(`Chuyển hướng quá ${opts.maxRedirects} lần.`, 'redirects')
      redirects.push(url.toString())
      url = checkUrl(new URL(r.headers.location, url).toString())
      continue
    }
    return { status: r.status, url: url.toString(), redirects, headers: r.headers, body: r.body }
  }
}
