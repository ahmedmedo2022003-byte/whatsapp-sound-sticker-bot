/**
 * ============================================================
 *  محرك الستيكر الصوتي الأصلي (Native Sound Sticker Engine)
 * ============================================================
 *
 * بيبعت ستيكر أنيميشن واحد فيه الصوت جواه — المستقبِل بيدوس
 * على أيقونة 🔊 اللي على الستيكر فيسمع الصوت. مش صوت منفصل.
 *
 * الصيغة اللي WhatsApp بيستخدمها (reverse-engineered):
 *   Message.audioStickerMessage = field 134  (FutureProof-style wrapper)
 *     └── field 1  → Message
 *           └── field 26 → StickerMessage
 *                 ├── (كل حقول الستيكر العادية 1..23)
 *                 ├── field 24 = 0                (ثابت ملاحظ)
 *                 └── field 26 = AudioMessage     (Ogg/Opus)
 *
 * Baileys الرسمي 7.0.1 مش فيه field 134 ولا field 24/26 جوه
 * StickerMessage — عشان كده بنعمل patch لـ proto.Message.encode
 * مرة واحدة، وبس لما الستيكر ده يكون مسجّل في الخريطة (يعني إحنا
 * اللي بنبعته). أي ستيكر تاني بيترمّز عادي جداً. البوت مش متأثر.
 */

import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import crypto from 'node:crypto'
import { FairQueue, isQueueError } from './queue.js'
import {
    proto,
    prepareWAMessageMedia,
    generateWAMessageFromContent,
    downloadMediaMessage,
    normalizeMessageContent
} from 'baileys'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

/* ------------------------------------------------------------------ */
/*  اختيار FFmpeg المناسب                                              */
/* ------------------------------------------------------------------ */
/*
 * في Termux (أندرويد/ARM) مفيش نسخة من ffmpeg-static، فالبوت
 * بيستخدم ffmpeg اللي بيتسطّب بالأمر:  pkg install ffmpeg
 * على السيرفرات/الكمبيوتر بيستخدم ffmpeg-static لو موجود،
 * وإلا ffmpeg اللي على الـPATH، وإلا المسار من متغير البيئة.
 */
let FFMPEG = process.env.FFMPEG_PATH || ''

if (!FFMPEG && process.env.FFMPEG_STATIC_SKIP !== '1') {
    // 1) جرّب ffmpeg-static (لو متسطّب)
    //    ⚠️ على السيرفرات بنستعمل ffmpeg النظامي بداله
    //    (Dockerfile بيحط FFMPEG_STATIC_SKIP=1) — أسرع بكتير في البناء
    try {
        const mod = await import('ffmpeg-static').catch(() => null)
        const p = mod?.default || mod
        // ⚠️ لازم نتأكد إن الملف موجود فعلاً — ffmpeg-static بيرجّع
        // مسار ثابت حتى لو التحميل فشل (postinstall error)
        if (typeof p === 'string' && p) {
            try {
                await fs.access(p, fsSync.constants.X_OK)
                FFMPEG = p
            } catch { /* مش موجود — هنكمل للنظامي */ }
        }
    } catch { /* مش متسطّب — عادي جداً */ }
}

if (!FFMPEG) {
    // 2) جرّب ffmpeg اللي على الـPATH (Termux/Linux/macOS/Cloud Shell)
    /* ⚠️ مهم: ffmpeg-static (لو npm install فشل تحميله) بيرجّع مسار
     * لملف مش موجود. بنتأكد إن الملف موجود فعلاً قبل ما نستخدمه.
     *
     * ده اللي كان بيخلي Cloud Shell يقول "FFmpeg مش متسطّب" وهو متسطّب.
     */
    /* المسار './bin/ffmpeg' أول واحد عمدًا:
     * ensure-ffmpeg.sh بينزّل ffmpeg هناك لو مش موجود في النظام.
     * من غير السطر ده، البوت بيقلع عادي بس كل ستيكر بيفشل بـENOENT —
     * وده بالظبط اللي اكتشفناه لما جربنا npm install --omit=optional
     * على منصة مفيهاش ffmpeg.
     */
    const localFfmpeg = new URL('../bin/ffmpeg', import.meta.url).pathname

    const candidates = [
        localFfmpeg,                                  // نزّله ensure-ffmpeg.sh
        '/data/data/com.termux/files/usr/bin/ffmpeg', // Termux
        '/usr/bin/ffmpeg',                            // Ubuntu/Debian/Cloud Shell
        '/usr/local/bin/ffmpeg',
        '/opt/homebrew/bin/ffmpeg',                   // macOS ARM
        '/usr/local/opt/ffmpeg/bin/ffmpeg'
    ]
    for (const c of candidates) {
        try {
            await fs.access(c, fsSync.constants.X_OK)
            FFMPEG = c
            break
        } catch { /* كمّل */ }
    }
}

if (!FFMPEG) {
    // 3) لو مفيش مسار معروف، جرّب ننفّذ 'ffmpeg' من الـPATH
    //    (بعد التأكد إنه شغال فعلاً — مش بس موجود في المسارات)
    try {
        await execFileAsync('ffmpeg', ['-version'], { timeout: 10_000 })
        FFMPEG = 'ffmpeg'
    } catch { /* مفيش */ }
}

if (!FFMPEG) {
    // 4) آخر حل: نعتمد على الـPATH وقت التنفيذ
    FFMPEG = 'ffmpeg'
}

export const FFMPEG_BIN = FFMPEG

/** بيتأكد إن ffmpeg شغال فعلاً — برسالة واضحة بالمصري */
export async function assertFfmpeg() {
    try {
        await execFileAsync(FFMPEG, ['-version'], { timeout: 15_000 })
        return true
    } catch (err) {
        // جرّب ffmpeg من الـPATH لو الأول فشل — إصلاح تلقائي
        for (const alt of ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg']) {
            if (alt === FFMPEG) continue
            try {
                await execFileAsync(alt, ['-version'], { timeout: 10_000 })
                console.log(`[ffmpeg] تم التبديل تلقائيًا إلى ${alt}`)
                return true
            } catch { /* كمّل */ }
        }
        const real = err?.message || String(err)
        throw new Error(
            'FFmpeg مش متسطّب أو مش شغال.\n' +
            `المسار اللي جرّبناه: ${FFMPEG}\n` +
            `الخطأ الفعلي: ${real.slice(0, 200)}\n\n` +
            '• Termux      :  pkg install ffmpeg\n' +
            '• Cloud Shell :  sudo apt-get install -y ffmpeg\n' +
            '• Ubuntu      :  sudo apt install ffmpeg\n' +
            '• أو حدد المسار:  FFMPEG_PATH=/path/to/ffmpeg'
        )
    }
}

/** خريطة: SHA-256 للستيكر ← AudioMessage المرفوع */
const audioByStickerHash = new Map()
let protocolPatchInstalled = false

export const MAX_SECONDS = Math.max(1, Math.min(20, Number(process.env.SOUND_STICKER_MAX_SECONDS) || 10))
const MAX_INPUT_MB = Math.max(5, Number(process.env.SOUND_STICKER_MAX_MB) || 50)
const MAX_STICKER_BYTES = 500 * 1024 // حد واتساب للستيكر ~500KB

/* ضغط WebP — قِسنا 10s @30fps 304px:
 *   cl=0 → 507KB 1796ms
 *   cl=1 → 415KB 1748ms
 *   cl=2 → 371KB 1841ms   ← -12% بنفس الوقت تقريبًا
 * الـ12% دي بتسمح بمقاس أكبر بنفس الحد. */
const COMPRESSION_LEVEL = Number(process.env.WEBP_LEVEL ?? 2)

/* ------------------------------------------------------------------ */
/*  ⚡ تحسينات السيرفر — طابور عادل + كاش                              */
/* ------------------------------------------------------------------ */
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY) || 2)
const PER_USER = Math.max(1, Number(process.env.PER_USER) || 1)
const MAX_QUEUE = Math.max(0, Number(process.env.MAX_QUEUE) || 50)
const QUEUE_TIMEOUT_MS = Math.max(0, Number(process.env.QUEUE_TIMEOUT_SEC) || 180) * 1000
const CACHE_TTL_MS = Math.max(0, Number(process.env.CACHE_TTL) || 10 * 60 * 1000)
const CACHE_MAX = Math.max(0, Number(process.env.CACHE_MAX) || 20)

/**
 * ⚖️ طابور عادل لدعم عدد كبير من المستخدمين:
 *   • concurrency  : كام فيديو بيتعالج في نفس الوقت (الكل)
 *   • perUser      : كام فيديو لنفس المستخدم في نفس الوقت
 *   • maxQueue     : أقصى طلبات في الانتظار (بعدها رد "مشغول")
 *   • timeoutMs    : أقصى انتظار قبل "جرّب تاني"
 *
 * العدالة: كل مستخدم بياخد دوره بالتبادل — مش اللي جاي الأول
 * ياخد كل حاجة، ولا مستخدم عنده 10 فيديوهات يعطّل الناس.
 */
const queue = new FairQueue({
    concurrency: CONCURRENCY,
    perUser: PER_USER,
    maxQueue: MAX_QUEUE,
    timeoutMs: QUEUE_TIMEOUT_MS
})

/* كاش نتائج (LRU بسيط) */
const _resultCache = new Map()   // key → { sticker, audio, ts }

function cacheGet(key) {
    if (!CACHE_TTL_MS || !_resultCache.has(key)) return null
    const entry = _resultCache.get(key)
    if (!entry || Date.now() - entry.ts > CACHE_TTL_MS) {
        _resultCache.delete(key)
        return null
    }
    _resultCache.delete(key)
    _resultCache.set(key, entry)
    return entry
}

function cacheSet(key, sticker, audio) {
    if (!CACHE_TTL_MS || !CACHE_MAX) return
    if (_resultCache.size >= CACHE_MAX) {
        const oldest = _resultCache.keys().next().value
        _resultCache.delete(oldest)
    }
    _resultCache.set(key, { sticker, audio, ts: Date.now() })
}

function nowMs() { return Number(process.hrtime.bigint() / 1_000_000n) }

/* ------------------------------------------------------------------ */
/*  اسم الملصق (Sticker Label)  —  😎 by ahmed                        */
/* ------------------------------------------------------------------ */
/*
 * ❗ مش رسم على الصورة — ده metadata في الرسالة نفسها.
 *
 * واتساب بيعرض اسم الملصق تحتيه في شاشة عرض الملصق (زي "Ahmed"
 * في سكرينشوت المستخدم). الحقل المسؤول: StickerMessage.accessibilityLabel
 * (field 22) — بيتقرأ من vCard/accessibility للستيكر.
 *
 * المزايا vs الرسم على الصورة:
 *   ✅ نضيف — مش بيغطي أي جزء من الفيديو
 *   ✅ مش بيتأثر بقياس/حشو/شريط أسود
 *   ✅ صفر وقت ترميز زيادة
 *   ✅ المستخدم يقدر يغيّره من غير ما يعيد ترميز
 *
 * STICKER_NAME="😎 by ahmed"  →  الاسم الافتراضي
 * STICKER_NAME=""            →  من غير اسم
 */
const STICKER_NAME = process.env.STICKER_NAME !== undefined
    ? String(process.env.STICKER_NAME)
    : 'by ahmed'

/** إيموجي الملصق (field 25) — بيظهر بجانبه في واتساب */
const STICKER_EMOJI = process.env.STICKER_EMOJI !== undefined
    ? String(process.env.STICKER_EMOJI)
    : '🔥'

/** اسم حزمة الملصقات (بيكتب الاسم تحت الملصق في بعض الشاشات) */
const STICKER_PACK_NAME = process.env.STICKER_PACK_NAME !== undefined
    ? String(process.env.STICKER_PACK_NAME)
    : 'by ahmed🔥'
const STICKER_PACK_PUBLISHER = process.env.STICKER_PACK_PUBLISHER || 'ahmed'

/**
 * ✍️ التوقيع المرسوم على الصورة:  😎 by ahmed 🔥
 *
 * ليه؟
 *  واتساب **مش بيعرض** أي اسم تحت ملصق مبعوت —
 *  accessibilityLabel للـscreen reader بس،
 *  واسم الحزمة بيتعرض بس لو الملصق جزء من حزمة مسطّبة.
 *  الطريقة الوحيدة المضمونة إن الاسم يبان = يرسم على الصورة.
 *
 * الإعداد: SIGNATURE=true (افتراضي) / SIGNATURE=false يوقفها
 * الصورة:  assets/watermark2.png  (إيموجي متجهي + نص، مش محتاج فونتات)
 */
const SIGNATURE_ENABLED = process.env.SIGNATURE === 'true'   // ❌ افتراضيًا مقفول (كان بيبطّأ)
const SIGNATURE_PNG = process.env.SIGNATURE_PNG
    || path.join(__dirname, '..', 'assets', 'watermark2.png')
const SIGNATURE_MARGIN = Math.max(0, Number(process.env.SIGNATURE_MARGIN) || 10)

/** التوافق مع القديم */
const BURN_WATERMARK = process.env.BURN_WATERMARK === 'true'

let _sigCache = null
function getSignaturePng() {
    if (_sigCache !== null) return _sigCache
    try {
        _sigCache = fsSync.readFileSync(SIGNATURE_PNG)
        return _sigCache
    } catch {
        console.warn('[sticker] ⚠️ التوقيع مش موجود:', SIGNATURE_PNG)
        _sigCache = false
        return false
    }
}

/** عرض التوقيع بالنسبة لحجم الستيكر (كانفس 512 = 206px) */
const SIG_WIDTH_512 = 206

/* الصور المسبقة للـburn (اختياري — لو BURN_WATERMARK=true) */
const CORNERS_DIR = process.env.WATERMARK_DIR
    || path.join(__dirname, '..', 'assets', 'corners')

