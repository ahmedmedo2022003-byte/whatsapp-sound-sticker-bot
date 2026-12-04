/**
 * أدوات التحقق: تحليل WebP وحساب المدة
 * مستخدمة في الاختبارات وفي التشغيل العادي
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * بيحلل WebP أنيميشن ويحسب مدة كل الإطارات
 * مهم: ANMF duration عند offset idx+20
 */
export function analyzeWebpFrames(buf) {
    const out = { isAnimated: false, frames: 0, totalMs: 0, width: 0, height: 0 }
    if (!Buffer.isBuffer(buf) || buf.length < 12) return out
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return out

    const vp8x = buf.indexOf(Buffer.from('VP8X', 'ascii'))
    if (vp8x > 0 && vp8x + 18 <= buf.length) {
        out.width = 1 + buf.readUIntLE(vp8x + 12, 3)
        out.height = 1 + buf.readUIntLE(vp8x + 15, 3)
    }

    if (buf.indexOf(Buffer.from('ANIM', 'ascii')) > 0) out.isAnimated = true

    let pos = 0
    while (true) {
        const idx = buf.indexOf(Buffer.from('ANMF', 'ascii'), pos)
        if (idx < 0) break
        if (idx + 23 <= buf.length) {
            out.totalMs += buf.readUIntLE(idx + 20, 3)
            out.frames++
        }
        pos = idx + 4
    }
    return out
}

/** بيرجع مدة أي ملف ميديا بالثواني */
export async function probeDuration(ffmpegPath, file) {
    let stderr = ''
    try {
        await run(ffmpegPath, ['-hide_banner', '-i', file], { timeout: 30_000 })
    } catch (e) {
        stderr = String(e?.stderr || '')
    }
    const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    if (!m) return 0
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

/** بيتأكد إن مدة الستيكر = مدة الصوت (فرق أقل من tolerance) */
export function durationsMatch(webpMs, audioSec, tolerance = 0.15) {
    const webpSec = webpMs / 1000
    return Math.abs(webpSec - audioSec) <= tolerance
}