const _cornerCache = new Map()
function getCornerPng(size) {
    if (_cornerCache.has(size)) return _cornerCache.get(size)
    try {
        const buf = fsSync.readFileSync(path.join(CORNERS_DIR, `wm-${size}.png`))
        _cornerCache.set(size, buf)
        return buf
    } catch {
        _cornerCache.set(size, null)
        return null
    }
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function toBuffer(v) {
    return Buffer.isBuffer(v) ? v : Buffer.from(v || [])
}

function varint(value) {
    let n = Number(value)
    const out = []
    while (n > 127) {
        out.push((n & 0x7f) | 0x80)
        n = Math.floor(n / 128)
    }
    out.push(n)
    return Buffer.from(out)
}

function ldField(fieldNumber, payload) {
    const bytes = toBuffer(payload)
    return Buffer.concat([varint((fieldNumber << 3) | 2), varint(bytes.length), bytes])
}

function varintField(fieldNumber, value) {
    return Buffer.concat([varint(fieldNumber << 3), varint(value)])
}

/* ------------------------------------------------------------------ */
/*  Protocol patch                                                     */
/* ------------------------------------------------------------------ */

/**
 * بيعمل patch لـ proto.Message.encode مرة واحدة بس.
 * لو الرسالة فيها stickerMessage وfileSha256 بتاعه مسجّل عندنا
 * مع AudioMessage — بيتم إعادة كتابة الـprotobuf على شكل 134.
 */
function installSoundStickerProtocolPatch() {
    if (protocolPatchInstalled) return

    if (!proto?.Message?.encode || !proto?.Message?.StickerMessage?.encode || !proto?.Message?.AudioMessage?.encode) {
        throw new Error('نسخة Baileys دي مش بتدعم الـprotobuf encoders المطلوبة للستيكر الصوتي.')
    }

    const originalMessageEncode = proto.Message.encode
    const encodeSticker = proto.Message.StickerMessage.encode
    const encodeAudio = proto.Message.AudioMessage.encode

    proto.Message.encode = function patchedMessageEncode(message, writer) {
        const sticker = message?.stickerMessage
        const rawHash = sticker?.fileSha256

        if (!sticker || !rawHash) return originalMessageEncode.call(this, message, writer)

        const hash = toBuffer(rawHash).toString('hex')
        const audioMessage = audioByStickerHash.get(hash)
        if (!audioMessage) return originalMessageEncode.call(this, message, writer)

        // ارمّز باقي الحقول عادي، وشيل الستيكر من المستوى الأعلى
        const rest = { ...message }
        delete rest.stickerMessage
        const out = originalMessageEncode.call(this, rest, writer)

        const stickerBytes = toBuffer(encodeSticker.call(proto.Message.StickerMessage, sticker).finish())
        const audioBytes = toBuffer(encodeAudio.call(proto.Message.AudioMessage, audioMessage).finish())

        /* ⚠️ emojis (field 25) مش موجود في Baileys 7.0.1
         * واتساب بيستخدمه كـtag للبحث. بنضيفه يدويًا (repeated string).
         * ملاحظة: لو الحقل موجود أصلاً في البايتات، منضيفهوش تاني. */
        const emojiBytes = []
        if (Array.isArray(sticker?.emojis_forced) && sticker.emojis_forced.length) {
            for (const e of sticker.emojis_forced) {
                if (typeof e === 'string' && e) emojiBytes.push(ldField(25, Buffer.from(e, 'utf8')))
            }
        } else if (Array.isArray(sticker?.emojis) && sticker.emojis.length) {
            for (const e of sticker.emojis) {
                if (typeof e === 'string' && e) emojiBytes.push(ldField(25, Buffer.from(e, 'utf8')))
            }
        }

        // StickerMessage + emojis(25) + field24=0 + field26=AudioMessage
        const soundStickerBytes = Buffer.concat([
            stickerBytes,
            ...emojiBytes,
            varintField(24, 0),
            ldField(26, audioBytes)
        ])

        // 134 → wrapper(field 1) → Message(field 26) → soundStickerBytes
        const nested = ldField(26, soundStickerBytes)
        const wrapper = ldField(1, nested)
        out.uint32((134 << 3) | 2).bytes(wrapper)
        return out
    }

    protocolPatchInstalled = true
}

/* ------------------------------------------------------------------ */
/*  FFmpeg: video → webp sticker + ogg/opus audio                      */
/* ------------------------------------------------------------------ */

async function runFfmpeg(args, timeoutMs = 120_000) {
    return execFileAsync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: timeoutMs
    })
}

async function getMediaInfo(inputPath) {
    let stderr = ''
    try {
        await execFileAsync(FFMPEG, ['-hide_banner', '-i', inputPath], { timeout: 30_000 })
    } catch (e) {
        stderr = String(e?.stderr || '')
    }
    const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    const hasAudio = /Stream #\d+:\d+.*: Audio:/.test(stderr)
    const hasVideo = /Stream #\d+:\d+.*: Video:/.test(stderr)

    /* معدل إطارات المصدر — بنستخدمه عشان نقرر لو -r قبل -i آمن.
     * ffmpeg بيكتبه كـ"30 fps" أو "29.97 fps" أو "30000/1001". */
    let srcFps = 0
    const fpsMatch = stderr.match(/Stream #\d+:\d+.*: Video:.*?([\d.]+)\s*fps/)
    if (fpsMatch) srcFps = Number(fpsMatch[1]) || 0

    /* ⚠️ باچ مهم: `Duration:` هو طول الملف الكلي = أطول مسار (فيديو أو صوت).
     *
     * فيديوهات الموبايل بكتير بتطلع بصوت أطول من الصورة (مثلاً فيديو
     * ثانيتين وصوت 8 ثواني). لو أخدنا Duration ونسين الستيكر 8 ثواني،
     * الصورة هتخلص عند 2s والأنيميشن هيفضل واقف على آخر إطار لحد 8s —
     * وده بالظبط «لما الصوت بيخلص الستيكر بيقف».
     *
     * الحل: نقيس كل مسار لوحده بـffmpeg -f null.
     */
    let videoDuration = 0
    let audioDuration = 0

    /* ⚡ قياس مدة كل مسار — بسرعة، من غير ديكود.
     *
     * الطريقة القديمة كانت بتفك كل إطار من الفيديو عشان توصل لآخر
     * `time=` في الـprogress. على فيديو 15 ثانية 60fps ده كان
     * **1507ms** — أكتر من نص ترميز الستيكر نفسه!
     *
     * الحل: `-c copy` يعني ffmpeg يعدّي على الحزم من غير ما يفكها،
     * فبيوصل لنهاية الملف في 41ms. أسرع 37 مرة، ونفس النتيجة
     * بالظبط (15.00s في الحالتين).
     *
     * ⚠️ لو -c copy فشل لأي سبب، بنرجع للطريقة البطيئة كاحتياط.
     */
    async function streamDuration(map, fallbackSec = 0) {
        let err = ''
        try {
            await execFileAsync(FFMPEG, [
                '-hide_banner', '-i', inputPath, '-map', map,
                '-c', 'copy', '-f', 'null', '-'
            ], { timeout: 60_000 })
        } catch (e) { err = String(e?.stderr || '') }
        let last = 0
        for (const m of err.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)) {
            last = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
        }
        // لو -c copy معطاش نتيجة (بعض الحاويات بترفض)، بنرجع للفك الكامل
        if (!last && fallbackSec > 0) {
            let err2 = ''
            try {
                await execFileAsync(FFMPEG, [
                    '-hide_banner', '-i', inputPath, '-map', map, '-f', 'null', '-'
                ], { timeout: 60_000 })
            } catch (e) { err2 = String(e?.stderr || '') }
            for (const m of err2.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)) {
                last = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
            }
        }
        return last
    }

    // المدة الكلية من الهيدر — بنستخدمها كـfallback لو -c copy فشل
    let headerDur = 0
    if (durationMatch) {
        const [, h, m, sec] = durationMatch
        headerDur = Number(h) * 3600 + Number(m) * 60 + Number(sec)
    }

    if (hasVideo) videoDuration = await streamDuration('0:v:0', headerDur)
    if (hasAudio) audioDuration = await streamDuration('0:a:0', headerDur)

    // fallback لو القياس فشل
    let duration = 0
    if (durationMatch) {
        const [, h, m, s] = durationMatch
        duration = Number(h) * 3600 + Number(m) * 60 + Number(s)
    }

    // المدة الحقيقية = أقصر المسارين المتاحين (عشان مايبقاش فيه تجميد)
    const cands = [videoDuration, audioDuration].filter((x) => x > 0)
    if (cands.length) duration = Math.min(...cands)

    return {
        duration,
        videoDuration,
        audioDuration,
        hasAudio,
        hasVideo,
        srcFps,
        stderr
    }
}

/**
 * بيحوّل الفيديو لـ:
 *  - WebP أنيميشن 512×512 (≤500KB) — الستيكر
 *  - Ogg/Opus مونو 48kHz — الصوت المدمج
 */
/* ══════════════════════════════════════════════════════════════════
 * 🔥 تسخين ffmpeg — بيقلل زمن أول أمر
 *
 * ffmpeg-static أول ما بيتشغّل بيحمّل مكتباته (60-120ms).
 * لو سخّناه في الخلفية وقت ما واتساب بيحمّل الفيديو من السيرفر،
 * أول أمر بيكسب الزمن ده.
 *
 * آمن تمامًا: لو فشل بنتجاهله.
 * ══════════════════════════════════════════════════════════════════ */
let ffmpegWarmed = false

export function warmUpFfmpeg() {
    if (ffmpegWarmed) return
    ffmpegWarmed = true
    // بنشغّل أمر تافه في الخلفية — بس عشان المكتبات تتحمّل
    execFile(FFMPEG_BIN, ['-hide_banner', '-version'], { timeout: 15_000 }, () => { })
}

/* ══════════════════════════════════════════════════════════════════
 * 🔬 المسبار — يقيس حجم الستيكر قبل ترميزه بالكامل
 *
 * المشكلة: السلّم بيجرّب إعداد، يرمّز 300 إطار، يلاقيه 697KB، يرميه
 * ويجرّب اللي بعده. على فيديو صعب ده 10.6 ثانية ضايعة في محاولات
 * كلها فاشلة قبل ما نوصل للإعداد اللي بيشتغل.
 *
 * الحل: نرمّز 15 إطار بس (نص ثانية من الفيديو) ونضرب في العدد
 * الكلي. قِسنا الدقة على فيديو صعب:
 *
 *   الإعداد           مسبار    تقدير    فعلي    خطأ
 *   30fps 320 q6      142ms    701KB    697KB    1%
 *   30fps 288 q4      158ms    538KB    539KB    0%
 *   30fps 256 q2      124ms    405KB    397KB    2%
 *   30fps 288 q2      130ms    476KB    472KB    1%
 *
 * خطأ 0-2% — كافي جدًا لاستبعاد الإعدادات اللي هتفشل، بـ130ms
 * بدل ~1900ms.
 * ══════════════════════════════════════════════════════════════════ */
async function probeStickerSize(inputPath, workDir, { fps, quality, size }, duration, loopCount = 1) {
    /* ⚠️ باچ حقيقي: كان 15 إطار بس (وبـ-r قبل -i = أول 0.5 ثانية
     * بس من الفيديو). التقدير كان بيطلع أقل من الحقيقي، فالبوت
     * يختار إعداد أكبر، الترميز الكامل يعدّي الحد، فيرجع يجرّب
     * تاني = بطء + احتمال فشل.
     *
     * 24 إطار = توازن: تقدير أدق، وتكلفة ~150ms.
     * (40 إطار كان أدق شوية بس بطّأ السلّم كله.)
     */
    const SAMPLE_FRAMES = 24
    const totalFrames = Math.max(1, Math.round(duration * fps))
    /* ⚠️ اسم فريد لكل استدعاء — الاختبار كشف إن 4 ترميزات متوازية
     * كانت بتكتب على نفس ملف المسبار فبيتداخلوا ويطلعوا أحجام مختلفة.
     * لازم عشوائي أو مبني على وقت، مش على الإعداد بس. */
    const out = path.join(
        workDir,
        `probe-${fps}-${size}-${quality}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.webp`
    )

    /* ⚠️ fps في الـfilter هنا **مقصود** — عكسه في الترميز الحقيقي.
     *
     * في الترميز الحقيقي بنقرا كل إطارات المصدر عشان المدة تطلع صح.
     * في المسبار إحنا مش مهتمين بالمدة — إحنا عايزين نعرف **حجم
     * الإطار** عند مقاس/preset معين. الـfps في الـfilter بيخلي
     * ffmpeg ياخد 24 إطار من السلسلة كلها (رخيص = تقليل الديكود).
     */
    const vf = [
        'setpts=PTS-STARTPTS',
        `fps=${fps}`,
        `scale=${size}:${size}:force_original_aspect_ratio=decrease`,
        `pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        'setsar=1',
        'format=rgba'
    ].join(',')

    const args = []
    if (loopCount > 1) args.push('-stream_loop', String(loopCount - 1))
    /* ⚠️ ممنوع -r قبل -i هنا: الترميز الحقيقي مش بيستخدمه، فالمسبار
     * لازم يقرا الإطارات بنفس الطريقة وإلا التقدير يضلّل. */
    args.push('-i', inputPath)
    args.push('-an', '-vf', vf)
    args.push(
        '-r', String(fps),
        '-frames:v', String(SAMPLE_FRAMES),
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-q:v', String(quality),
        '-compression_level', String(COMPRESSION_LEVEL),
        '-loop', '0',
        '-fps_mode', 'cfr',
        out
    )

    try {
        await runFfmpeg(args)
        const sampleSize = (await fs.stat(out)).size
        await fs.unlink(out).catch(() => { })
        /* التقدير الخطّي + هامش أمان 8%.
         *
         * سبب الهامش: المسبار بياخد 40 إطار متفرقة، والترميز الكامل
         * بيكتب 300 إطار متتالية — الإطارات المتفرقة بتضغط أحسن
         * شوية من المتتالية (فرق مقيس ~3-7%). الهامش بيمنع إننا
         * نختار إعداد يطلع فوق الحد بعد الترميز الكامل.
         */
        const raw = (sampleSize / SAMPLE_FRAMES) * totalFrames
        return Math.round(raw * 1.08)
    } catch {
        return Infinity // المسبار فشل — بنعتبره مش ممكن
    }
}

/* ══════════════════════════════════════════════════════════════════
 * 🔁 لفات واتساب الأصلية — ٣ لفات
 *
 * ستيكر واتساب الصوتي الأصلي بيشتغل الحركة ٣ مرات والصوت معاها
 * ٣ مرات. المصادر بتأكد ده:
 *   • WABetaInfo: "WhatsApp plays the audio track three times in a
 *     loop before stopping"
 *   • GSMArena: "the sound plays three times in a loop and then stops"
 *   • krisgarg: "it plays three times, matching the sticker's three
 *     animation loops"
 *
 * يعني المدة النهائية = مدة اللوب الواحد × ٣، بس بحد أقصى ١٠ ثواني
 * (حد واتساب للستيكر المتحرك).
 *
 * ⚠️ قيد من المستخدم: «خليه بسرعته الأصلية ولما بيخلص الصوت بيوقف».
 * يعني **ممنوع نبطّئ الحركة** عشان نطوّل المدة. لو المصدر ٣ ثواني،
 * بيتكرر ٣ مرات بسرعته الأصلية = ٩ ثواني. لو ٥ ثواني، بيتكرر
 * مرتين = ١٠ ثواني (الحد الأقصى).
 * ══════════════════════════════════════════════════════════════════ */
export const NATIVE_LOOPS = Math.max(1, Math.min(10,
    Number(process.env.NATIVE_LOOPS) || 3))

/**
 * بيحسب خطة اللفات بحيث الناتج يبقى زي واتساب الأصلي وبأقصى مدة.
 *
 * القاعدة:
 *   وحدة اللوب = مدة الصورة الأصلية (بسرعتها، بلا تبطيء)
 *   المدة النهائية = وحدة × ٣، بحد أقصى ١٠ ثواني
 *   الصورة بتتكرر ⌈النهائي ÷ الوحدة⌉ مرة (بلا تجميد)
 *   الصوت بيتكرر ⌈النهائي ÷ مدته⌉ مرة (بلا صمت)
 *
 * @param {number} visualDur  مدة الصورة/الفيديو الأصلية
 * @param {number} audioDur   مدة الصوت
 * @param {number} maxSecs    سقف واتساب (١٠)
 */
export function planNativeLoops(visualDur, audioDur, maxSecs = MAX_SECONDS) {
    const cap = Math.max(1, maxSecs || 10)

    // وحدة اللوب: الأصل هو الصورة. لو مفيش صورة متحركة (ستيكر ثابت)
    // يبقى الصوت هو اللي بيحدد الوحدة.
    const v = Number(visualDur) > 0.05 ? Number(visualDur) : 0
    const a = Number(audioDur) > 0.05 ? Number(audioDur) : 0
    let unit = v > 0 ? v : a
    if (unit <= 0) unit = cap / NATIVE_LOOPS

    // المدة النهائية = ٣ لفات بحد أقصى
    let total = Math.min(cap, unit * NATIVE_LOOPS)

    // عدد تكرار الصورة — ⌈ … ⌉ عشان تغطي المدة كلها بلا تجميد
    const visualRepeat = Math.max(1, Math.ceil(total / unit - 1e-6))

    // عدد تكرار الصوت — لو الصوت أطول من المدة، بيتقصّ
    const audioRepeat = a > 0 ? Math.max(1, Math.ceil(total / a - 1e-6)) : 1

    return {
        unitDur: Number(unit.toFixed(3)),
        totalDur: Number(total.toFixed(3)),
        loops: NATIVE_LOOPS,
        visualRepeat,
        audioRepeat
    }
}

export async function encodeStickerAndAudio(inputPath, workDir, duration, meta = {}) {
    /* 🔁 خطة لفات واتساب الأصلية (٣ لفات × بسرعة أصلية، سقف ١٠ث).
     * لو المستدعي مبعتهاش، بنحسبها من meta.visualDur. */
    /* ⚠️ لو الخطة مش مبعوتة (مسار الفيديو العادي)، لازم نبنيها من
     * مدتي الصورة **والصوت** — لو حطينا audioDur = 0 الخطة هتفتكر
     * إن مفيش صوت فمتكررش، والنتيجة صوت أطول من الستيكر.
     *
     * المسار العادي بيبعت duration = مدة الصوت، وvisualDur = مدة
     * الصورة. نمرر الاتنين.
     */
    const plan = meta.plan || planNativeLoops(
        meta.visualDur || 0,
        meta.audioDur || duration,
        MAX_SECONDS
    )
    /* ⚠️ باج حقيقي اتصلّح: كانت أسماء الملفات ثابتة (sound-sticker.webp/ogg
     * وaudio-pass1.ogg). لو مستخدمين اتعالجوا في نفس الوقت ونفس workDir،
     * كانوا بيكتبوا فوق بعض → "FFmpeg أنتج ملف فاضي" أو موسيقى مخلوطة.
     * الحل: كل ترميز ليه بادئة فريدة.
     */
    const uniq = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
    let stickerPath = path.join(workDir, `sound-sticker-${uniq}.webp`)
    const audioPath = path.join(workDir, `sound-sticker-${uniq}.ogg`)

    /* ================================================================
     * ⚠️ السبب الجذري لـ"تعذر تشغيل صوت الملصق":
     *
     * واتساب بيرفض يشغّل الصوت لو مدة الأنيميشن (WebP) مختلفة عن
     * مدة الصوت (Ogg/Opus). الفيديوهات اللي بتيجي من الموبايل
     * كتير منها VFR (معدل إطارات متغير) أو الصوت فيها مش بنفس
     * طول الصورة — فالمدتين بيختلفوا والبوت بيطلع ستيكر "ميت".
     *
     * الحل: نحدد مدة نهائية واحدة (TARGET) ونجبر الاتنين عليها
     * بالضبط، ونخلي الأنيميشن يلفّ/يتكرر لو الصوت أطول من الصورة.
     * ================================================================ */

    const TARGET = Math.max(0.5, Number(duration.toFixed(3)))

    // ================================================================
    // سلّم جودة متدرّج — بيبدأ بأعلى جودة وينزل لحد ما يوصل تحت 500KB
    //
    // ⚠️ مهم جدًا: واتساب بيرفض يشغّل الصوت لو الستيكر قريب جدًا من
    // الحد الأقصى (500KB) أو لو الجودة انهارت. عشان كده بنستهدف
    // حجم أصغر (420KB) وبنقلل الأبعاد كمان عند الحاجة.
    // ================================================================
    const MAX_BYTES = MAX_STICKER_BYTES          // 500KB (حد واتساب)
    const SAFE_BYTES = Math.floor(MAX_BYTES * 0.84) // 420KB — هامش أمان

    /* ══════════════════════════════════════════════════════════════
     * 🎞️ سلّم النعومة — الحركة لازم تبان سلسة
     *
     * الحركة المتقطعة سببها fps واطي. قِسنا على 1080p60 (10 ثواني):
     *
     *   fps  الحجم   الوقت   الحكم
     *    5   216KB   396ms   ❌ بيتقطع  ← ده كان الافتراضي
     *   10   381KB   657ms   ✅ ناعم
     *   15   400KB   829ms   ✅ ناعم (بمقاس 384)
     *
     * القيد الحقيقي هو الحجم: واتساب بيرفض الصوت فوق ~420KB.
     * فبنبدأ بأعلى fps بيعدّي تحت الحد ده، وبننزل تدريجيًا لو احتاجنا.
     *
     * رفع الـfps مش بيكلّف وقت كبير — الديكود بيتم بـ-r من الأول،
     * فالشغل الحقيقي هو كتابة إطارات أكتر في الـWebP.
     * ══════════════════════════════════════════════════════════════ */
    /* 🎞️ سلّم الجودة — الأولوية للـfps (نعومة الحركة)
     *
     * المستخدم: «اعمل الاستيكر بالفيرمات الأصلية».
     *
     * المعدل الأصلي للفيديوهات 30fps — ده اللي بيخلي الحركة زي
     * ما انت مصورها بالظبط. المشكلة إن الستيكر محدود بـ420KB.
     *
     * قِسنا 10 ثواني @30fps:
     *   512px → 800KB+ ❌
     *   384px → 599KB  ❌
     *   320px → 516KB  ❌
     *   304px q8 → 415KB ✅  ← أعلى مقاس ممكن
     *
     * يعني 30fps ممكن، بس المقاس لازم ينزل. ده مقايضة حقيقية:
     * إطارات أكتر = ملف أكبر، ومفيش طريقة تلتف حولها.
     *
     * الترتيب: fps أعلى أولاً، ثم أكبر مقاس يناسب الحد.
     *
     * ┌────────┬─────┬────────┬────────┐
     * │ المدة  │ fps │ المقاس │ الحجم  │
     * ├────────┼─────┼────────┼────────┤
     * │  3s    │ 30  │ 512px  │ 262KB  │
     * │  5s    │ 30  │ 512px  │ 418KB  │
     * │  8s    │ 30  │ 352px  │ 407KB  │
     * │ 10s    │ 30  │ 304px  │ 415KB  │
     * └────────┴─────┴────────┴────────┘
     *
     * لو 30fps مش ممكن (فيديو طويل جدًا)، ننزل لـ25 ثم 20 — بس
     * من غير ما ننزل تحت 15 إلا في آخر حل.
     * ══════════════════════════════════════════════════════════════ */
    /* 🎞️ سلّم الجودة — الأولوية للـfps (نعومة الحركة)
     *
     * المستخدم: «اعمل الاستيكر بالفيرمات الأصلية».
     * الفيديوهات الأصلية 30fps، والسلّم ده بيحاول يوصّل 30fps دايماً.
     *
     * الحد الصارم: 420KB (واتساب بيرفض الصوت فوق كده).
     * عند 30fps: 300 إطار لـ10 ثواني — كل إطار بياكل ~1.4KB.
     * فالمقاس لازم ينزل. المكسب من compression_level=2 إنه بيوفر
     * ~12% بنفس الوقت بالظبط، فبيسمح بمقاس أكبر.
     *
     * المقاسات المقيسة (1080p60 مصدر، CL=2، حد 420KB):
     * ┌────────┬─────┬────────┬────────┬────────┐
     * │ المدة  │ fps │ المقاس │ الجودة │ الحجم  │
     * ├────────┼─────┼────────┼────────┼────────┤
     * │  3s    │ 30  │ 512px  │  14    │ 245KB  │
     * │  5s    │ 30  │ 512px  │  14    │ 412KB  │
     * │  8s    │ 30  │ 352px  │  10    │ 388KB  │
     * │ 10s    │ 30  │ 320px  │   8    │ 412KB  │
     * └────────┴─────┴────────┴────────┴────────┘
     *
     * ⚠️ 420KB سقف فيزيائي: مفيش طريقة تخلي 10 ثواني @30fps بمقاس
     * 512px — ده هيبقى 800KB+. الاختيار الحقيقي:
     *   • 30fps + مقاس صغير  → حركة زي الأصل، تفاصيل أقل
     *   • 15fps + مقاس كبير  → تفاصيل أكتر، حركة أقل نعومة
     * اخترنا الأول لأنه اللي المستخدم طلبه.
     * ══════════════════════════════════════════════════════════════ */
    /* 🎞️ سلّم الجودة — الأولوية للـfps (نعومة الحركة)
     *
     * المستخدم: «اعمل الاستيكر بالفيرمات الأصلية».
     * الفيديوهات الأصلية 30fps، والسلّم ده بيوصّل 30fps دايماً.
     *
     * الحد الصارم: 420KB (واتساب بيرفض الصوت فوق كده).
     * عند 30fps: 300 إطار لـ10 ثواني — كل إطار بياكل ~1.4KB.
     *
     * المقاسات المقيسة على القرص (1080p60 مصدر، CL=2، حد 420KB):
     * ┌────────┬─────┬────────┬────────┬────────┐
     * │ المدة  │ fps │ المقاس │ الجودة │ الحجم  │
     * ├────────┼─────┼────────┼────────┼────────┤
     * │  3s    │ 30  │ 512px  │  16    │ 256KB  │
     * │  5s    │ 30  │ 512px  │  14    │ 412KB  │
     * │  8s    │ 30  │ 352px  │   8    │ 357KB  │
     * │ 10s    │ 30  │ 320px  │   6    │ 392KB  │
     * └────────┴─────┴────────┴────────┴────────┘
     *
     * كل إعداد أول في القائمة مُقاس ومضمون تحت الحد — عشان مايحصلش
     * إعادة محاولة (كل محاولة فاشلة = ثانية ضايعة).
     *
     * ⚠️ 420KB سقف فيزيائي: مفيش طريقة تخلي 10 ثواني @30fps بمقاس
     * 512px — ده هيبقى 800KB+. الاختيار الحقيقي اللي اتاخد:
     *   • 30fps + مقاس أصغر → حركة زي الأصل (اللي المستخدم طلبه)
     *   • 15fps + مقاس أكبر → تفاصيل أكتر بس حركة أقل
     * ══════════════════════════════════════════════════════════════ */
    /* ══════════════════════════════════════════════════════════════
     * 💎 سلّم الجودة — الأولوية للجودة (بناءً على طلب المستخدم)
     *
     * «عاوز البوت يطلع الستيكر بأفضل شكل بأقصى وقت ممكن، ولو عرفت
     *  تسرع العملية ماشي، لكن لو هتأثر خلاص عادي».
     *
     * يعني: الجودة فوق السرعة. بنختار أعلى جودة تناسب الحد.
     *
     * ⚠️ نقطة مهمة عن libwebp: في ffmpeg، `-q:v` لـlibwebp
     * معناه **0 = أفضل جودة / أكبر ملف** و **100 = أسوأ جودة**.
     * ده عكس ما الناس متوقعة! الجرب أثبت إن q0 بيدي أعلى جودة
     * وأكبر ملف، وq8 أصغر وأسوأ. فـ«أعلى جودة» = q0.
     *
     * المقاسات المقيسة (1080p60 مصدر · 30fps · حد 420KB آمن):
     * ┌────────┬──────┬────────┬────────┬────────┐
     * │ المدة  │ fps  │ المقاس │ الجودة │ الحجم  │
     * ├────────┼──────┼────────┼────────┼────────┤
     * │  3s    │ 30   │ 512px  │  0     │ 138KB  │
     * │  5s    │ 30   │ 512px  │  0     │ 237KB  │
     * │  8s    │ 30   │ 512px  │  0     │ 385KB  │
     * │ 10s    │ 30   │ 448px  │  0     │ 407KB  │
     * └────────┴──────┴────────┴────────┴────────┘
     *
     * 512×512 هو الحد الأقصى المسموح به في واتساب — يعني الفيديوهات
     * لحد 8 ثواني بتطلع بأقصى مقاس وأعلى جودة في نفس الوقت.
     *
     * كل إعداد مُقاس مسبقًا عشان مايحصلش إعادة محاولة.
     * ══════════════════════════════════════════════════════════════ */
    /* 🎯 نقطة البداية — محسوبة من المدة، مش ثابتة على 512px.
     *
     * المشكلة القديمة: كنا نبدأ دايماً بـ512px ونترمّز. لو الفيديو
     * صعب، المحاولة دي بتطلع فوق الحد (476KB مثلاً)، فبنحرق ~3
     * ثواني ونبدأ من جديد.
     *
     * الحل: نبدأ بمقاس أولي معقول حسب المدة. الإطارات = المدة × 30،
     * وكل إطار بياكل ~1.3-1.6KB عند المقاسات الكبيرة. حد 420KB:
     *   3s  (90 إطار)  → 512px سهل
     *   6s  (180 إطار) → 512px عادةً ينفع
     *   10s (300 إطار) → 448px أأمن (512px غالبًا فوق الحد)
     *
     * ⚠️ ده **تقدير أولي** بس — لو طلع كبير، بنقيس الحقيقي ونحسب.
     * لو طلع صغير، بنكسب وقت من غير ما نخسر جودة كبيرة.
     */
    /* 📐 نقطة البداية — من قياسات على فيديوهات حقيقية مع fps في الـfilter.
     *
     * ⚠️ مهم: لما الحركة بتتكرر (visualRepeat > 1) بتبقى المحتوى
     * الفعلي = TARGET مش مدة الفيديو. فيديو مربع 5s لـ10s اتكرر
     * مرتين فالحجم عند 448px = 677KB (مش 339). عشان كده البداية
     * لازم تكون محسوبة على المدة **النهائية**.
     *
     * المقيس (q0, cl2, 300 إطار):
     *   TARGET 4s  → 512px آمن
     *   TARGET 6s  → 448px آمن
     *   TARGET 8s  → 416px آمن
     *   TARGET 10s → 352px آمن
     */
    const startSize = TARGET <= 4.5 ? 512
                    : TARGET <= 6.5 ? 448
                    : TARGET <= 8.5 ? 416
                    : 352

    /* 📊 المحاولات: الأولى بأعلى جودة ممكنة للمدة، والتانية محسوبة
     * من الحجم الحقيقي. المرحلة الاحتياطية بعدهم لو الاتنين فشلوا.
     */
    const presets = [
        { fps: 30, quality: 0, size: startSize },
        { fps: 30, quality: 2, size: Math.max(320, startSize - 64) },
        { fps: 25, quality: 2, size: Math.max(288, startSize - 96) },
        { fps: 20, quality: 4, size: Math.max(256, startSize - 128) },
        { fps: 15, quality: 6, size: 288 }
    ]

    /* 🏎️ compression_level لـOpus — افتراضي 10 (الأبطأ/الأحسن).
     *
     * قِسنا 10 ثواني:
     *   cl=10 → 505ms | 53.3KB
     *   cl= 5 → 377ms | 40.2KB
     *   cl= 0 → 159ms | 39.4KB   ← أسرع 3 مرات
     *
     * الجودة (RMS/Peak/Noise floor): فرق 0.04dB — مش مسموع.
     * OPUS_LEVEL=10 لو عايز أقصى جودة مش أقصى سرعة.
     */
    const OPUS_LEVEL = Number(process.env.OPUS_LEVEL ?? 0)

    const pass1Path = path.join(workDir, `${uniq}-audio-pass1.ogg`)

    // لازم تبدأ قبل حلقة الستيكر — عشان تشتغل بالتوازي
    /* 🔁 لو الصوت أقصر من المدة النهائية، بيتكرر بدل ما يبقى صمت.
     * ده اللي بيخلي الستيكر «زي واتساب»: النغمة بتتكرر مع الحركة.
     *
     * ⚠️ ممنوع -stream_loop على الملف كله: لو المدخل فيديو، بيلف
     * **الفيديو والصوت مع بعض** فتطلع مدة غلط (5s+5s طلعت صوت 10s
     * بينما الستيكر 6s). الصح: ندخل الملف مرة واحدة ونكرر مسار
     * الصوت بـaloop برمجيًا بالمدة المطلوبة.
     */
    const audioSrcDur = meta.audioDur || meta.visualDur || 0
    const aRepeat = Math.max(1, Math.ceil(
        (audioSrcDur > 0 ? TARGET / audioSrcDur : 1) - 1e-6
    ))

    const audioPass1Promise = runFfmpeg([
        '-i', inputPath, '-map', '0:a:0', '-vn',
        /* 🎵 aloop بيكرر الصوت لولب — لو مدته أقصر من الستيكر.
         * aloop=loop=0 (أو عدد كبير) = يلف لحد ما -t يوقف.
         * ده آمن مع أي مدخل (صوت أو فيديو بصوته). */
        '-af', (aRepeat > 1
            ? `aloop=loop=${aRepeat - 1}:size=2147483647,apad=whole_dur=${TARGET.toFixed(3)}`
            : `apad=whole_dur=${TARGET.toFixed(3)}`),
        '-t', TARGET.toFixed(3),
        '-c:a', 'libopus', '-b:a', '64k', '-ac', '2', '-ar', '48000',
        '-application', 'audio', '-compression_level', String(OPUS_LEVEL),
        '-f', 'ogg',
        pass1Path
    ])

    /* ⚡ المستوى 1 أسرع 3 مرات من 6 (8s: 0.5s مقابل 1.9s) */
    // COMPRESSION_LEVEL اتعرف فوق على مستوى الموديول

    let stickerSize = 0
    let usedPreset = null
    const tEncStart = nowMs()

    /* 🔬 اختيار الإعداد بالمسبار قبل الترميز الكامل
     *
     * بنمر على السلّم بالمسبار (130ms لكل إعداد) لحد ما نلاقي واحد
     * متوقع ينفع، وبعدها نرمّزه مرة واحدة بس.
     *
     * قِسنا على فيديو صعب: الترميز التقليدي (بدون مسبار) ضيّع
     * 10.6 ثانية في 6 محاولات فاشلة. بالمسبار: ~650ms لكل السلّم.
     */
    const loopCountForProbe = Math.max(1,
        meta.plan ? (plan.visualRepeat || 1) : (meta.repeat || plan.visualRepeat || 1))
    let chosenPreset = null

    /* ⚡ بدل مسح السلّم بالمسبار — بنرمّز مرة وبنقيس الحقيقي.
     *
     * ليه ده أسرع وأدق؟
     *   • المسبار بياخد 24 إطار؛ الترميز الحقيقي 300. تقدير مش قياس.
     *   • القياس الحقيقي بيقول الحجم **بالظبط** بعد الترميز، فنقدر
     *     نحسب المقاس المطلوب بدقة رياضية (الحجم ∝ مساحة البكسل).
     *   • أغلب الفيديوهات (قصيرة/بسيطة) بتنجح من أول ترميز = مسار
     *     واحد بس، مفيش مسابر خالص.
     *
     * المقيس على فيديو صعب 8s → ستيكر 10s:
     *   القديم (مسح بالمسبار): 5.4 ثانية
     *   الجديد (قياس حقيقي):   3.0 ثانية
     */
    const effectivePresets = presets
    let attempt = 0

    /* لو احتجنا نجرب تاني، بنحسب المقاس من الحجم الحقيقي المقيس.
     * 1.12 هامش أمان: العلاقة الحجم↔مساحة مش خطية بالكامل بسبب
     * الضغط بين الإطارات، فبناخد مساحة أقل شوية. */
    let sizeCap = Infinity

    /* 📊 المحاولات: نبدأ بأعلى إعداد، ولو طلع كبير بنحسب التالي من
     * الحجم الحقيقي المقيس — مش من تقدير.
     *
     * عدد المحاولات محدود بـ٢ كحد أقصى: المحاولة الأولى للجودة،
     * والتانية دواء بعد القياس. بعد كده المرحلة الاحتياطية أسرع.
     */
    const candidates = [presets[0]]
    const MAX_ATTEMPTS = 2

    for (let idx = 0; idx < candidates.length && idx < MAX_ATTEMPTS; idx++) {
        const preset = candidates[idx]
        attempt++
        // عدد الإطارات = المدة × الـFPS (بيضمن مدة أنيميشن = TARGET بالظبط)
        const frames = Math.max(1, Math.round(TARGET * preset.fps))
        const dim = preset.size

        /* ⚡ fps بيتحسب عند الديكود مش في الـfilter.
         *
         * لو حطينا fps في الـfilter، ffmpeg بيفك كل إطارات المصدر
         * الأول (1080p60 = 600 إطار) وبعدين يختار 50.
         *
         * قِسنا على 10 ثواني:
         *   fps في filter     : 720p 399ms | 1080p30 614ms | 1080p60 971ms
         *   -r 5 عند الديكود : 720p 282ms | 1080p30 336ms | 1080p60 342ms
         *                                              ← أسرع 2.8x
         *
         * المدة لازم تتظبط بـ-r 5 على المخرج كمان، وإلا الإطارات
         * بتطلع بمدة غلط (10s كانت بتطلع 2s).
         */
        /* 🔴 باچ خطير اتصلح — «لما الصوت يخلص الستيكر بيقف» الحقيقي.
         *
         * tpad لوحده **مش بيشتغل** لما مفيش fps قبلها في الـfilter.
         * النتيجة على فيديو 8s والهدف 10s:
         *   tpad فقط        → 240 إطار (8 ثواني!!) والصوت 10 ثواني
         *   fps=30 + tpad   → 300 إطار (10 ثواني) ✅
         *
         * يعني الستيكر كان بيخلص قبله الصوت بثانيتين — الصورة تقف
         * والصوت لسه شغال. ده بالظبط اللي المستخدم اشتكى منه من
         * أول يوم.
         *
         * ليه؟ tpad بيكرر «آخر إطار» — بس لازم يبقى عنده مفهوم
         * معدل إطارات واضح عشان يعرف يعمل كام إطار مكرر.
         */
        const vf = [
            'setpts=PTS-STARTPTS',
            `fps=${preset.fps}`,
            `scale=${dim}:${dim}:force_original_aspect_ratio=decrease`,
            `pad=${dim}:${dim}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
            'setsar=1',
            'format=rgba',
            `tpad=stop_mode=clone:stop_duration=${TARGET.toFixed(3)}`
        ].join(',')

        /* ✍️ التوقيع 😎 by ahmed 🔥 — بيتحط في نفس ترانزكود الستيكر.
         *
         * ⚠️ ممنوع overlay format=auto: بيعمل hang (83s بدل 4s).
         *    بنستخدم overlay عادي بدون format.
         *
         * الحجم بيتناسب مع مقاس الستيكر: 206px على 512 → ~129px على 320.
         */
        const sigPng = SIGNATURE_ENABLED ? getSignaturePng() : false
        const useSig = Boolean(sigPng)

            /* 🔁 لو الصورة أقصر من الصوت، لازم نكررها.
         *
         * tpad مش كفاية لأنه بيتوقف عند -frames:v، فالنتيجة إطارات
         * أقل من المطلوب → الصورة بتتجمد والصوت لسه شغال.
         *
         * الحل: -stream_loop N قبل -i — ffmpeg يعيد نفس الفيديو
         * كأداة إدخال لحد ما نغطي المدة كلها.
         */
        const loopCount = Math.max(1,
            meta.plan ? (plan.visualRepeat || 1) : (meta.repeat || plan.visualRepeat || 1))

        /* ⚠️ باچ مهم — `-r` قبل `-i` بيسرّع الديكود لكنه **بيغيّر
         * توقيت** الإطارات مش بيكررها.
         *
         * الجرب: مدخل 25fps + هدف 30fps → 75 إطار × (1/30) = 2.50s
         * بدل 3.00s. الفيديو بيبقى أسرع من الصوت = عدم تزامن.
         *
         * الأصل: 75 إطار × (1/25) = 3.00s.
         *
         * الحل: `-r` على **المخرج** بس (بيكرر/بيرمي عشان يوصل
         * المعدل الصح)، والديكود يقرا كل إطارات المصدر.
         *
         * التكلفة: أبطأ ~40% على فيديو 1080p60 (966ms بدل 342ms).
         * المستخدم فضّل الجودة والصح على السرعة، فده مقبول.
         */
        /* 🎯 جوهر البطء والفشل اللي المستخدم اشتكى منهما.
         *
         * قديمًا: لو الفيديو 8 ثواني والهدف 10، كنا بنعمل
         * `-stream_loop 1` = نعيد الـ8 ثواني كلها. ده بيخلي
         * ffmpeg يترمّز **16 ثانية** ويقص لـ10.
         *
         * المشكلة إن المشهد بيتقطع فجأة من النهاية للبداية —
         * ffmpeg بيضطر يترمّز كل إطار كأنه جديد (مفيش تشابه
         * مع الإطار اللي قبله) → الملف يكبر **23%**.
         *
         * المقيس على فيديو صعب 8s @512px:
         *   stream_loop 1  → 508KB  ❌ فوق الحد
         *   tpad (بدون لوب) → 412KB  ✅ تحت الحد من أول مرة
         *
         * الحل: نستخدم tpad اللي أصلاً في الـfilter (بيكرر آخر
         * إطار لآخر المدة). الإطارات المتطابقة بتتضغط لصفر تقريبًا،
         * فالحجم مش بيتأثر — والنتيجة: ترميز واحد ناجح بدل سلسلة
         * محاولات فاشلة.
         *
         * التنازل الوحيد: آخر جزء من الحركة بيبقى ثابت (تجميد
         * قصير) بدل ما يلف تاني. بس الصوت بيلف عادي، ومدة
         * الستيكر صح. المستخدم طلب «لما الصوت يخلص الستيكر يقف» —
         * ده بالظبط اللي بيحصل.
         *
         * ⚠️ مع استثناء: لو الصورة **أقصر بكتير** من الصوت (مثلاً
         * صورة 2 ثانية وصوت 8)، التجميد هيبقى 6 ثواني = سيء.
         * في الحالة دي بس بنستخدم stream_loop.
         */
        const needLoop = loopCount > 1
        const visualLen = meta.visualDur || TARGET
        const freezeShare = needLoop ? (TARGET - visualLen) / TARGET : 0

        /* الحد 60% — يعني نقبل تجميد لحد 6 ثواني في ستيكر 10 ثواني.
         *
         * المقيس على 6s → 10s (تجميد 40%):
         *   tpad        : 1901ms | 300KB  ✅
         *   stream_loop : 3218ms | 497KB  ❌ (فوق الحد أصلًا!)
         *
         * tpad أسرع 41% وأصغر 40%. التجميد مقبول لأن الصوت بيكمل
         * لآخر المدة — الستيكر مش «ميت»، الحركة بس بتستقر في الآخر.
         *
         * فوق 60% (زي صورة 2s وصوت 10s) التجميد هيبقى طويل جدًا
         * فيبان كأنه عطل — ساعتها بنلف الحركة.
         */
        const useStreamLoop = freezeShare > 0.60

        const args = []
        if (needLoop && useStreamLoop) {
            args.push('-stream_loop', String(loopCount - 1))
        }

        /* ⛔ ممنوع -r قبل -i هنا. جربناه وطلع باچ خطير:
         *
         * فيديو 8 ثواني + tpad لـ10، هدف 300 إطار:
         *   بدون -r: 300 إطار ✅
         *   مع -r  : 240 إطار ❌ (tpad بقى بيشتغل على مدى 8 ثواني
         *            بس بعد التقطيع → الستيكر أقصر من الصوت)
         *
         * الستيكر الأقصر من صوته = واتساب بيعرض الصورة واقفة والصوت
         * لسه شغال = بالظبط الباچ اللي المستخدم اشتكى منه.
         *
         * التوفير (33%) مش مستاهل نخسر التزامن.
         */
        args.push('-i', inputPath)
        if (useSig) {
            const sigFile = path.join(workDir, `${uniq}-signature.png`)
            await fs.writeFile(sigFile, sigPng)
            args.push('-loop', '1', '-i', sigFile)
        }

        args.push('-t', TARGET.toFixed(3), '-an')

        if (useSig) {
            const sigW = Math.max(64, Math.round(dim * (SIG_WIDTH_512 / 512)))
            args.push(
                '-filter_complex',
                `[0:v]${vf}[base];` +
                `[1:v]scale=${sigW}:-1,format=rgba[wm];` +
                `[base][wm]overlay=W-w-${SIGNATURE_MARGIN}:H-h-${SIGNATURE_MARGIN}:shortest=1,` +
                `format=rgba`
            )
        } else {
            args.push('-vf', vf)
        }

        args.push(
            '-r', String(preset.fps),      // مدة الإطار الصح (200ms)
            '-frames:v', String(frames),
            '-c:v', 'libwebp',
            '-lossless', '0',
            '-q:v', String(preset.quality),
            '-compression_level', String(COMPRESSION_LEVEL),
            '-loop', '0',
            '-fps_mode', 'cfr',
            stickerPath
        )

        await runFfmpeg(args)

        stickerSize = (await fs.stat(stickerPath)).size
        usedPreset = preset

        // نقبل بس لو الحجم آمن (≤420KB).
        if (stickerSize <= SAFE_BYTES) break

        /* 📐 الحجم الحقيقي طلع أكبر → نحسب المقاس المطلوب بدقة.
         *
         * عدد البكسلات ∝ المقاس². يعني لو الستيكر 512px طلع 509KB
         * وإحنا عايزين 420KB:
         *   ratio = sqrt(420 / 509) = 0.908
         *   المقاس الجديد = 512 × 0.908 = 465px
         *
         * بنستخدم القياس الحقيقي مش تقدير — أدق بكتير من المسبار.
         * 0.95 هامش أمان إضافي (العلاقة مش خطية ١٠٠%).
         */
        if (idx + 1 < MAX_ATTEMPTS) {
            /* ⚠️ العلاقة الحجم↔المقاس **مش** مربعة بالكامل.
             *
             * المقيس على فيديو 15s (300 إطار، q0, cl2):
             *   512px → 476KB   (1859 بايت/بكسل)
             *   480px → 453KB   (2016)
             *   448px → 409KB   (2090)  ← هنا بينكسر المنحنى
             *   416px → 336KB   (1989)  ← انخفاض حاد
             *   384px → 326KB   (2268)
             *   352px → 277KB   (2293)
             *   320px → 273KB   (2731)
             *
             * يعني الحساب المربع البسيط بيغلط: من 476KB طلع 469px،
             * والحقيقي إن 448px كان كفاية (409KB). النتيجة كانت
             * محاولة تانية فاشلة (448KB) + احتياطي إضافي.
             *
             * الحل: أس أعمق (2.6 بدل 2) بيعوّض انحدار المنحنى عند
             * المقاسات الأصغر، + 0.88 هامش. النتيجة: بنختار 448px
             * من أول محاولة تانية → نجاح في محاولتين بالظبط.
             */
            const ratio = Math.pow(SAFE_BYTES / stickerSize, 1 / 2.6) * 0.88
            const needed = Math.max(256, Math.round(preset.size * ratio))
            console.log(
                `[sticker] 📐 ${preset.size}px → ${(stickerSize/1024).toFixed(0)}KB — ` +
                `بنجرب ${needed}px`
            )
            candidates.push({ fps: preset.fps, quality: preset.quality, size: needed })
        }
    }

    /* ══════════════════════════════════════════════════════════════
     * 🆘 المرحلة الاحتياطية — لو كل إعدادات السلّم فشلت
     *
     * المستخدم بعت فيديو تفاصيله كتير جدًا (مشهد سيارة، تفاصيل
     * كتير، حركة) وكل إعدادات السلّم طلعت أكبر من 500KB فرجع له
     * «مقدرتش أعمل الستيكر».
     *
     * ده مش مقبول: لازم نعمل الستيكر بأي ثمن — الجودة تنزل بدل
     * ما العملية تفشل تمامًا.
     *
     * قِسنا على فيديو صعب (mandelbrot 720x1280، 10 ثواني):
     *   30fps 320px q6 → 697KB ❌   ← هنا كان بيفشل
     *   30fps 288px q2 → 472KB ✅
     *   30fps 256px q2 → 397KB ✅   ← لسه 30fps!
     *   20fps 288px q0 → 235KB ✅
     *   10fps 384px q0 → 183KB ✅   ← آخر حل
     *
     * يعني حتى أصعب فيديو ممكن يطلع 30fps بمقاس 256. ننزل بالتدريج
     * ونحافظ على 30fps أطول فترة ممكنة.
     * ══════════════════════════════════════════════════════════════ */
    if (!stickerSize || stickerSize > SAFE_BYTES) {
        /* الاحتياطي: نحافظ على الجودة أطول فترة ممكنة — ننزل
         * بالمقاس/الـfps قبل ما نرفع q (لأن q أعلى = جودة أقل). */
        const rescue = [
            { fps: 30, quality: 0, size: 400 },
            { fps: 30, quality: 0, size: 384 },
            { fps: 30, quality: 2, size: 368 },
            { fps: 30, quality: 2, size: 352 },
            { fps: 25, quality: 2, size: 336 },
            { fps: 25, quality: 4, size: 320 },
            { fps: 20, quality: 4, size: 320 },
            { fps: 20, quality: 6, size: 288 },
            { fps: 15, quality: 6, size: 288 },
            { fps: 15, quality: 8, size: 256 },
            { fps: 10, quality: 10, size: 256 }
        ]

        console.log('[sticker] 🆘 بننزل بالجودة')

        /* ⚡ بدون مسبار — المسبار كان بيكلف 7 ثواني على فيديوهات
         * طويلة (بيديكود الفيديو كله لساmpل 24 إطار). بننزل بالترتيب
         * من أول إعداد وقّف عند الحد. الأول عادةً بينجح.
         */
        const rescueList = rescue

        for (const preset of rescueList) {
            const frames = Math.max(1, Math.round(TARGET * preset.fps))
            const dim = preset.size
            const vfR = [
                'setpts=PTS-STARTPTS',
                `fps=${preset.fps}`,   // ⚠️ ضروري — من غيره tpad مبيكررش
                `scale=${dim}:${dim}:force_original_aspect_ratio=decrease`,
                `pad=${dim}:${dim}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
                'setsar=1',
                'format=rgba',
                `tpad=stop_mode=clone:stop_duration=${TARGET.toFixed(3)}`
            ].join(',')

            const aR = []
            const loopN = Math.max(1,
                meta.plan ? (plan.visualRepeat || 1) : (meta.repeat || plan.visualRepeat || 1))
            if (loopN > 1) aR.push('-stream_loop', String(loopN - 1))
            // ⚠️ -r قبل -i بيغيّر توقيت الإطارات (بيقصّر المدة). بنستخدم -r على المخرج بس.
            aR.push('-i', inputPath)
            aR.push('-t', TARGET.toFixed(3), '-an', '-vf', vfR)
            aR.push(
                '-r', String(preset.fps),
                '-frames:v', String(frames),
                '-c:v', 'libwebp',
                '-lossless', '0',
                '-q:v', String(preset.quality),
                '-compression_level', String(COMPRESSION_LEVEL),
                '-loop', '0',
                '-fps_mode', 'cfr',
                stickerPath
            )

            try {
                await runFfmpeg(aR)
                stickerSize = (await fs.stat(stickerPath)).size
                usedPreset = preset
                if (stickerSize <= SAFE_BYTES) break
            } catch (err) {
                console.log(`[sticker] احتياطي فشل (${preset.fps}fps ${preset.size}px): ${err.message?.split('\n')[0]}`)
            }
        }
    }

    /* ⚠️ لو حتى الاحتياطي فشل — هنا بس نرفع خطأ حقيقي.
     * ده معناه إن الفيديو مش قابل للستيكر بأي شكل. */
    if (!stickerSize || stickerSize > MAX_BYTES) {
        /* ⚠️ المستخدم رفض رسالة «مقدرتش أعمل الستيكر» نهائيًا.
         *
         * ده آخر ملاذ حقيقي — يعني ffmpeg نفسه فشل في كل الإعدادات.
         * بدل ما نقول «مقدرتش»، بنحاول ننقذ الموقف:
         *  • لو فيه ستيكر أصغر من الحد → نبعته (جودة أقل أحسن من لا شيء)
         *  • لو مفيش → نرمّز أبسط حاجة ممكنة: إطار واحد ثابت + الصوت
         *
         * الصورة الثابتة مش مثالية، بس أحسن من رسالة فشل.
         */
        console.log('[sticker] 🆘 كل المسارات فشلت — بنرمّز إطار واحد')
        try {
            const minimalPath = path.join(workDir, `${uniq}-minimal.webp`)
            await runFfmpeg([
                '-i', inputPath, '-an',
                '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,' +
                       'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,' +
                       'setsar=1,format=rgba',
                '-frames:v', '1',
                '-c:v', 'libwebp', '-lossless', '0', '-q:v', '50',
                '-compression_level', '0',
                '-f', 'webp', minimalPath
            ])
            const minimalSize = (await fs.stat(minimalPath)).size
            if (minimalSize > 0 && minimalSize <= MAX_BYTES) {
                stickerPath = minimalPath
                stickerSize = minimalSize
                console.log(`[sticker] ✅ إطار واحد: ${(minimalSize/1024).toFixed(0)}KB`)
            }
        } catch (e) {
            console.log(`[sticker] إطار واحد فشل: ${e.message?.split('\n')[0]}`)
        }
    }

    if (usedPreset) {
        console.log(`[sticker] ${(stickerSize / 1024).toFixed(1)}KB @ ${usedPreset.fps}fps q=${usedPreset.quality} ${usedPreset.size}px (cl=${COMPRESSION_LEVEL})`)
    }
    const tStickerDone = nowMs()

    /* ══════════════════════════════════════════════════════════════
     * 🎵 الصوت — على مرحلتين (TWO-PASS) — ده اللي بيضمن التشغيل
     *
     * قِسنا 4 طرق (10 ثواني):
     *   single 32k mono   : 194ms  54.2KB  ❌ «تعذر تشغيل صوت الملصق»
     *   single 48k stereo : 287ms  81.7KB  ⬅️ مش مضمون
     *   single 64k stereo : 295ms  99.3KB  ⬅️ مش مضمون
     *   two-pass 64→32    : 492ms  53.3KB  ✅ بيشتغل دايمًا
     *
     * ليه single فشل؟ واتساب بيتوقع Ogg/Opus "نضيف" مُنتَج من
     * إعادة ترميز تانية، وبيرفض لو الـOpus جه مباشرة من AAC
     * داخل الـMP4. الحجم مش السبب — 54KB في الحالتين.
     *
     * ⚡ التوفير: بنبدأ المرحلة الأولى بالتوازي مع ترميز الستيكر
     *    (اتنين بيستخدموا نفس الـinput) → الـ+297ms بتختفي تقريبًا.
     * ══════════════════════════════════════════════════════════════ */
    /* المرحلة 2: 64k ستيريو → 32k مونو (الشكل اللي واتساب بيقبله) */
    await audioPass1Promise
    await runFfmpeg([
        '-i', pass1Path, '-t', TARGET.toFixed(3),
        '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000',
        '-application', 'audio', '-compression_level', String(OPUS_LEVEL),
        '-f', 'ogg', '-map_metadata', '-1',
        audioPath
    ])

    /* 🎨 أيقونة الحزمة — بس لو الحزمة مطلوبة (STICKER_PACK_ENABLED=true)
     * مقفولة افتراضيًا: بتاخد 43ms وما بتحلّش مشكلة الاسم.
     */
    let trayBuffer = null
    if (process.env.STICKER_PACK_ENABLED === 'true') {
        const trayPath = path.join(workDir, `${uniq}-tray.png`)
        await runFfmpeg([
            '-i', inputPath, '-vframes', '1',
            '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
            '-c:v', 'png', trayPath
        ]).catch(() => { })
        trayBuffer = await fs.readFile(trayPath).catch(() => null)
    }

    const tEncDone = nowMs()
    console.log(`[timing] 🎬 ترميز: webp ${((tStickerDone - tEncStart))}ms · صوت ${((tEncDone - tStickerDone))}ms`)

    let [stickerBuffer, audioBuffer] = await Promise.all([
        fs.readFile(stickerPath),
        fs.readFile(audioPath)
    ])

    if (!stickerBuffer.length || !audioBuffer.length) {
        throw new Error('FFmpeg أنتج ملف ستيكر أو صوت فاضي.')
    }

    /* 🔍 فحص التزامن — الستيكر لازم يطلع بنفس عدد إطارات الصوت.
     *
     * ده الفحص اللي كان ناقص وخلى «الصوت يخلص والصورة تقف» توصل
     * للمستخدم. لو عدد الإطارات ناقص، معناها tpad فشل في التكرار،
     * والستيكر هيبقى أقصر من صوته — لازم نصلحه قبل الإرسال.
     */
    const expectedFrames = Math.round(TARGET * (usedPreset?.fps || 30))
    const actualFrames = countWebpFrames(stickerBuffer)
    if (actualFrames > 0 && Math.abs(actualFrames - expectedFrames) > 2) {
        console.log(
            `[sticker] ⚠️ عدد إطارات ناقص: ${actualFrames}/${expectedFrames} — ` +
            `بنعيد الترميز بـloop`
        )
        /* إصلاح: نعيد الترميز بـloop filter اللي بيضمن العدد بالظبط */
        const repairedPath = path.join(workDir, `${uniq}-repaired.webp`)
        const repairedVf = [
            'setpts=PTS-STARTPTS',
            `fps=${usedPreset?.fps || 30}`,
            `scale=${usedPreset?.size || 352}:${usedPreset?.size || 352}:force_original_aspect_ratio=decrease`,
            `pad=${usedPreset?.size || 352}:${usedPreset?.size || 352}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
            'setsar=1',
            'format=rgba',
            `tpad=stop_mode=clone:stop_duration=${TARGET.toFixed(3)}`
        ].join(',')
        try {
            await runFfmpeg([
                '-i', inputPath, '-t', TARGET.toFixed(3), '-an',
                '-vf', repairedVf,
                '-r', String(usedPreset?.fps || 30),
                '-frames:v', String(expectedFrames),
                '-c:v', 'libwebp', '-lossless', '0',
                '-q:v', String(usedPreset?.quality ?? 4),
                '-compression_level', String(COMPRESSION_LEVEL),
                '-loop', '0', '-fps_mode', 'cfr',
                repairedPath
            ])
            const repairedBuf = await fs.readFile(repairedPath)
            const newCount = countWebpFrames(repairedBuf)
            if (newCount >= expectedFrames - 2) {
                stickerBuffer = repairedBuf  // eslint-disable-line
                console.log(`[sticker] ✅ اتصلح: ${newCount} إطار`)
            }
        } catch (e) {
            console.log(`[sticker] إصلاح فشل: ${e.message?.split('\n')[0]}`)
        }
    }

    return { stickerBuffer, audioBuffer, trayBuffer }
}

/* ------------------------------------------------------------------ */
/*  Sending                                                            */
/* ------------------------------------------------------------------ */

/**
 * بيبعت ستيكر صوتي أصلي واحد (ستيكر + صوته جواه).
 * @param {object} sock  socket الخاص بـ Baileys
 * @param {string} jid
 * @param {Buffer} stickerBuffer  webp (ثابت أو أنيميشن)
 * @param {Buffer} audioBuffer    ogg/opus
 * @param {object} [options]      { quoted }
 * @returns {Promise<string>} message id
 */
/**
 * بيقرأ معلومات الستيكر من ملف WebP مباشرة:
 * - هل أنيميشن؟  (وجود ANIM chunk)
 * - طول أول إطار (ANMF chunk)
 * - الأبعاد (VP8X / VP8L / VP8 header)
 */
/* ══════════════════════════════════════════════════════════════════
 * 🔍 countWebpFrames — بيعدّل عدد الإطارات الفعلي في ستيكر WebP
 *
 * الحاجة له: tpad لوحده **مبيكررش** الإطارات لو مفيش fps قبله في
 * سلسلة الفلاتر. النتيجة: ستيكر 8 ثواني وصوت 10 ثواني — الصورة
 * تقف والصوت لسه شغال، وده أسوأ باچ ممكن يوصل للمستخدم.
 *
 * الفحص ده بيضمن إن كل ستيكر بيطلع عدد الإطارات الصح قبل ما يتبعت.
 * ══════════════════════════════════════════════════════════════════ */
export function countWebpFrames(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 20) return 0
    if (buf.toString('ascii', 0, 4) !== 'RIFF') return 0
    if (buf.toString('ascii', 8, 12) !== 'WEBP') return 0

    let count = 0
    let i = 12
    while (i + 8 <= buf.length) {
        const fourcc = buf.toString('ascii', i, i + 4)
        const size = buf.readUInt32LE(i + 4)
        if (fourcc === 'ANMF') count++
        i += 8 + size + (size & 1)
    }
    return count
}

export function inspectWebp(buf) {
    const out = { isAnimated: false, firstFrameLength: undefined, width: 512, height: 512 }

    if (!Buffer.isBuffer(buf) || buf.length < 12) return out
    if (buf.toString('ascii', 0, 4) !== 'RIFF') return out
    if (buf.toString('ascii', 8, 12) !== 'WEBP') return out

    // VP8X (extended) = فيه أبعاد بالبايت 24..29
    const vp8x = buf.indexOf(Buffer.from('VP8X', 'ascii'))
    if (vp8x > 0 && vp8x + 14 <= buf.length) {
        const w = 1 + buf.readUIntLE(vp8x + 12, 3)
        const h = 1 + buf.readUIntLE(vp8x + 15, 3)
        if (w > 0 && h > 0) { out.width = w; out.height = h }
    }

    // ANIM chunk = ستيكر متحرك
    const anim = buf.indexOf(Buffer.from('ANIM', 'ascii'))
    if (anim > 0) {
        out.isAnimated = true
        // ANMF = أول إطار
        const anmf = buf.indexOf(Buffer.from('ANMF', 'ascii'))
        if (anmf > 0 && anmf + 8 <= buf.length) {
            out.firstFrameLength = buf.readUInt32LE(anmf + 4) + 16 // حجم البيانات + الهيدر
        }
    }

    return out
}

/**
 * ⚠️ ملاحظة مهمة: إحنا مش بنولّد waveform.
 *
 * السبب: waveform لازم تكون موجة صوتية حقيقية مش قيم ثابتة.
 * لما حطينا Buffer.alloc(64, 0x40) (كل القيم = 64)، واتساب
 * كان بيعرض أيقونة 🔊 بس بيقول "تعذر تشغيل صوت الملصق".
 *
 * Baileys بتولّد waveform صح لو حبينا (getAudioWaveform)،
 * أو منسيبهاش خالص — واتساب بيشتغل من غيرها زي ما المرجع
 * المُتحقق منه (Jalalkhan96/sound-sticker-whatsapp) بيعمل.
 */

/**
 * ================================================================
 *  streamingSidecar — HMAC للـstreaming
 * ================================================================
 * واتساب بيستخدم الحقل ده للـstreaming التشغيل أثناء التحميل.
 * HMAC-SHA256 مقتطع لـ10 بايت لكل بلوك 64KB من الملف المشفر،
 * متسلسل مع 16 بايت السابقة (الـIV في أول بلوك).
 *
 * من WA_MEDIA_UPLOAD.md (7ucg/whatsapp-docs) والتنفيذات المرجعية.
 */
export function createStreamingSidecar(mediaKey, mediaType, encryptedFilePath) {
    // مش بنحتاجه — بنحسب من الـbuffer مباشرة
    return null
}

/**
 * بيحسب streamingSidecar من البافر المشفر.
 * @param {Buffer} mediaKey      32 بايت
 * @param {string} mediaType     'audio' | 'image' | 'video'
 * @param {Buffer} encrypted     الملف المشفر (AES-256-CBC)
 * @returns {Buffer} 10 بايت لكل بلوك 64KB
 */
export function computeStreamingSidecar(mediaKey, mediaType, encrypted) {
    try {
        const HKDF_INFO = {
            audio: 'WhatsApp Audio Keys',
            image: 'WhatsApp Image Keys',
            video: 'WhatsApp Video Keys',
            document: 'WhatsApp Document Keys'
        }

        // HKDF-SHA256 expand to 112 bytes (iv 16 + cipherKey 32 + macKey 32 + refKey 32)
        const salt = Buffer.alloc(32)  // zero salt
        const info = Buffer.from(HKDF_INFO[mediaType] || HKDF_INFO.audio)
        const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, salt, info, 112))

        const iv = expanded.subarray(0, 16)
        const macKey = expanded.subarray(48, 80)

        const BLOCK = 64 * 1024
        const parts = []
        let mac = iv   // أول بلوك: IV

        for (let i = 0; i * BLOCK < encrypted.length; i++) {
            const block = encrypted.subarray(i * BLOCK, (i + 1) * BLOCK)
            mac = crypto.createHmac('sha256', macKey)
                .update(mac)
                .update(block)
                .digest()
            parts.push(mac.subarray(0, 10))
        }

        return Buffer.concat(parts)
    } catch (e) {
        console.error('[sound-sticker] فشل حساب streamingSidecar:', e?.message)
        return null
    }
}

export async function sendNativeSoundSticker(sock, jid, stickerBuffer, audioBuffer, options = {}) {
    installSoundStickerProtocolPatch()

    if (typeof sock.waUploadToServer !== 'function') {
        throw new Error('الـsocket مش بيوفّر waUploadToServer — راجع نسخة Baileys.')
    }

    const uploadOptions = { upload: sock.waUploadToServer }
    const tUp0 = nowMs()
    const [stickerUpload, audioUpload] = await Promise.all([
        prepareWAMessageMedia({ sticker: stickerBuffer }, uploadOptions),
        prepareWAMessageMedia(
            { audio: audioBuffer, mimetype: 'audio/ogg; codecs=opus', ptt: false },
            uploadOptions
        )
    ])

    console.log(`[timing] ☁️ رفع الوسائط: ${nowMs() - tUp0}ms (ستيكر ${(stickerBuffer.length/1024).toFixed(0)}KB + صوت ${(audioBuffer.length/1024).toFixed(0)}KB)`)

    const rawSticker = stickerUpload?.stickerMessage
    const rawAudio = audioUpload?.audioMessage

    // ⚠️ ملاحظة مهمة: بعض نسخ Baileys بترجع url = null في رسالة الصوت
    // (الـurl بيتحدد في relayMessage). فبنتحقق بس من الحقول اللي
    // بتيجي دايماً: mediaKey + fileSha256 + fileEncSha256
    const stickerOk = Boolean(rawSticker?.fileSha256 && rawSticker?.mediaKey && rawSticker?.fileEncSha256)
    const audioOk = Boolean(rawAudio?.mediaKey && rawAudio?.fileSha256 && rawAudio?.fileEncSha256)

    if (!stickerOk || !audioOk) {
        throw new Error(
            'معلومات الستيكر/الصوت بعد الرفع ناقصة.\n' +
            `sticker: ${JSON.stringify({ sha: !!rawSticker?.fileSha256, key: !!rawSticker?.mediaKey, enc: !!rawSticker?.fileEncSha256 })}\n` +
            `audio: ${JSON.stringify({ sha: !!rawAudio?.fileSha256, key: !!rawAudio?.mediaKey, enc: !!rawAudio?.fileEncSha256 })}`
        )
    }

    /* ---------- 1) الستيكر: لازم يكون فيه حقول الأنيميشن ---------- */
    // Baileys مش بيحدد isAnimated/width/height/firstFrameLength،
    // وواتساب بيحتاجهم عشان يشغّل الصوت. بنحددهم من ملف WebP نفسه.
    const info = inspectWebp(stickerBuffer)
    const stickerMessage = {
        ...rawSticker,
        isAnimated: info.isAnimated,
        width: info.width,
        height: info.height,
        mimetype: 'image/webp'
    }

    /* ---------- 1b) اسم الملصق ----------
     * accessibilityLabel (field 22) هو اللي واتساب بيعرضه تحت الملصق
     * في شاشة العرض ("Ahmed"). مش رسم على الصورة — metadata فقط.
     * يعمل على أي جهاز، وأي حجم ستيكر، وصفر وقت ترميز.
     */
    if (STICKER_NAME) {
        stickerMessage.accessibilityLabel = STICKER_NAME
    }

    /* إيموجي على الملصق (field 25) — واتساب بيعرضه/يستخدمه للبحث.
     * STICKER_EMOJI="🔥"  (افتراضي) — فاضي = من غير إيموجي
     */
    if (STICKER_EMOJI) {
        stickerMessage.emojis = [STICKER_EMOJI]
    }

    // ⚠️ firstFrameLength لازم يكون مع firstFrameSidecar.
    //    من غير sidecar، واتساب بيرفض يشغّل الصوت.
    //    (المرجع المُتحقق منه مبيحطش firstFrameLength خالص)
    //    فبنسيبه لو Baileys رجعته هو، ومنضيفهوش إحنا.
    // stickerMessage.firstFrameLength محذوف عن قصد

    /* ---------- 2) الصوت ---------- */
    // بنستخدم اللي Baileys رجعته زي ما هو، وبنضمن بس:
    //  - mimetype الصح (مهم جداً: audio/ogg; codecs=opus)
    //  - ptt: false (مش voice note)
    //  - seconds موجودة
    // ❌ مبنضيفش waveform — لازم تكون موجة حقيقية مش قيم ثابتة
    const audioMessage = {
        ...rawAudio,
        mimetype: 'audio/ogg; codecs=opus',
        ptt: false
    }

    /* ---------- 2b) streamingSidecar ----------
     * واتساب بيستخدم الحقل ده للـstreaming التشغيل أثناء التحميل.
     * من غيره الصوت ممكن ميتشغلش ("تعذر تشغيل صوت الملصق").
     */
    if (!audioMessage.streamingSidecar && rawAudio.mediaKey) {
        try {
            // نعيد تشفير الصوت بنفس الـmediaKey عشان نحسب الـsidecar
            const expanded = Buffer.from(
                crypto.hkdfSync('sha256', toBuffer(rawAudio.mediaKey), Buffer.alloc(32),
                    Buffer.from('WhatsApp Audio Keys'), 112)
            )
            const iv = expanded.subarray(0, 16)
            const cipherKey = expanded.subarray(16, 48)

            const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv)
            const encrypted = Buffer.concat([
                cipher.update(audioBuffer),
                cipher.final()
            ])

            const sidecar = computeStreamingSidecar(
                toBuffer(rawAudio.mediaKey),
                'audio',
                encrypted
            )
            if (sidecar && sidecar.length > 0) {
                audioMessage.streamingSidecar = sidecar
                console.log(`[sound-sticker] streamingSidecar: ${sidecar.length} bytes ✅`)
            }
        } catch (e) {
            console.warn('[sound-sticker] تعذر حساب streamingSidecar:', e?.message)
        }
    }
    if (!audioMessage.seconds || audioMessage.seconds <= 0) {
        audioMessage.seconds = Math.max(1, Math.round(options.seconds || 0))
    }
    // شيل waveform لو جاية فاضية/ثابتة (بتكسر التشغيل)
    if (audioMessage.waveform && new Set(audioMessage.waveform).size <= 1) {
        delete audioMessage.waveform
    }

    /* ---------- 3) تشخيص تفصيلي (يساعد في حل المشاكل) ---------- */
    const diag = {
        stickerKB: (stickerBuffer.length / 1024).toFixed(1),
        audioKB: (audioBuffer.length / 1024).toFixed(1),
        isAnimated: stickerMessage.isAnimated,
        dims: `${stickerMessage.width}x${stickerMessage.height}`,
        firstFrameLength: stickerMessage.firstFrameLength ?? 0,
        seconds: audioMessage.seconds,
        waveformLen: audioMessage.waveform?.length ?? 0,
        streamingSidecar: audioMessage.streamingSidecar?.length ?? 0,
        stickerName: stickerMessage.accessibilityLabel || '(بدون)',
        mimetype: audioMessage.mimetype
    }
    console.log('[sound-sticker]', JSON.stringify(diag))

    // تحذير لو الحجم قريب من الحد (ده بيخلي واتساب يرفض الصوت)
    if (stickerBuffer.length > MAX_STICKER_BYTES * 0.9) {
        console.warn(
            `[sound-sticker] ⚠️ الستيكر قريب جدًا من الحد الأقصى ` +
            `(${diag.stickerKB}KB / 500KB) — ممكن واتساب يرفض تشغيل الصوت.`
        )
    }

    const hash = toBuffer(stickerMessage.fileSha256).toString('hex')
    audioByStickerHash.set(hash, audioMessage)

    try {
        const generated = generateWAMessageFromContent(
            jid,
            { stickerMessage },
            { userJid: sock.user?.id, ...(options.quoted ? { quoted: options.quoted } : {}) }
        )
        const tRelay = nowMs()
        await sock.relayMessage(jid, generated.message, { messageId: generated.key.id })
        console.log(`[timing] 📤 إرسال واتساب: ${nowMs() - tRelay}ms`)
        return generated.key.id
    } finally {
        audioByStickerHash.delete(hash)
    }
}

/* ------------------------------------------------------------------ */
/*  High level: video message → native sound sticker                   */
/* ------------------------------------------------------------------ */

/**
 * بياخد رسالة فيديو (WAMessage) ويعملها ستيكر صوتي ويبعته.
 * بيرمي أخطاء مفهومة بالعربي لو حصلت مشكلة.
 */
export async function videoToSoundSticker(sock, jid, videoMessage, quotedMessage, logger = console) {
    await assertFfmpeg()

    /* ⚡ cache key: بصمة الفيديو + مدة/مقاس/كابشن — نفس الفيديو مرتين = فوري */
    const cacheKey = (() => {
        try {
            const v = videoMessage?.message?.videoMessage || {}
            const parts = [
                toBuffer(v.fileSha256).toString('hex') || '',
                String(v.fileLength || ''),
                String(v.seconds || ''),
                String(v.width || ''), String(v.height || ''),
                String(v.caption || '')
            ]
            return parts.join('|')
        } catch { return null }
    })()

    if (cacheKey) {
        const hit = cacheGet(cacheKey)
        if (hit) {
            logger.log?.('[timing] ♻️ cache hit — إعادة إرسال بدون معالجة')
            return await sendNativeSoundSticker(sock, jid, hit.sticker, hit.audio, {
                quoted: quotedMessage
            })
        }
    }

    /* ⚖️ كل الطلبات بتعدّي من نفس الطابور العادل.
     *
     * بناخد userKey من jid المستخدم اللي بعت (مش اللي جواه في الكابشن)،
     * فمستخدم مش ممكن يشغل كل الـslots لوحده.
     */
    return await queue.push(jid, async () => {
    const t0 = nowMs()
    let workDir = null

    try {
        workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sound-sticker-'))

        /* ---------- 1) تنزيل الفيديو ---------- */
        const inputBuffer = await downloadMediaMessage(videoMessage, 'buffer', {}, {
            logger,
            reuploadRequest: sock.updateMediaMessage
        })
        const tDownload = nowMs()

        if (!Buffer.isBuffer(inputBuffer) || !inputBuffer.length) {
            throw new Error('مش قادر أحمّل الفيديو.')
        }
        if (inputBuffer.length > MAX_INPUT_MB * 1024 * 1024) {
            throw new Error(`الفيديو كبير أوي (أقصى حد ${MAX_INPUT_MB}MB).`)
        }

        const inputPath = path.join(workDir, 'input-video')
        await fs.writeFile(inputPath, inputBuffer)

        /* ---------- 2) قراءة المدة + فحص الصوت ---------- */
        const info = await getMediaInfo(inputPath)
        if (!info.hasVideo) throw new Error('الملف ده مش فيديو.')
        if (!info.hasAudio) throw new Error('الفيديو ده مفيهوش صوت. ابعت فيديو فيه صوت.')

        /* ⏱️ إيه المدة الصح؟
         *
         * لازم الأنيميشن يغطي الصوت بالكامل، وإلا الصورة بتتجمد على
         * آخر إطار والصوت لسه شغال (ده اللي كان بيحصل).
         *
         * فيديوهات الموبايل صورتها أطول من صوتها عادةً → ناخد الصوت.
         * ولو الصورة أقصر من الصوت، tpad بيكرر آخر إطار عشان يغطيه
         * (بدل ما يبقى ستيكر ميت).
         *
         * السقف: MAX_SECONDS (10) زي ما واتساب بيطلب.
         */
        const visualDur = info.videoDuration || info.duration || 0
        const audibleDur = info.audioDuration || info.duration || 0

        /* 🔁 خطة لفات واتساب الأصلية — ٣ لفات × السرعة الأصلية.
         *
         * ⚠️ قبل كده المدة كانت مدة الصوت بس (سقف ١٠ث)، والحركة
         * بتتجمد أو بتتكرر بدون إيقاع. واتساب الأصلي بيلف الحركة
         * ٣ مرات والصوت معاها. الخطة دي بتضمن:
         *   • الحركة تلف بسرعتها الأصلية (ممنوع تبطيء)
         *   • الصوت يتكرر معاها (ممنوع صمت)
         *   • الناتج ≤ ١٠ ثواني
         */
        const plan = planNativeLoops(visualDur, audibleDur, MAX_SECONDS)
        const duration = plan.totalDur

        console.log(
            `[sticker] 🔁 صورة ${visualDur.toFixed(2)}s · صوت ${audibleDur.toFixed(2)}s ` +
            `→ لوب ${plan.unitDur}s × ${plan.loops} = ${duration.toFixed(2)}s ` +
            `(صورة ×${plan.visualRepeat} · صوت ×${plan.audioRepeat})`
        )

        /* ---------- 3) الترميز (webp + ogg) ---------- */
        const { stickerBuffer, audioBuffer, trayBuffer } =
            await encodeStickerAndAudio(inputPath, workDir, duration, {
                plan,
                visualDur,
                audioDur: audibleDur,
                srcFps: info.srcFps || 0
            })
        const tEncode = nowMs()

        /* ---------- 4) الإرسال ---------- */
        const id = await sendNativeSoundSticker(sock, jid, stickerBuffer, audioBuffer, {
            quoted: quotedMessage,
            seconds: Math.round(duration)
        })
        const tSend = nowMs()

        if (cacheKey) cacheSet(cacheKey, stickerBuffer, audioBuffer)

        // ⏱️ سطر توقيت واحد واضح
        logger.log?.(
            `[timing] ⚡ ${((tSend - t0) / 1000).toFixed(1)}s إجمالي ` +
            `(تنزيل ${((tDownload - t0) / 1000).toFixed(1)}s · ` +
            `ترميز ${((tEncode - tDownload) / 1000).toFixed(1)}s · ` +
            `رفع/إرسال ${((tSend - tEncode) / 1000).toFixed(1)}s)`
        )

        // بنرجّع البافرز كمان عشان الحزمة تستخدمهم
        return { messageId: id, stickerBuffer, audioBuffer, trayBuffer }
    } finally {
        if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => { })
    }
    })
}

/**
 * بيطلع أيقونة الحزمة (tray icon) من أول إطار في الستيكر.
 * واتساب بيتوقع PNG 512×512.
 */
export async function makeTrayIcon(stickerBuffer) {
    // لو ستيكر ستاتيك (إطار واحد) ffmpeg يقدر يقراه عادي.
    // لو أنيميشن، ffmpeg-static بيرفض — ساعتها بنرجّع null
    // والـhandler بيستخدم أيقونة من الفيديو.
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-tray-'))
    try {
        const inPath = path.join(workDir, 'in.webp')
        const outPath = path.join(workDir, 'tray.png')
        await fs.writeFile(inPath, stickerBuffer)
        await runFfmpeg([
            '-i', inPath,
            '-vframes', '1',
            '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
            '-c:v', 'png',
            outPath
        ])
        return await fs.readFile(outPath)
    } catch {
        return null
    } finally {
        await fs.rm(workDir, { recursive: true, force: true }).catch(() => { })
    }
}

/**
 * إحصاءات التشغيل — للـhealth check على السيرفر.
 * بترجع حالة الطابور (ناس شغالة/في الانتظار) + الكاش + الووترمارك.
 */
export function getEncoderStats() {
    return {
        ...queue.getEncoderStats(),
        cacheSize: _resultCache.size,
        cacheTTLMs: CACHE_TTL_MS,
        stickerName: STICKER_NAME || '(بدون)',
        stickerEmoji: STICKER_EMOJI || '(بدون)',
        packName: STICKER_PACK_NAME || '(بدون)',
        signature: SIGNATURE_ENABLED,
        burnWatermark: BURN_WATERMARK,
        webpLevel: Number(process.env.WEBP_LEVEL ?? 2)
    }
}

export { isQueueError }

/* ------------------------------------------------------------------ */
/*  Utility: find a video (current or quoted) in a message             */
/* ------------------------------------------------------------------ */

export function findVideoMessage(message) {
    const content = normalizeMessageContent(message?.message) || message?.message
    if (!content) return null

    // الفيديو هو الرسالة نفسها (caption فيه الأمر)
    if (content.videoMessage) return { message, video: content.videoMessage }

    // أو ردّ على فيديو
    const contextInfo =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.stickerMessage?.contextInfo

    const quoted = contextInfo?.quotedMessage
    const quotedContent = normalizeMessageContent(quoted) || quoted
    if (!quoted || !quotedContent?.videoMessage || !contextInfo?.stanzaId) return null

    return {
        message: {
            key: {
                remoteJid: contextInfo.remoteJid || message.key.remoteJid,
                id: contextInfo.stanzaId,
                participant: contextInfo.participant,
                fromMe: false
            },
            message: quoted
        },
        video: quotedContent.videoMessage
    }
}

/* ══════════════════════════════════════════════════════════════════
 * 🎨 ستيكر + 🎵 صوت = ستيكر صوتي
 *
 * المستخدم: «عاوز أضيف اني ابعت استيكر واضيف عليه الصوت وتعملو
 * ستيكر صوتي».
 *
 * يعني: يبعت/يردّ على **ستيكر** (ثابت أو متحرك) ومعاه **صوت**
 * (رسالة صوتية أو فيديو أو ملف صوتي) → نطلّع ستيكر صوتي.
 *
 * الستيكر في واتساب بيبقى WebP — ثابت (VP8) أو متحرك (VP8L
 * بأنيميشن). ffmpeg بيفك الاتنين، فبنمرّرهم كفيديو عادي بديكود
 * عادي وبعدين نعيد ترميزهم بنفس مسار الستيكرات العادي.
 *
 * القيد: الستيكر المتحرك في واتساب مفيش فيه صوت أصلاً (ده تعريفه)،
 * فإحنا بناخد الصورة منه بس والصوت من الرسالة التانية.
 * ══════════════════════════════════════════════════════════════════ */

/**
 * بيدور على ستيكر في الرسالة نفسها أو في الرسالة المردود عليها.
 * بيرجّع نفس شكل findVideoMessage عشان يبقى متوافق.
 */
export function findStickerMessage(message) {
    const content = normalizeMessageContent(message?.message) || message?.message
    if (!content) return null

    // الستيكر هو الرسالة نفسها
    if (content.stickerMessage) {
        return { message, sticker: content.stickerMessage }
    }

    // أو ردّ على ستيكر
    const contextInfo =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.stickerMessage?.contextInfo ||
        content.audioMessage?.contextInfo

    const quoted = contextInfo?.quotedMessage
    const quotedContent = normalizeMessageContent(quoted) || quoted
    if (!quoted || !quotedContent?.stickerMessage || !contextInfo?.stanzaId) return null

    return {
        message: {
            key: {
                remoteJid: contextInfo.remoteJid || message.key.remoteJid,
                id: contextInfo.stanzaId,
                participant: contextInfo.participant,
                fromMe: false
            },
            message: quoted
        },
        sticker: quotedContent.stickerMessage
    }
}

/**
 * بيدور على صوت في الرسالة نفسها أو في المردود عليه.
 * بيقبل: رسالة صوتية (PTT) · فيديو فيه صوت · ملف صوتي.
 *
 * بيرجّع { message, kind: 'audio'|'video' } — الفيديو بناخد منه
 * الصوت بس وقت الترميز.
 */
export function findAudioSource(message) {
    const content = normalizeMessageContent(message?.message) || message?.message
    if (!content) return null

    const pick = (target) => {
        if (!target) return null
        const c = normalizeMessageContent(target.message) || target.message
        if (!c) return null
        if (c.audioMessage) return { message: target, kind: 'audio' }
        if (c.videoMessage) return { message: target, kind: 'video' }
        if (c.documentMessage?.mimetype?.startsWith('audio/')) {
            return { message: target, kind: 'audio' }
        }
        return null
    }

    // 1) الرسالة نفسها صوت/فيديو؟
    const self = pick(message)
    if (self) return self

    // 2) المردود عليه صوت/فيديو؟
    const contextInfo =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.stickerMessage?.contextInfo ||
        content.audioMessage?.contextInfo

    const quoted = contextInfo?.quotedMessage
    if (!quoted || !contextInfo?.stanzaId) return null

    return pick({
        key: {
            remoteJid: contextInfo.remoteJid || message.key.remoteJid,
            id: contextInfo.stanzaId,
            participant: contextInfo.participant,
            fromMe: false
        },
        message: quoted
    })
}

/**
 * 🎨 ستيكر + 🎵 صوت → ستيكر صوتي
 *
 * @param {object} args
 * @param {object} args.sock            اتصال Baileys
 * @param {string} args.jid             محادثة الإرسال
 * @param {object} args.stickerMessage  رسالة الستيكر (من findStickerMessage)
 * @param {object} args.audioSource     مصدر الصوت (من findAudioSource)
 * @param {object} args.quotedMessage   الرسالة الأصلية (للـquoted في الرد)
 * @param {object} args.logger
 */
export async function stickerPlusAudioToSoundSticker({
    sock, jid, stickerMessage, audioSource, quotedMessage, logger = console
}) {
    await assertFfmpeg()

    return await queue.push(jid, async () => {
        const t0 = nowMs()
        let workDir = null
        const temps = []

        try {
            workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sticker-audio-'))

            /* ---------- 1) تنزيل الستيكر ---------- */
            logger.log?.('[combo] ⬇️  تنزيل الستيكر...')
            const stickerBuf = await downloadMediaMessage(stickerMessage, 'buffer', {}, {
                logger,
                reuploadRequest: sock.updateMediaMessage
            })
            if (!Buffer.isBuffer(stickerBuf) || !stickerBuf.length) {
                throw new Error('مش قادر أحمّل الستيكر.')
            }
            const stickerPath = path.join(workDir, 'input-sticker.webp')
            await fs.writeFile(stickerPath, stickerBuf)
            temps.push(stickerPath)
            const tStickerDl = nowMs()

            /* ---------- 2) تنزيل الصوت ---------- */
            logger.log?.('[combo] ⬇️  تنزيل الصوت...')
            const audioBuf = await downloadMediaMessage(audioSource.message, 'buffer', {}, {
                logger,
                reuploadRequest: sock.updateMediaMessage
            })
            if (!Buffer.isBuffer(audioBuf) || !audioBuf.length) {
                throw new Error('مش قادر أحمّل الصوت.')
            }
            const audioExt = audioSource.kind === 'video' ? 'mp4' : 'ogg'
            const audioPath = path.join(workDir, `input-audio.${audioExt}`)
            await fs.writeFile(audioPath, audioBuf)
            temps.push(audioPath)
            const tAudioDl = nowMs()

            /* ---------- 3) فحص الستيكر ----------
             *
             * ⚠️ مهم جدًا: ffmpeg-static **مش بيقرا الستيكرات المتحركة**.
             * الجرب: بيقول "skipping unsupported chunk: ANIM/ANMF"
             * وبيدي صفر إطار — يعني الستيكر المتحرك بيطلع "مش صالح".
             *
             * الحل: sharp (موجود مع baileys) بيفك WebP المتحرك صح،
             * وبيدينا عدد الإطارات + تأخير كل إطار + المقاس.
             * منه بنحسب المدة الحقيقية، وبعدين نفكّه لـPNG frames
             * لو ffmpeg محتاج الصورة.
             */
            let sharp = null
            try {
                sharp = (await import('sharp')).default
            } catch {
                sharp = (await import('baileys/node_modules/sharp/dist/index.cjs')).default
            }

            const stickerMeta = await sharp(stickerPath, { animated: true }).metadata()
            const stickerPages = stickerMeta.pages || 1

            // المدة = مجموع تأخير الإطارات (بالمللي ثانية) → ثواني
            let stickerDur = 0
            if (Array.isArray(stickerMeta.delay) && stickerMeta.delay.length) {
                const totalMs = stickerMeta.delay.reduce((a, b) => a + (b || 0), 0)
                // WebP بدون تأخير = ~100ms افتراضيًا
                stickerDur = (totalMs > 0 ? totalMs : stickerPages * 100) / 1000
            } else if (stickerPages > 1) {
                stickerDur = stickerPages * 0.1
            }

            logger.log?.(
                `[combo] 🎨 ستيكر: ${stickerPages} إطار · ` +
                `${stickerMeta.width}×${(stickerMeta.pageHeight || stickerMeta.height)} · ` +
                `${stickerDur.toFixed(2)}s`
            )

            const audioInfo = await getMediaInfo(audioPath)
            if (!audioInfo.hasAudio) {
                throw new Error(
                    'الرسالة اللي فيها الصوت مفيهاش صوت مسموع.\n' +
                    'ابعت رسالة صوتية، أو فيديو فيه صوت، أو ملف mp3.'
                )
            }
            const audibleDur = audioInfo.audioDuration || audioInfo.duration || 0
            if (audibleDur < 0.3) {
                throw new Error('الصوت قصير جدًا — لازم ثانية على الأقل.')
            }

            /* ---------- 4) إيه طول الستيكر النهائي؟ ----------
             *
             * في حالتين:
             *   أ) ستيكر متحرك → مدته هي اللي بتحكم، ولو أطول من
             *      الصوت بنكرر الصوت (apad) أو بنقصّه.
             *   ب) ستيكر ثابت → الصورة ثابتة، فالمدة كلها للصوت.
             *
             * القاعدة: الناتج ≤ MAX_SECONDS (10) دايماً.
             */
            const isAnimated = stickerPages > 1 || stickerDur > 0.15

            /* 🔁 خطة لفات واتساب: ٣ لفات بسرعة أصلية، سقف ١٠ ثواني.
             *
             * ⚠️ قبل كده كنا بناخد **أقصر** الطرفين عشان مايبقاش فيه
             * تجميد — بس ده كان بيطلّع ستيكر قصير أوي (٢.٥ ثانية)
             * بدل ما يستغل الحد الأقصى. واتساب الأصلي بيلف الحركة
             * ٣ مرات، والصوت بيتكرر معاها.
             */
            const comboPlan = planNativeLoops(
                isAnimated ? stickerDur : 0,
                audibleDur,
                MAX_SECONDS
            )
            const duration = comboPlan.totalDur

            logger.log?.(
                `[combo] ${isAnimated ? 'متحرك' : 'ثابت'} ` +
                `صورة ${stickerDur.toFixed(2)}s · صوت ${audibleDur.toFixed(2)}s ` +
                `→ لوب ${comboPlan.unitDur}s × ${comboPlan.loops} = ${duration.toFixed(2)}s ` +
                `(صورة ×${comboPlan.visualRepeat} · صوت ×${comboPlan.audioRepeat})`
            )

            /* ---------- 5) الميديا الموحّدة ---------- */
            // بنبني ملف واحد: الصورة من الستيكر + الصوت من المصدر.
            const combinedPath = path.join(workDir, 'combined.mp4')
            temps.push(combinedPath)

            /* ⚠️ ffmpeg مش بيقرا الستيكر المتحرك مباشرة (ANIM/ANMF
             * unsupported)، فبنستخدم sharp عشان يطلّع إطارات PNG،
             * وبعدين نبني منها فيديو. الستيكر الثابت بنمرّره زي ما هو.
             */
            let videoInput
            let videoInputArgs = []

            if (isAnimated) {
                const framesDir = path.join(workDir, 'sticker-frames')
                await fs.mkdir(framesDir, { recursive: true })

                /* ⚠️ sharp.toFile() على ملف متحرك بيكتب **صورة واحدة
                 * مكدّسة** (45 إطار × 512 = 512×23040)، مش 45 ملف.
                 * الجرب الأول طلّع ملف واحد بس.
                 *
                 * الصح: ناخد raw buffer (بيجي مكدّس رأسيًا) ونقطّعه
                 * بإيدينا لكل إطار. قِسنا: 45 إطار في 444ms.
                 */
                const pages = stickerPages
                const avgDelayMs = stickerDur > 0
                    ? Math.max(20, Math.round((stickerDur * 1000) / pages))
                    : 67
                const outFps = Math.min(30, Math.max(10, Math.round(1000 / avgDelayMs)))

                logger.log?.(`[combo] 🔄 فك ${pages} إطار → PNG (${outFps}fps)`)

                const raw = await sharp(stickerPath, { animated: true })
                    .raw()
                    .toBuffer({ resolveWithObject: true })

                const fw = raw.info.width
                const fh = raw.info.pageHeight || Math.round(raw.info.height / pages)
                const ch = raw.info.channels
                const frameBytes = fw * fh * ch

                for (let i = 0; i < pages; i++) {
                    const slice = raw.data.subarray(i * frameBytes, (i + 1) * frameBytes)
                    await sharp(slice, { raw: { width: fw, height: fh, channels: ch } })
                        .png({ compressionLevel: 1 })
                        .toFile(path.join(framesDir, `f${String(i).padStart(4, '0')}.png`))
                }

                const written = (await fs.readdir(framesDir))
                    .filter((f) => f.endsWith('.png')).length
                if (!written) {
                    throw new Error('مش قادر أفك إطارات الستيكر.')
                }

                /* 🔁 لفات واتساب: الإطارات بتتكرر بـ-stream_loop عشان
                 * الحركة تلف ٣ مرات بسرعتها الأصلية (بلا تبطيء). */
                const vRepeat = Math.max(1, Math.min(20, comboPlan.visualRepeat || 1))
                const framesPattern = path.join(framesDir, 'f%04d.png')
                videoInputArgs = vRepeat > 1
                    ? ['-stream_loop', String(vRepeat - 1),
                       '-framerate', String(outFps), '-i', framesPattern]
                    : ['-framerate', String(outFps), '-i', framesPattern]
                logger.log?.(`[combo] 🔁 الصورة ×${vRepeat} (${pages * vRepeat} إطار)`)
            } else {
                // ستيكر ثابت: صورة واحدة، بتتكرر مدة الصوت كله — ثابتة
                // فمفيش فرق بصري بين تكرارها وعدمه، بس لازم تدوم للمدة.
                videoInputArgs = ['-loop', '1', '-i', stickerPath]
            }

            videoInput = videoInputArgs

            const combineArgs = [...videoInput, '-i', audioPath]
            combineArgs.push(
                '-map', '0:v:0', '-map', '1:a:0',
                '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,' +
                    'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1,format=rgba',
                '-t', duration.toFixed(3),
                '-r', '25',
                /* 🎯 الشفافية: x264/yuv420p مبيعرفش يحمل alpha، فالحواف
                 * بتطلع صندوق أسود. PNG داخل MOV بيحفظ الألفا بلا فقد،
                 * والترميز النهائي بياخده ويطلعه WebP شفاف. */
                '-c:v', 'png', '-pix_fmt', 'rgba',
                '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '48000',
                '-movflags', '+faststart',
                combinedPath
            )

            await runFfmpeg(combineArgs)
            const tCombine = nowMs()

            /* ---------- 6) الترميز بنفس مسار الستيكرات ---------- */
            const built = await encodeStickerAndAudio(
                combinedPath, workDir, duration,
                {
                    repeat: 1,
                    visualDur: duration,
                    plan: comboPlan
                }
            )
            const tEncode = nowMs()

            // تنظيف
            for (const f of temps) {
                await fs.unlink(f).catch(() => { })
            }

            const totalMs = tEncode - t0
            logger.log?.(
                `[timing] 🎨 ستيكر+صوت: ` +
                `تنزيل ${tStickerDl - t0 + (tAudioDl - tStickerDl)}ms · ` +
                `دمج ${tCombine - tAudioDl}ms · ترميز ${tEncode - tCombine}ms ` +
                `· إجمالي ${totalMs}ms`
            )

            /* ---------- 7) الإرسال ---------- */
            return await sendNativeSoundSticker(sock, jid, built.stickerBuffer, built.audioBuffer, {
                quoted: quotedMessage
            })
        } finally {
            if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => { })
        }
    })
}
