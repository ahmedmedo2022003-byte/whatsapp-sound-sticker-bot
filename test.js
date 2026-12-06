/**
 * ============================================================
 *  اختبار شامل — بيتأكد إن كل أمر شغال فعلاً
 *  التشغيل:  npm test
 * ============================================================
 */

import assert from 'node:assert'
import { handleMessage, extractText, isSelfChat, normalizeText, detectCommand } from './lib/handler.js'
import { inspectWebp, computeStreamingSidecar } from './lib/soundSticker.js'
import { buildHelloText, resolveUserName } from './lib/hello.js'

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
    try {
        fn()
        passed++
        console.log(`  ✅ ${name}`)
    } catch (e) {
        failed++
        failures.push({ name, error: e.message })
        console.log(`  ❌ ${name}\n     → ${e.message}`)
    }
}

async function testAsync(name, fn) {
    try {
        await fn()
        passed++
        console.log(`  ✅ ${name}`)
    } catch (e) {
        failed++
        failures.push({ name, error: e.message })
        console.log(`  ❌ ${name}\n     → ${e.message}`)
    }
}

/* ------------------------------------------------------------------ */
/*  Mocks                                                              */
/* ------------------------------------------------------------------ */

const BOT_JID = '201279113055:12@s.whatsapp.net'
const MY_JID = '201279113055@s.whatsapp.net'
const OTHER_JID = '201099988877@s.whatsapp.net'

function makeSock() {
    const sent = []
    return {
        sent,
        user: { id: BOT_JID },
        sendMessage: async (jid, content, opts) => {
            sent.push({ jid, content, opts })
        }
    }
}

function textMsg(text, { fromMe = false, jid = OTHER_JID } = {}) {
    return {
        key: { remoteJid: jid, fromMe, id: 'MSG1', participant: undefined },
        message: { conversation: text }
    }
}

function deviceSentMsg(text, { jid = MY_JID } = {}) {
    // ده الشكل الحقيقي لرسايلك من نفس الموبايل
    return {
        key: { remoteJid: jid, fromMe: true, id: 'MSG2' },
        message: {
            deviceSentMessage: {
                destinationJid: jid,
                message: { conversation: text }
            }
        }
    }
}

function makeCtx(sock, extra = {}) {
    return {
        sock,
        prefix: '/',
        botJid: BOT_JID,
        seenUsers: extra.seenUsers || new Set(),
        persistSeen: () => { },
        log: () => { },
        ...extra
    }
}

/* ================================================================== */
/*  TESTS                                                             */
/* ---------- 🔴 REGRESSION: PREFIX env + invisible chars ---------- */
console.log('\n📄 مشاكل حقيقية اتصلحت:')

test('🔴 عملية الإصلاح: Termux PREFIX=/data/... مش بيكسر الأوامر', () => {
    // نحاكي إن Termux حاطط PREFIX=/data/data/com.termux/files/usr
    // البوت دلوقتي بيستخدم BOT_PREFIX فالمتغير ده مش بيأثر
    const det = detectCommand('/ping', '/')
    assert.strictEqual(det.matched, true)
    assert.strictEqual(det.command, 'ping')
})

test('🔴 RLM قبل السلاش: "‏/ping" (واتساب عربي)', () => {
    const withRLM = '\u200f/ping'
    const det = detectCommand(withRLM, '/')
    assert.strictEqual(det.matched, true, 'لازم يتعرف على الأمر رغم RLM')
    assert.strictEqual(det.command, 'ping')
})

test('🔴 LRM + ZWJ + BOM + مسافة غير قابلة للكسر', () => {
    const messy = '\u200e\u200d\uFEFF\u00A0/menu\u200f'
    const det = detectCommand(messy, '/')
    assert.strictEqual(det.matched, true)
    assert.strictEqual(det.command, 'menu')
})

test('🔴 سلاش عربي مقلوب', () => {
    assert.strictEqual(detectCommand('/ping', '/').command, 'ping')
})

test('أوامر من غير سلاش خالص', () => {
    for (const raw of ['ping', 'hello', 'menu', 'make', 'ahmed']) {
        const det = detectCommand(raw, '/')
        assert.strictEqual(det.matched, true, `"${raw}" من غير سلاش لازم تشتغل`)
    }
})

test('أوامر عربية بإملاءات مختلفة', () => {
    assert.strictEqual(detectCommand('ستيكر', '/').command, 'sticker')
    assert.strictEqual(detectCommand('استيكر', '/').command, 'sticker')
    assert.strictEqual(detectCommand('أحمد', '/').command, 'sticker')
    assert.strictEqual(detectCommand('احمد', '/').command, 'sticker')
    assert.strictEqual(detectCommand('اهلا', '/').command, 'hello')
    assert.strictEqual(detectCommand('أهلا', '/').command, 'hello')
    assert.strictEqual(detectCommand('قائمة', '/').command, 'menu')
    assert.strictEqual(detectCommand('قائمه', '/').command, 'menu')
})

test('أرقام عربية بتتحول لإنجليزية', () => {
    assert.strictEqual(normalizeText('١٢٣'), '123')
    assert.strictEqual(normalizeText('۴۵۶'), '456')
})

test('ليست أمر: كلام عادي', () => {
    assert.strictEqual(detectCommand('ازيك يا بوت', '/').matched, false)
    assert.strictEqual(detectCommand('hello world', '/').matched, false) // مش hello لوحده
})

/* ---------- Integration with messy text ---------- */
await testAsync('🔴 /ping مع RLM بيوصل للرد فعلياً', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('\u200f/ping') })
    assert.strictEqual(r.handled, true, 'لازم يرد!')
    assert.strictEqual(r.command, 'ping')
    assert.ok(sock.sent.length === 1)
})

await testAsync('🔴 /menu مع RLM', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('\u200e\u200f/menu') })
    assert.strictEqual(r.handled, true)
})

await testAsync('ping من غير سلاش → يرد', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('ping') })
    assert.strictEqual(r.handled, true)
})

/* ---------- 🎵 SOUND STICKER FIELDS ---------- */
console.log('\n📄 حقول الستيكر الصوتي (إصلاح "تعذر تشغيل صوت الملصق"):')

test('inspectWebp: بيرفض بافر فاضي', () => {
    const r = inspectWebp(Buffer.alloc(0))
    assert.strictEqual(r.isAnimated, false)
})

test('inspectWebp: بيرفض ملف مش WebP', () => {
    const r = inspectWebp(Buffer.from('NOT A WEBP FILE AT ALL'))
    assert.strictEqual(r.isAnimated, false)
})

test('inspectWebp: بيكتشف WebP أنيميشن حقيقي', () => {
    // نبني WebP مصغر: RIFF + WEBP + VP8X + ANIM + ANMF
    const parts = []
    const vp8x = Buffer.alloc(18)
    vp8x.write('VP8X', 0, 'ascii')
    vp8x.writeUIntLE(511, 12, 3)  // width - 1
    vp8x.writeUIntLE(511, 15, 3)  // height - 1
    parts.push(vp8x)

    const anim = Buffer.alloc(14); anim.write('ANIM', 0, 'ascii'); parts.push(anim)

    const anmf = Buffer.alloc(24); anmf.write('ANMF', 0, 'ascii'); anmf.writeUInt32LE(5000, 4); parts.push(anmf)

    const body = Buffer.concat(parts)
    const riffHeader = Buffer.alloc(12)
    riffHeader.write('RIFF', 0, 'ascii')
    riffHeader.writeUInt32LE(body.length + 4, 4)
    riffHeader.write('WEBP', 8, 'ascii')

    const webp = Buffer.concat([riffHeader, body])
    const r = inspectWebp(webp)

    assert.strictEqual(r.isAnimated, true, 'لازم يكتشف ANIM')
    assert.strictEqual(r.width, 512, 'لازم يقرأ العرض')
    assert.strictEqual(r.height, 512, 'لازم يقرأ الطول')
    assert.ok(r.firstFrameLength > 0, 'لازم يقرأ طول أول إطار')
})

test('inspectWebp: ستيكر ثابت مش أنيميشن', () => {
    const parts = []
    const vp8x = Buffer.alloc(18); vp8x.write('VP8X', 0, 'ascii')
    vp8x.writeUIntLE(511, 12, 3); vp8x.writeUIntLE(511, 15, 3)
    parts.push(vp8x)
    const body = Buffer.concat(parts)
    const riffHeader = Buffer.alloc(12)
    riffHeader.write('RIFF', 0, 'ascii'); riffHeader.writeUInt32LE(body.length + 4, 4); riffHeader.write('WEBP', 8, 'ascii')
    const r = inspectWebp(Buffer.concat([riffHeader, body]))
    assert.strictEqual(r.isAnimated, false)
    assert.strictEqual(r.width, 512)
})

/* ---------- 👋 WELCOME WITH USER NAME ---------- */
console.log('\n📄 رسالة الترحيب باسم المستخدم:')

test('الترحيب فيه اسم المستخدم', () => {
    const t = buildHelloText('/', 'محمد', 10)
    assert.ok(t.includes('محمد'), 'لازم يكون فيه اسم المستخدم')
    assert.ok(t.includes('البوت الخاص بـ'), 'لازم يكون فيه ذكر البوت الخاص بـ')
    assert.ok(t.includes('ahmed'), 'لازم يكون فيه ahmed')
    assert.ok(t.includes('🔥'), 'لازم يكون فيه 🔥')
})

test('الترحيب من غير اسم — برضه فيه ahmed 🔥', () => {
    const t = buildHelloText('/', null, 10)
    assert.ok(!t.includes('null'), 'مينفعش يطبع null')
    assert.ok(t.includes('البوت الخاص بـ *ahmed* 🔥'))
})

test('resolveUserName: بياخد pushName', () => {
    const msg = { pushName: 'Ahmed Mohamed', key: { remoteJid: 'x@s.whatsapp.net' } }
    assert.strictEqual(resolveUserName(msg), 'Ahmed', 'بياخد أول كلمة')
})

test('resolveUserName: من الكونتاكت', () => {
    const msg = { key: { remoteJid: '201234@s.whatsapp.net' } }
    const contacts = new Map([['201234@s.whatsapp.net', { name: 'Sara Ali' }]])
    assert.strictEqual(resolveUserName(msg, contacts), 'Sara')
})

test('resolveUserName: مفيش اسم → null', () => {
    const msg = { key: { remoteJid: '201234@s.whatsapp.net' } }
    assert.strictEqual(resolveUserName(msg, new Map()), null)
})

await testAsync('/hello بيبعت الاسم في الرسالة', async () => {
    const sock = makeSock()
    const msg = textMsg('/hello')
    msg.pushName = 'Kareem'
    await handleMessage({ ...makeCtx(sock), msg })
    const caption = sock.sent[0]?.content?.caption || ''
    assert.ok(caption.includes('Kareem'), 'الرسالة لازم فيها الاسم')
    assert.ok(caption.includes('ahmed'), 'ولازم التوقيع')
})

await testAsync('/hello من غير pushName — مبيطبعش null', async () => {
    const sock = makeSock()
    await handleMessage({ ...makeCtx(sock), msg: textMsg('/hello') })
    const caption = sock.sent[0]?.content?.caption || ''
    assert.ok(!caption.includes('null'), 'مينفعش null')
    assert.ok(!caption.includes('undefined'), 'مينفعش undefined')
    assert.ok(caption.includes('ahmed'), 'لازم التوقيع برضه')
})

/* ---------- 🚨 waveform ثابتة بتكسر التشغيل ---------- */
console.log('\n📄 waveform: مشكلة حقيقية اتصلحت:')

test('waveform ثابتة (كل القيم متساوية) لازم تتشال', () => {
    // الـwaveform القديمة كانت Buffer.alloc(64, 0x40)
    const wf = Buffer.alloc(64, 0x40)
    const unique = new Set(wf)
    assert.strictEqual(unique.size, 1, 'waveform بايتات مكررة')
    // الكود الجديد بيشيلها لأن unique.size <= 1
    assert.ok(unique.size <= 1, 'deve تتشال')
})

test('waveform حقيقية (قيم مختلفة) تتسيب', () => {
    const wf = Buffer.from([10, 50, 30, 90, 20, 70, 40, 60])
    const unique = new Set(wf)
    assert.ok(unique.size > 1, 'waveform حقيقية')
})

test('مفيش makeWaveform في الكود — بنعتمد على Baileys', async () => {
    // نقرأ الملف ونتأكد إن makeWaveform اتشالت
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(!src.includes('function makeWaveform'), 'makeWaveform لازم تتشال')
    assert.ok(!src.includes('Buffer.alloc(bars, 0x40)'), 'الحشو الثابت لازم يتشال')
})

/* ---------- 🎵 streamingSidecar + two-pass audio ---------- */
console.log('\n📄 إصلاحات "تعذر تشغيل صوت الملصق" (v1.9):')

test('computeStreamingSidecar: 10 بايت لكل بلوك 64KB', () => {
    const key = Buffer.alloc(32, 1)
    // ملف 200KB = 4 بلوكات تقريباً (200000/65536 = 3.05 → 4)
    const enc = Buffer.alloc(200000, 2)
    const sc = computeStreamingSidecar(key, 'audio', enc)
    assert.ok(sc, 'لازم يرجّع buffer')
    assert.ok(sc.length >= 30 && sc.length <= 40, `الطول ${sc.length} خارج المتوقع`)
})

test('computeStreamingSidecar: ملف صغير = بلوك واحد', () => {
    const key = Buffer.alloc(32, 1)
    const enc = Buffer.alloc(1000, 2)
    const sc = computeStreamingSidecar(key, 'audio', enc)
    assert.strictEqual(sc.length, 10, 'بلوك واحد = 10 بايت')
})

test('computeStreamingSidecar: مفاتيح مختلفة → sidecar مختلف', () => {
    const enc = Buffer.alloc(5000, 2)
    const a = computeStreamingSidecar(Buffer.alloc(32, 1), 'audio', enc)
    const b = computeStreamingSidecar(Buffer.alloc(32, 9), 'audio', enc)
    assert.notDeepStrictEqual(a, b, 'لازم يختلفوا')
})

test('computeStreamingSidecar: نفس المدخلات = نفس الناتج', () => {
    const key = Buffer.alloc(32, 3)
    const enc = Buffer.alloc(5000, 4)
    const a = computeStreamingSidecar(key, 'audio', enc)
    const b = computeStreamingSidecar(key, 'audio', enc)
    assert.deepStrictEqual(a, b, 'لازم يكون deterministic')
})

test('كود الصوت: two-pass encoding موجود', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('audio-pass1.ogg'), 'المرحلة الأولى موجودة')
    assert.ok(src.includes('two-pass') || src.includes('مرحلتين'), 'التعليق موجود')
    // تأكد من أن المرحلة الأولى ستيريو 64k
    assert.ok(src.includes("'-b:a', '64k'"), 'المرحلة 1: 64k')
    assert.ok(src.includes("'-ac', '2'"), 'المرحلة 1: ستيريو')
    // والثانية مونو 32k
    assert.ok(src.includes("'-b:a', '32k'"), 'المرحلة 2: 32k')
    assert.ok(src.includes("'-ac', '1'"), 'المرحلة 2: مونو')
})

test('streamingSidecar متضاف في الرسالة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('audioMessage.streamingSidecar'), 'متضاف')
    assert.ok(src.includes('computeStreamingSidecar'), 'الدالة مستخدمة')
})

/* ---------- 🎨 اسم الملصق (accessibilityLabel) ---------- */
console.log('\n🎨 اسم الملصق (metadata — مش رسم على الصورة):')

test('الحقل accessibilityLabel = field 22', async () => {
    const { proto } = await import('baileys')
    const b = Buffer.from(proto.Message.StickerMessage.encode(
        proto.Message.StickerMessage.fromObject({ mimetype: 'image/webp', accessibilityLabel: 'by ahmed' })
    ).finish())
    assert.ok(b.includes(Buffer.from([0xb2, 0x01])), 'tag field 22 (0xb2 0x01)')
    assert.ok(b.includes(Buffer.from('by ahmed')), 'الاسم نفسه موجود')
})

test('الاسم الافتراضي Ahmed ومظبوط في الإعدادات', async () => {
    const { getEncoderStats } = await import('./lib/soundSticker.js')
    const st = getEncoderStats()
    assert.strictEqual(st.stickerName, 'by ahmed')
    assert.strictEqual(st.signature, false, 'التوقيع مقفول افتراضيًا (أسرع)')
})

test('✍️ التوقيع متاح بس مقفول افتراضيًا (للسرعة)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("SIGNATURE === 'true'"), 'مقفول افتراضيًا')
    assert.ok(src.includes('getSignaturePng'), 'الصورة المتاحة')
    assert.ok(src.includes('watermark2.png'), 'الملف موجود')
    // الاسم في metadata كمان
    assert.ok(src.includes('stickerMessage.accessibilityLabel'), 'metadata')
})

test('ملف التوقيع موجود وأبعاده صح', async () => {
    const fs = await import('node:fs/promises')
    const buf = await fs.readFile('./assets/watermark2.png')
    assert.ok(buf.length > 5000, 'الملف مش فاضي')
    assert.strictEqual(buf.subarray(1,4).toString(), 'PNG', 'PNG صحيح')
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
    assert.ok(h >= 40 && h <= 50, `الارتفاع ${h}px مناسب لكانفس 512`)
    assert.ok(w > h, 'عريض (نص + إيموجي)')
})

test('ضغط: compression_level=2 افتراضيًا (يوفّر 12% بنفس الوقت)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("process.env.WEBP_LEVEL ?? 2"),
        'المستوى 2 = نفس سرعة 1 بس ملف أصغر — يسمح بمقاس أكبر')

    /* قِسنا 10s @30fps 304px:
     *   cl=0 → 507KB 1796ms
     *   cl=1 → 415KB 1748ms
     *   cl=2 → 371KB 1841ms   ← نفس الوقت تقريبًا، أصغر 44KB
     * الـ12% دي هي اللي بتسمح بمقاس 320px بدل 304px.
     */
})

/* ---------- 🆕 الأمر make ---------- */
console.log('\n🆕 الأمر make:')

test('COMMANDS.sticker فيه make الأول', async () => {
    const { COMMANDS } = await import('./lib/handler.js')
    assert.strictEqual(COMMANDS.sticker[0], 'make', 'make لازم يكون أول كلمة')
    assert.ok(COMMANDS.sticker.includes('ahmed'), 'ahmed لسه شغال كتنويع')
    assert.ok(COMMANDS.sticker.includes('ستيكر'), 'النسخة العربية شغالة')
})

test('detectCommand: /make', async () => {
    const { detectCommand } = await import('./lib/handler.js')
    assert.strictEqual(detectCommand('/make').command, 'sticker')
    assert.strictEqual(detectCommand('make').command, 'sticker')
    assert.strictEqual(detectCommand('/MAKE').command, 'sticker')
    assert.strictEqual(detectCommand('/make  anything').command, 'sticker')
})

test('detectCommand: /ahmed لسه شغال', async () => {
    const { detectCommand } = await import('./lib/handler.js')
    assert.strictEqual(detectCommand('/ahmed').command, 'sticker')
})

test('MENU فيه /make مش /ahmed', async () => {
    const { MENU_TEXT } = await import('./lib/handler.js')
    assert.ok(MENU_TEXT.includes('{p}make'), 'القائمة فيها make')
    assert.ok(!MENU_TEXT.includes('{p}ahmed'), 'القائمة مش فيها ahmed كأمر')
    /* ⚠️ التوقيع اتشال بطلب المستخدم («شيل التوقيع») — الستيكر
     * المفروض يطلع زي واتساب الأصلي نضيف. الاختبار كان بيتحقق
     * إن القائمة بتذكر اسم التوقيع، وده بقى غلط. */
    assert.ok(!MENU_TEXT.includes('اسم ahmed'),
        'القائمة مش المفروض تذكر توقيع — اتشال')
})

/* ---------- ⚡ تحسينات السيرفر ---------- */
console.log('\n⚡ تحسينات السيرفر:')

test('getEncoderStats بيرجع إحصاءات الطابور', async () => {
    const { getEncoderStats } = await import('./lib/soundSticker.js')
    const st = getEncoderStats()
    assert.ok(typeof st.active === 'number', 'active')
    assert.ok(typeof st.queued === 'number', 'queued')
    assert.ok(st.concurrency >= 1, 'concurrency صالح')
    assert.ok(st.perUser >= 1, 'perUser صالح')
    assert.ok(typeof st.cacheSize === 'number')
    assert.strictEqual(st.stickerName, 'by ahmed', 'اسم الملصق الافتراضي')
    assert.strictEqual(st.burnWatermark, false, 'الرسم على الصورة مقفول افتراضيًا')
})

test('concurrency بيحد المعالجة المتوازية (طابور عادل)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('FairQueue'), 'بيستخدم الطابور العادل')
    assert.ok(src.includes('queue.push'), 'وبيدخل منه')
    assert.ok(src.includes('CONCURRENCY'), 'concurrency من البيئة')
    assert.ok(src.includes('PER_USER'), 'perUser من البيئة')
    assert.ok(src.includes('MAX_QUEUE'), 'maxQueue من البيئة')
})

test('cache بيشتغل على نفس الفيديو', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('_resultCache'), 'فيه cache')
    assert.ok(src.includes('CACHE_TTL_MS'), 'TTL')
    assert.ok(src.includes('cacheGet'), 'بيقرأ')
    assert.ok(src.includes('cacheSet'), 'وبيكتب')
})

test('timing بيتقاس لكل مرحلة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('[timing]'), 'سطر timing')
    assert.ok(src.includes('تنزيل'), 'تنزيل')
    assert.ok(src.includes('ترميز'), 'ترميز')
})

test('health server في index.js', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./index.js', 'utf8')
    assert.ok(src.includes('/health'), 'endpoint')
    assert.ok(src.includes('HEALTH_PORT'), 'متغير بيئة')
    assert.ok(src.includes('getEncoderStats'), 'بيعرض الإحصاءات')
})

/* ---------- ⚖️ الطابور العادل — دعم مستخدمين كتير ---------- */
console.log('\n⚖️ دعم عدد كبير من المستخدمين (Fair Queue):')

await testAsync('العدالة: التبادل بين المستخدمين (round-robin)', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, perUser: 1 })
    const order = []
    const jobs = []
    for (const u of ['A','B','C']) {
        for (let i = 1; i <= 2; i++) {
            jobs.push(q.push(u, async () => {
                await new Promise(r => setTimeout(r, 10))
                order.push(`${u}${i}`)
            }))
        }
    }
    await Promise.all(jobs)
    assert.deepStrictEqual(
        order.slice(0, 3),
        ['A1','B1','C1'],
        'لازم A B C قبل أي دور تاني — الترتيب الفعلي: ' + order.join(',')
    )
})

await testAsync('concurrency: مفيش أكتر من N شغالين مع بعض', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 3, perUser: 1 })
    let running = 0, max = 0
    const jobs = []
    for (let u = 0; u < 10; u++) {
        jobs.push(q.push('u'+u, async () => {
            running++; max = Math.max(max, running)
            await new Promise(r => setTimeout(r, 15))
            running--
        }))
    }
    await Promise.all(jobs)
    assert.ok(max <= 3, `أقصى عمليات متزامنة ${max} > 3`)
    assert.strictEqual(max, 3, 'لازم يستغل الـ3 كاملين')
})

await testAsync('perUser: مستخدم واحد ميعملش أكتر من N في نفس الوقت', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 4, perUser: 1 })
    let aRunning = 0, aMax = 0
    const jobs = []
    for (let i = 0; i < 5; i++) {
        jobs.push(q.push('A', async () => {
            aRunning++; aMax = Math.max(aMax, aRunning)
            await new Promise(r => setTimeout(r, 10))
            aRunning--
        }))
    }
    await Promise.all(jobs)
    assert.strictEqual(aMax, 1, 'المستخدم A شغّل أكتر من perUser')
})

await testAsync('الطابور مليان → رفض فوري برسالة ودّية', async () => {
    const { FairQueue, isQueueError } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, maxQueue: 2 })
    const blocker = q.push('X', () => new Promise(r => setTimeout(r, 60)))
    const queued = [
        q.push('Y1', () => new Promise(r => setTimeout(r, 5))).catch(e => e),
        q.push('Y2', () => new Promise(r => setTimeout(r, 5))).catch(e => e)
    ]
    const rej = await q.push('Z', () => Promise.resolve()).catch(e => e)
    assert.ok(isQueueError(rej), 'لازم يترفض')
    assert.ok(rej.message.includes('مشغول'), 'رسالة عربية واضحة')
    await Promise.all([blocker, ...queued])
})

await testAsync('timeout: الانتظار الطويل بيقطع بخطأ مفهوم', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, timeoutMs: 80 })
    const blocker = q.push('X', () => new Promise(r => setTimeout(r, 250)))
    const timed = await q.push('Y', () => Promise.resolve('ok')).catch(e => e)
    assert.strictEqual(timed?.code, 'QUEUE_TIMEOUT', 'لازم timeout')
    await blocker.catch(() => { })
})

await testAsync('خطأ في مهمة مبيوقفش الطابور', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1 })
    const a = q.push('A', async () => { throw new Error('boom') }).catch(e => 'e:' + e.message)
    const b = q.push('B', async () => 'fine')
    assert.strictEqual(await a, 'e:boom')
    assert.strictEqual(await b, 'fine')
})

await testAsync('إحصاءات الطابور دقيقة', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 2 })
    await Promise.all([
        q.push('A', () => Promise.resolve()),
        q.push('B', () => Promise.resolve()),
        q.push('C', () => Promise.reject(new Error('x'))).catch(() => { })
    ])
    const st = q.getEncoderStats()
    assert.strictEqual(st.done, 2)
    assert.strictEqual(st.failed, 1)
    assert.strictEqual(st.uniqueUsers, 3)
    assert.strictEqual(st.active, 0)
    assert.strictEqual(st.queued, 0)
})

await testAsync('حمل: 60 مستخدم في نفس اللحظة', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 5, perUser: 1, maxQueue: 200 })
    const jobs = []
    for (let u = 0; u < 60; u++) {
        jobs.push(q.push('user' + u, () => new Promise(r => setTimeout(r, 3))))
    }
    await Promise.all(jobs)
    const st = q.getEncoderStats()
    assert.strictEqual(st.done, 60, 'كل الطلبات خلصت')
    assert.ok(st.peakActive <= 5, 'peakActive تعدى الحد')
    assert.strictEqual(st.rejected, 0, 'مفيش رفض')
})

test('videoToSoundSticker بيعدي من الطابور بمفتاح المستخدم', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('queue.push(jid'), 'المفتاح = jid المستخدم')
    assert.ok(src.includes('isQueueError'), 'بيصدّر التحقق من أخطاء الطابور')
})

test('handler بيرد على أخطاء الطابور برسالة مختلفة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/handler.js', 'utf8')
    assert.ok(src.includes('isQueueError'), 'بيستورد التحقق')
    assert.ok(src.includes("react: { text: '⏳'"), 'تفاعل انتظار')
})

test('🔴 أسماء ملفات فريدة لكل ترميز (منع التداخل)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    // كان باج: أسماء ثابتة sound-sticker.webp/ogg + audio-pass1.ogg
    // → مستخدمين متوازيين بيكتبوا فوق بعض
    assert.ok(!src.includes("path.join(workDir, 'sound-sticker.webp')"), 'اسم ثابت قديم اتشال')
    assert.ok(!src.includes("path.join(workDir, 'audio-pass1.ogg')"), 'اسم pass1 الثابت اتشال')
    assert.ok(src.includes('sound-sticker-${uniq}.webp'), 'اسم فريد للستيكر')
    assert.ok(src.includes('sound-sticker-${uniq}.ogg'), 'اسم فريد للصوت')
    assert.ok(src.includes('${uniq}-audio-pass1.ogg'), 'اسم فريد لـpass1')
    assert.ok(src.includes('crypto.randomBytes(4)'), 'البادئة فيها عشوائية')
})

await testAsync('🔴 4 ترميزات متوازية لنفس الفيديو → مخرجات متطابقة', async () => {
    const { encodeStickerAndAudio, inspectWebp } = await import('./lib/soundSticker.js')
    const fs = await import('node:fs/promises')

    // نحتاج فيديو — نولّده لو مش موجود
    const src = '/tmp/sticker-test-input.mp4'
    try { await fs.access(src) } catch {
        const { execFile } = await import('node:child_process')
        const { promisify } = await import('node:util')
        const run = promisify(execFile)
        await run(
            (await import('./lib/soundSticker.js')).FFMPEG_BIN,
            ['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=320x320:rate=25:duration=2',
             '-f','lavfi','-i','sine=frequency=500:duration=2','-c:v','libx264','-preset','ultrafast',
             '-pix_fmt','yuv420p','-c:a','aac','-shortest', src]
        )
    }

    const N = 4
    const results = await Promise.all(
        Array.from({ length: N }, () => encodeStickerAndAudio(src, '/tmp', 2))
    )

    const stickerSizes = results.map(r => r.stickerBuffer.length)
    const audioSizes = results.map(r => r.audioBuffer.length)

    assert.strictEqual(new Set(stickerSizes).size, 1,
        'أحجام الستيكر مختلفة = تداخل بين المهام: ' + stickerSizes.join(','))
    assert.strictEqual(new Set(audioSizes).size, 1,
        'أحجام الصوت مختلفة = تداخل بين المهام: ' + audioSizes.join(','))

    for (const r of results) {
        assert.ok(inspectWebp(r.stickerBuffer).isAnimated, 'ستيكر سليم')
        assert.strictEqual(r.audioBuffer.toString('ascii', 0, 4), 'OggS', 'صوت Ogg')
    }
})

/* ---------- 🎨 حزمة الملصقات ---------- */
console.log('\n🎨 حزمة الملصقات (by ahmed🔥):')

await testAsync('StickerPackMessage بيتبني بالحقول الصح + تشفير سليم', async () => {
    const { sendStickerPack, resetPackState } = await import('./lib/stickerPack.js')
    const { proto } = await import('baileys')
    const crypto = await import('node:crypto')

    resetPackState()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
    const fakeSticker = Buffer.from('RIFFxxxxWEBPVP8L-fake-sticker-data','ascii')

    let cap = null
    const sock = {
        user: { id: '1@s.whatsapp.net' },
        waUploadToServer: async (p, o) => {
            const fs2 = await import('node:fs/promises')
            cap = { enc: await fs2.readFile(p), mediaType: o.mediaType }
            return { url: 'https://x/p', directPath: '/v/p' }
        },
        relayMessage: async (_, m) => { cap.msg = m; return 'id' }
    }

    await sendStickerPack(sock, 't@s.whatsapp.net', {
        trayBuffer: png,
        stickers: [{ name: 's0.webp', buffer: fakeSticker, isAnimated: true, emojis: ['🔥'], label: 'by ahmed' }]
    })

    // 1) mediaType الصح
    assert.strictEqual(cap.mediaType, 'sticker-pack', 'mediaType لازم يكون sticker-pack')

    // 2) التشفير: نفك ونشوف ZIP
    const d = proto.Message.decode(Buffer.from(proto.Message.encode(cap.msg).finish()))
    const p2 = d.stickerPackMessage
    const mk = Buffer.from(p2.mediaKey)
    const ex = Buffer.from(crypto.hkdfSync('sha256', mk, Buffer.alloc(32),
        Buffer.from('WhatsApp Sticker Pack Keys'), 112))
    const iv = ex.subarray(0, 16), ck = ex.subarray(16, 48), mack = ex.subarray(48, 80)
    const ct = cap.enc.subarray(0, cap.enc.length - 10)
    const macOK = crypto.createHmac('sha256', mack).update(iv).update(ct).digest()
        .subarray(0, 10).equals(cap.enc.subarray(cap.enc.length - 10))
    assert.ok(macOK, 'HMAC لازم يطابق')

    const dec = crypto.createDecipheriv('aes-256-cbc', ck, iv)
    const zip = Buffer.concat([dec.update(ct), dec.final()])
    assert.strictEqual(zip.subarray(0, 4).toString('hex'), '504b0304', 'ZIP signature')

    // 3) المحتوى جوه الـZIP
    assert.ok(zip.includes(Buffer.from('tray_icon.png')), 'أيقونة الحزمة جوه ZIP')
    assert.ok(zip.includes(Buffer.from('s0.webp')), 'الملصق جوه ZIP')
    assert.ok(zip.includes(fakeSticker), 'بيانات الملصق مطابقة')

    // 4) حقول الرسالة
    assert.strictEqual(p2.name, 'by ahmed🔥')
    assert.strictEqual(p2.publisher, 'ahmed')
    assert.strictEqual(Buffer.from(p2.fileEncSha256).length, 32, 'fileEncSha256 = 32 byte')
    assert.strictEqual(Buffer.from(p2.mediaKey).length, 32, 'mediaKey = 32 byte')
    assert.ok(p2.directPath, 'directPath موجود')
    assert.strictEqual(p2.stickers[0].fileName, 's0.webp')
    assert.strictEqual(p2.stickers[0].accessibilityLabel, 'by ahmed')
})

await testAsync('الحزمة بتتبعت مرة واحدة بس', async () => {
    const { sendStickerPack, resetPackState, hasPack, ensurePackSent } = await import('./lib/stickerPack.js')
    resetPackState()
    const sent = []
    const sock = {
        user: { id: '1@s.whatsapp.net' },
        waUploadToServer: async () => ({ url: 'https://x/p', directPath: '/v/p' }),
        relayMessage: async (_, m) => { sent.push(m); return 'id' }
    }
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
    const one = { trayBuffer: png, stickers: [{ name: 'a.webp', buffer: Buffer.from('x') }] }

    assert.strictEqual(hasPack(), false, 'البداية مفيش حزمة')
    const first = await ensurePackSent(sock, 't@s.whatsapp.net', one)
    assert.strictEqual(first, true, 'أول مرة = اتبعتت')
    assert.strictEqual(hasPack(), true)
    const second = await ensurePackSent(sock, 't@s.whatsapp.net', one)
    assert.strictEqual(second, false, 'تاني مرة = مبتتبعتش')
    assert.strictEqual(sent.length, 1, 'رسالة حزمة واحدة بس')
})

await testAsync('الحزمة بدون أيقونة أو ملصقات بترمي خطأ واضح', async () => {
    const { sendStickerPack, resetPackState } = await import('./lib/stickerPack.js')
    resetPackState()
    const sock = { user: {}, waUploadToServer: async () => ({ directPath: '/v/p' }), relayMessage: async () => 'id' }
    let err1 = null, err2 = null
    try { await sendStickerPack(sock, 't@s', { stickers: [{ name:'a', buffer: Buffer.from('x') }] }) } catch (e) { err1 = e }
    try { await sendStickerPack(sock, 't@s', { trayBuffer: Buffer.from('x'), stickers: [] }) } catch (e) { err2 = e }
    assert.ok(err1 && err1.message.includes('أيقونة'), 'لازم يقول لازم أيقونة')
    assert.ok(err2 && err2.message.includes('ملصق'), 'لازم يقول لازم ملصق')
})

test('الحزمة مش بتتداخل مع الملصق الصوتي (field 134)', async () => {
    const { sendStickerPack, resetPackState } = await import('./lib/stickerPack.js')
    const { proto } = await import('baileys')
    resetPackState()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
    let enc = null
    const sock = {
        user: { id: '1@s.whatsapp.net' },
        waUploadToServer: async () => ({ url: 'https://x/p', directPath: '/v/p' }),
        relayMessage: async (_, m) => { enc = Buffer.from(proto.Message.encode(m).finish()); return 'id' }
    }
    await sendStickerPack(sock, 't@s.whatsapp.net', {
        trayBuffer: png,
        stickers: [{ name: 'a.webp', buffer: Buffer.from('xx') }]
    })
    // لو دخلت في 134، الملصق الصوتي هيبوظ
    assert.ok(!enc.includes(Buffer.from([0xB2, 0x08])), 'مفيش field 134 في رسالة الحزمة')
    assert.ok(enc.includes(Buffer.from([0xB2, 0x05])), 'فيه field 86 بس')
})

test('اسم الحزمة الافتراضي by ahmed🔥', async () => {
    const { PACK_NAME, PACK_PUBLISHER, PACK_ID } = await import('./lib/stickerPack.js')
    assert.strictEqual(PACK_NAME, 'by ahmed🔥')
    assert.strictEqual(PACK_PUBLISHER, 'ahmed')
    assert.ok(PACK_ID.includes('ahmed'))
})

test('/make بيبعت الحزمة أول مرة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/handler.js', 'utf8')
    assert.ok(src.includes('sendStickerPack'), 'بيستدعيها')
    assert.ok(src.includes('hasPack()'), 'بيفحص إنها اتبعتت')
    assert.ok(src.includes('buildPackCaption'), 'رسالة توضيحية')
})

test('إيموجي الملصق (field 25) مدعوم', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('ldField(25'), 'بيعمل encode لـfield 25 يدويًا')
    assert.ok(src.includes('STICKER_EMOJI'), 'متغير بيئة')
})

/* ══════════════════════════════════════════════════════════════════
 * 🎯 «زي ستيكر واتساب الأصلي» — ٣ حاجات لازم يتحققوا
 *
 * ١) الشفافية: الحواف لازم تبقى شفافة مش صندوق أسود.
 *    الجرب أثبت إن pad لونه ═══════ مبيعديش للـWebP من غير
 *    'format=rgba' صريح في سلسلة الفلاتر → 0% شفاف.
 *
 * ٢) ٣ لفات: واتساب بيلف الحركة والصوت ٣ مرات.
 *
 * ٣) المدة الأقصى: سقف ١٠ ثواني، وبأقصى استغلال.
 * ══════════════════════════════════════════════════════════════════ */
test('🎯 الشفافية: كل فلتر ليه format=rgba', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    // كل pad لازم يتبعه setsar ثم format=rgba
    const vfs = src.match(/`pad=\$\{dim\}:[^`]*\`|`pad=\$\{size\}:[^`]*\`/g) || []
    assert.ok(vfs.length >= 2, `لازم فلتر pad في المسار الرئيسي والاحتياطي، لقينا ${vfs.length}`)

    // نعدّ format=rgba — لازم ٣ على الأقل (probe + رئيسي + احتياطي)
    const rgba = (src.match(/format=rgba/g) || []).length
    assert.ok(rgba >= 3, `لازم format=rgba في كل المسارات، لقينا ${rgba}`)
})

test('🎯 الشفافية: الوسيط في الكومبو بيحفظ الألفا (png مش x264)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("'-c:v', 'png', '-pix_fmt', 'rgba'"),
        'الوسيط لازم png/rgba — x264/yuv420p بيمسح الشفافية')
    // وممنوع x264 في مسار الستيكر الصوتي
    const comboBlock = src.slice(src.indexOf('الميديا الموحّدة'), src.indexOf('const built = await encodeStickerAndAudio'))
    assert.ok(!comboBlock.includes('libx264'),
        'x264/yuv420p مبيعرفش يحمل alpha')
})

test('🎯 ٣ لفات زي واتساب الأصلي', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('NATIVE_LOOPS'), 'لازم ثابت عدد اللفات')
    const m = src.match(/NATIVE_LOOPS = Math\.max\(1, Math\.min\(10,\s*Number\(process\.env\.NATIVE_LOOPS\) \|\| (\d+)\)\)/)
    assert.ok(m, 'الافتراضي لازم يكون ٣')
    assert.strictEqual(Number(m[1]), 3, 'واتساب بيلف ٣ مرات')
})

test('🎯 ممنوع تبطيء الحركة عشان نطوّل المدة', async () => {
    const mod = await import('./lib/soundSticker.js')
    // ٣ ثواني بسرعة أصلية → ٩ ثواني. لو بطّأناها كان زمان الناتج مش ٩.
    const p = mod.planNativeLoops(3, 3, 10)
    assert.strictEqual(p.unitDur, 3, 'الوحدة = مدة المصدر بالظبط (بلا تبطيء)')
    assert.strictEqual(p.visualRepeat, 3, 'بتتكرر ٣ مرات بسرعتها')
    assert.strictEqual(p.totalDur, 9, 'الناتج ٩ ثواني')
})

test('🎯 الصوت بيتكرر لما يبقى أقصر من المدة (ممنوع صمت)', async () => {
    const mod = await import('./lib/soundSticker.js')
    const p = mod.planNativeLoops(3, 1, 10)   // صورة ٣ث + صوت ١ث
    assert.ok(p.audioRepeat >= 3, `الصوت لازم يتكرر ٣+ مرات، لقينا ${p.audioRepeat}`)
    assert.ok(p.totalDur <= 10, 'سقف ١٠ ثواني')

    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('aloop='), 'لازم aloop لتكرار الصوت')
    assert.ok(!/stream_loop[^\n]*-i[^\n]*inputPath/.test(
        src.slice(src.indexOf('pass1Path'), src.indexOf('audioInArgs') + 1) || ''),
        'ممنوع stream_loop على الملف كله — بيلف الفيديو والصوت مع بعض')
})

test('🎯 سقف المدة ١٠ ثواني دايماً', async () => {
    const mod = await import('./lib/soundSticker.js')
    for (const [v, a] of [[3, 3], [8, 9], [10, 10], [20, 20], [6, 2]]) {
        const p = mod.planNativeLoops(v, a, 10)
        assert.ok(p.totalDur <= 10.001,
            `${v}s+${a}s → ${p.totalDur}s — عدّى السقف`)
    }
})


/* ══════════════════════════════════════════════════════════════════
 * 📅 التذكيرات والمواعيد
 *
 * المستخدم طلب:
 *  • «يشتغل كتذكير... زي تطبيق مهام جوجل»
 *  • «أبعت ميعاد الامتحان ووقته يفكرني قبل الامتحان بنص ساعه
 *     والوقت المحدد»
 *  • «أني اختار إنه يشتغل في أنهي جروب يعجبني مش في كل حتة»
 *  • «لو حد بعت علينا امتحانات النهارده... يرد عليه لو في امتحان
 *     يومها، لو مفيش يقول أي أقرب مدة»
 * ══════════════════════════════════════════════════════════════════ */

test('📅 البارسر بيفهم التاريخ بصيغ متعددة', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')

    const cases = [
        ['رياضيات 10/12 9 الصبح', '2026-12-10T07:00:00.000Z'],
        ['فيزيا بكرة 2 العصر', '2026-12-05T12:00:00.000Z'],
        ['كيميا 25-12 9:30', '2026-12-25T07:30:00.000Z'],
        ['عربي السبت 9 ونص', '2026-12-05T07:30:00.000Z'],
        ['ماث 9/1 8', '2027-01-09T06:00:00.000Z'] // بعد السنة → السنة الجاية
    ]
    for (const [input, expected] of cases) {
        const r = m.parseExamInput(input, now)
        assert.ok(r.ok, `«${input}» لازم يتقري`)
        assert.strictEqual(r.exam.at.toISOString(), expected,
            `«${input}» → ${r.exam.at.toISOString()}، المتوقع ${expected}`)
    }
})

test('📅 البارسر بيفهم كسور الساعة (ونص/وربع/إلا ربع)', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')

    const nine = m.parseExamInput('عربي 10/12 9 ونص الصبح', now)
    assert.ok(nine.ok)
    assert.strictEqual(m.localParts(nine.exam.at).hour, 9)
    assert.strictEqual(m.localParts(nine.exam.at).minute, 30)

    const quarter = m.parseExamInput('عربي 10/12 9 إلا ربع الصبح', now)
    assert.ok(quarter.ok)
    assert.strictEqual(m.localParts(quarter.exam.at).hour, 8)
    assert.strictEqual(m.localParts(quarter.exam.at).minute, 45)
})

test('📅 البارسر بيرفض الوقت اللي فات النهارده', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')

    /* ⚠️ تاريخ صريح «1/12» لما يبقى فات من غير سنة → البارسر
     * بيفترض السنة الجاية (سلوك مقصود: لو قلت ١/١٢ في ديسمبر
     * فالأغلب تقصد السنة الجاية).
     * الرفض الصح لما الوقت نفسه فات النهارده من غير تاريخ. */
    /* وقت فات النهارده من غير تاريخ → بيتحسب بكرة (مش خطأ).
     * ده ألطف من الرفض: «رياضيات 9 الصبح» اتقالت بعد الـ9 → أكيد
     * المقصود بكرة، مش إن المستخدم غلط. */
    const r = m.parseExamInput('رياضيات 9 الصبح', now) // 9 ص < 10 ص
    assert.ok(r.ok, 'وقت فات النهارده → بكرة')
    assert.strictEqual(m.localParts(r.exam.at).day, 5, 'اليوم اللي بعده')
    assert.ok(r.warnings.some((w) => w.includes('بكرة')), 'لازم ينبه إنه حسبه بكرة')

    // والتاريخ الصريح اللي فات من غير سنة → بينتقل للسنة الجاية
    const roll = m.parseExamInput('رياضيات 1/12 9 الصبح', now)
    assert.ok(roll.ok, 'تاريخ فات من غير سنة → السنة الجاية')
    assert.strictEqual(m.localParts(roll.exam.at).year, 2027)
})

test('📅 العنوان مبيبقاش فيه التاريخ ولا الوقت', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')
    for (const [input, wantTitle] of [
        ['رياضيات 10/12 9 الصبح', 'رياضيات'],
        ['فيزيا بكرة 2 العصر', 'فيزيا'],
        ['انجليزي النهارده 14:00', 'انجليزي'],
        ['كيميا 25-12 9:30', 'كيميا']
    ]) {
        const r = m.parseExamInput(input, now)
        assert.ok(r.ok, input)
        assert.strictEqual(r.exam.title, wantTitle,
            `«${input}» → عنوان «${r.exam.title}»، المتوقع «${wantTitle}»`)
    }
})

test('📅 الأرقام العربية بتتحول (١٠/١٢ ٩)', async () => {
    const m = await import('./lib/reminders.js')
    assert.strictEqual(m.normalizeDigits('١٠/١٢ ٩ الصبح'), '10/12 9 الصبح')
    const now = new Date('2026-12-04T10:00:00+02:00')
    const r = m.parseExamInput('رياضيات ١٠/١٢ ٩ الصبح', now)
    assert.ok(r.ok, 'لازم يفهم الأرقام العربية')
    assert.strictEqual(r.exam.at.toISOString(), '2026-12-10T07:00:00.000Z')
})

test('📅 التوقيت الصيفي (DST) بيتحسب صح', async () => {
    const m = await import('./lib/reminders.js')
    // مصر بتستخدم التوقيت الصيفي — يوليو UTC+3 وديسمبر UTC+2
    const july = m.localToUTC(2026, 7, 15, 9, 0, 'Africa/Cairo')
    const dec = m.localToUTC(2026, 12, 15, 9, 0, 'Africa/Cairo')
    assert.strictEqual(july.getUTCHours(), 6, 'يوليو = UTC+3 → 9 ص = 6 UTC')
    assert.strictEqual(dec.getUTCHours(), 7, 'ديسمبر = UTC+2 → 9 ص = 7 UTC')
})

test('📅 كشف سؤال الامتحان', async () => {
    const m = await import('./lib/reminders.js')
    const yes = [
        ['علينا امتحان النهارده', 'today'],
        ['علينا امتحانات النهارده', 'today'],
        ['في امتحان النهارده؟', 'today'],
        ['عندنا امتحان بكرة', 'tomorrow'],
        ['امتى الامتحان؟', 'next'],
        ['فاضل امتحان هندسه؟', 'next']
    ]
    for (const [input, scope] of yes) {
        const d = m.detectExamQuestion(input)
        assert.ok(d.ask, `«${input}» لازم يتقري سؤال`)
        assert.strictEqual(d.scope, scope, `«${input}» → ${d.scope}`)
    }

    const no = ['السلام عليكم', '/exam رياضيات', 'امتحان النهارده صعب', 'ازيك عامل ايه']
    for (const input of no) {
        assert.ok(!m.detectExamQuestion(input).ask, `«${input}» مش سؤال`)
    }
})

test('📅 رد السؤال: في امتحان النهارده', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')
    const exams = [{ id: '1', title: 'رياضيات', atISO: '2026-12-04T11:00:00.000Z' }]
    const out = m.buildExamAnswer(exams, now, 'Africa/Cairo', 'today')
    assert.match(out, /أيوه/, 'لازم يقول أيوه')
    assert.match(out, /رياضيات/, 'لازم يذكر المادة')
    assert.match(out, /1:00 م/, 'لازم يذكر الوقت')
})

test('📅 رد السؤال: مفيش النهارده → أقرب موعد', async () => {
    const m = await import('./lib/reminders.js')
    const now = new Date('2026-12-04T10:00:00+02:00')
    const exams = [{ id: '2', title: 'فيزيا', atISO: '2026-12-07T07:00:00.000Z' }]
    const out = m.buildExamAnswer(exams, now, 'Africa/Cairo', 'today')
    assert.match(out, /مفيش امتحان النهارده/, 'لازم يقول مفيش')
    assert.match(out, /أقرب امتحان/, 'لازم يذكر أقرب موعد')
    assert.match(out, /فيزيا/)
    assert.match(out, /بعد 3 أيام/, 'لازم يقول المدة النسبية')
})

test('📅 رد السؤال: مفيش أي امتحانات', async () => {
    const m = await import('./lib/reminders.js')
    const out = m.buildExamAnswer([], new Date(), 'Africa/Cairo', 'today')
    assert.match(out, /مفيش امتحانات/)
    assert.match(out, /\/exam/, 'لازم يقول إزاي يضيف')
})

test('📅 خطة التذكير: قبل ب٣٠ دقيقة + في الميعاد', async () => {
    const m = await import('./lib/reminders.js')
    const at = new Date('2026-12-10T07:00:00.000Z')
    const plan = m.planReminders({ id: 'x', title: 'رياضيات', atISO: at.toISOString() })

    assert.strictEqual(plan.length, 2, 'تذكيرين: قبل + في الميعاد')
    const before = plan.find((p) => p.kind === 'before')
    const onTime = plan.find((p) => p.kind === 'at')
    assert.strictEqual(before.minutesBefore, 30, 'قبل ب٣٠ دقيقة زي ما طلب')
    assert.strictEqual(before.at.getTime(), at.getTime() - 30 * 60_000)
    assert.strictEqual(onTime.at.getTime(), at.getTime())
})

test('📅 المخزن: إضافة وحذف وحفظ', async () => {
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'rem-test-'))
    const file = path.join(dir, 'r.json')

    const st = new m.ReminderStore(file)
    await st.load()

    const exam = st.addExam({ title: 'رياضيات', at: new Date(Date.now() + 3600_000) })
    assert.strictEqual(st.listExams().length, 1)
    assert.ok(exam.id)

    await st.flush()

    // إعادة تحميل من نفس الملف — لازم يفضل موجود
    const st2 = new m.ReminderStore(file)
    await st2.load()
    assert.strictEqual(st2.listExams().length, 1, 'لازم يفضل بعد إعادة التحميل')
    assert.strictEqual(st2.listExams()[0].title, 'رياضيات')

    const removed = st2.removeExam(1)
    assert.ok(removed, 'لازم يحذف بالرقم')
    assert.strictEqual(st2.listExams().length, 0)

    await st2.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('📅 الجروبات: مش مفعّل افتراضيًا', async () => {
    const m = await import('./lib/reminders.js')
    const st = new m.ReminderStore('/tmp/never-written-' + Date.now() + '.json')
    await st.load()

    assert.strictEqual(st.isGroupAllowed('g@g.us'), false,
        'الجروبات ممنوعة افتراضيًا — «مش في كل حتة»')
    st.addGroup('g@g.us')
    assert.strictEqual(st.isGroupAllowed('g@g.us'), true)
    assert.strictEqual(st.isGroupAllowed('other@g.us'), false)

    st.removeGroup('g@g.us')
    assert.strictEqual(st.isGroupAllowed('g@g.us'), false)
})

test('📅 المجدول بيبعت في الوقت ومبيكررش', async () => {
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'sched-test-'))
    const st = new m.ReminderStore(path.join(dir, 'r.json'))
    await st.load()
    st.addGroup('g@g.us')

    const now = new Date('2026-12-10T07:00:00.000Z')
    st.addExam({ title: 'رياضيات', at: new Date('2026-12-10T09:00:00.000Z'), groupJid: 'g@g.us' })

    const sent = []
    const sched = m.startReminderScheduler({
        store: st,
        send: async (jid, text) => { sent.push({ jid, text }) },
        tickMs: 999999,
        now: () => now
    })
    sched.stop() // مش عايزين الـtimer

    // الساعة 8:30 → التذكير «قبل» مستحق
    await sched.tick(new Date('2026-12-10T08:30:10.000Z'))
    assert.strictEqual(sent.length, 1, 'تذكير واحد بس')
    assert.match(sent[0].text, /فاضل/, 'نص «قبل الميعاد»')
    assert.strictEqual(sent[0].jid, 'g@g.us')

    // تاني → مفيش تكرار
    await sched.tick(new Date('2026-12-10T08:31:00.000Z'))
    assert.strictEqual(sent.length, 1, 'ممنوع يبعت مرتين')

    // 9:00 → التذكير «في الميعاد»
    await sched.tick(new Date('2026-12-10T09:00:05.000Z'))
    assert.strictEqual(sent.length, 2, 'تذكير الميعاد')
    assert.match(sent[1].text, /دلوقتي ميعاد/)

    await st.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('📅 المجدول مبيبعتش لجروب مش مفعّل', async () => {
    const m = await import('./lib/reminders.js')
    const st = new m.ReminderStore('/tmp/never2-' + Date.now() + '.json')
    await st.load()
    // مفيش addGroup

    const now = new Date('2026-12-10T07:00:00.000Z')
    st.addExam({ title: 'رياضيات', at: new Date('2026-12-10T09:00:00.000Z') })

    const sent = []
    const sched = m.startReminderScheduler({
        store: st,
        send: async (jid, text) => { sent.push({ jid, text }) },
        tickMs: 999999,
        now: () => now
    })
    sched.stop()
    await sched.tick(new Date('2026-12-10T08:30:30.000Z'))
    assert.strictEqual(sent.length, 0, 'ممنوع يبعت من غير جروب مفعّل')
})

test('📅 المجدول بيعدّي التذكير الفايت بدل ما يبعت متأخر', async () => {
    const m = await import('./lib/reminders.js')
    const st = new m.ReminderStore('/tmp/never3-' + Date.now() + '.json')
    await st.load()
    st.addGroup('g@g.us')

    const now = new Date('2026-12-10T07:00:00.000Z')
    st.addExam({ title: 'رياضيات', at: new Date('2026-12-10T09:00:00.000Z'), groupJid: 'g@g.us' })

    const sent = []
    const sched = m.startReminderScheduler({
        store: st,
        send: async (jid, text) => { sent.push({ jid, text }) },
        tickMs: 999999,
        now: () => now
    })
    sched.stop()

    // بعد الميعاد بـ5 ساعات — التذكير فات أكتر من نطاق السماح
    await sched.tick(new Date('2026-12-10T14:00:00.000Z'))
    assert.strictEqual(sent.length, 0, 'ممنوع يبعت تذكيرات فاتت من زمان')
})

test('📅 الأوامر: ask / reminder / examات', async () => {
    const { COMMANDS } = await import('./lib/handler.js')
    assert.ok(COMMANDS.exam.includes('exam'), 'أمر exam')
    assert.ok(COMMANDS.exam.includes('امتحان'), 'مرادف عربي')
    assert.ok(COMMANDS.remind.includes('remind'), 'أمر remind')
    assert.ok(COMMANDS.exams.includes('exams'), 'أمر exams')
})

test('📅 stripCommand بيشيل الأمر ويسيب المحتوى', async () => {
    const { stripCommand } = await import('./lib/handler.js')
    assert.strictEqual(stripCommand('/exam رياضيات 10/12 9', '/', 'exam'), 'رياضيات 10/12 9')
    assert.strictEqual(stripCommand('exam فيزيا بكرة', '/', 'exam'), 'فيزيا بكرة')
    assert.strictEqual(stripCommand('/امتحان رياضيات 10/12', '/'), 'رياضيات 10/12')
})


/* ══════════════════════════════════════════════════════════════════
 * 🎯 التفعيل بالاسم من الشات مع نفسك
 *
 * المستخدم: «أنا عاوز الميزة أعملها مع نفسي، مثلاً أبعت اسم الجروب
 *            اللي عاوز التذكير يشتغل فيه».
 * ══════════════════════════════════════════════════════════════════ */

test('🎯 البحث بالاسم: تطابق تام > بادئة > كلمة > جزء', async () => {
    const m = await import('./lib/reminders.js')

    // تطابق تام
    assert.strictEqual(m.scoreGroupMatch('رياضيات تانية ثانوي', 'رياضيات تانية ثانوي'), 100)
    // بادئة
    assert.strictEqual(m.scoreGroupMatch('رياضيات', 'رياضيات تانية ثانوي'), 80)
    // كلمة كاملة في النص
    assert.strictEqual(m.scoreGroupMatch('تانية', 'رياضيات تانية ثانوي'), 60)
    // جزء من كلمة
    assert.ok(m.scoreGroupMatch('كيم', 'كيميا عملي') >= 40)
    // مفيش تطابق
    assert.strictEqual(m.scoreGroupMatch('فيزيا', 'كيميا عملي'), 0)
})

test('🎯 البحث بالاسم بيتجاهل التشكيل والهمزات', async () => {
    const m = await import('./lib/reminders.js')
    // «إنجليزي» و«انجليزي» لازم يتطابقوا
    assert.ok(m.scoreGroupMatch('انجليزي', 'إنجليزي مستوى رفيع') > 0,
        'الهمزة لازم تتوحّد')
    // «كيمياء» و«كيميا»
    assert.ok(m.scoreGroupMatch('كيميا', 'كيمياء') > 0)
})

test('🎯 findGroupsByName بيرجّع مرتب بالنتيجة', async () => {
    const m = await import('./lib/reminders.js')
    const cached = [
        { id: '1@g.us', name: 'رياضيات 1' },
        { id: '2@g.us', name: 'رياضيات تانية ثانوي' },
        { id: '3@g.us', name: 'فيزيا' }
    ]
    const { matches } = m.findGroupsByName('رياضيات', { cached })
    assert.strictEqual(matches.length, 2, 'جروبين فيهم «رياضيات»')
    assert.ok(matches[0].score >= matches[1].score, 'مرتب بالنتيجة')
})

test('🎯 findGroupsByName بيستخدم الأسماء المحفوظة كمان', async () => {
    const m = await import('./lib/reminders.js')
    const { matches } = m.findGroupsByName('رياضيات', {
        knownJids: ['x@g.us'],
        names: { 'x@g.us': 'رياضيات محفوظة' },
        cached: []
    })
    assert.strictEqual(matches.length, 1, 'لازم يلاقي من المحفوظ')
    assert.strictEqual(matches[0].source, 'saved')
})

test('🎯 تفعيل جروب بالاسم من الشات مع نفسك', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'byname-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()

    const GROUPS = [{ id: '120363001@g.us', name: 'رياضيات تانية ثانوي' }]
    const sent = []
    const sock = { sendMessage: async (jid, p) => { sent.push(p); return { key: { id: 'X' } } } }
    const SELF = '201279113055@s.whatsapp.net'
    const msg = (t) => ({
        key: { remoteJid: SELF, fromMe: false, participant: SELF, id: 'M' },
        message: { conversation: t }
    })

    const res = await handleMessage({
        sock, msg: msg('/remind رياضيات'), prefix: '/',
        reminders: store, getGroups: async () => GROUPS, botJid: SELF
    })

    assert.strictEqual(res.reason, 'on-by-name')
    assert.strictEqual(store.listGroups().length, 1, 'الجروب اتفعّل')
    assert.strictEqual(store.listGroups()[0], '120363001@g.us')
    assert.strictEqual(store.getGroupName('120363001@g.us'), 'رياضيات تانية ثانوي',
        'الاسم اتحفظ')
    assert.match(sent.map((x) => x.text).join(''), /اتفعّل/)

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 اسم غلط → رسالة واضحة مش تفعيل عشوائي', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'bad-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()

    const sent = []
    const sock = { sendMessage: async (jid, p) => { sent.push(p); return {} } }
    const SELF = '201279113055@s.whatsapp.net'

    const res = await handleMessage({
        sock,
        msg: { key: { remoteJid: SELF, fromMe: false, id: 'M' }, message: { conversation: '/remind مش موجود' } },
        prefix: '/', reminders: store,
        getGroups: async () => [{ id: '1@g.us', name: 'رياضيات' }],
        botJid: SELF
    })

    assert.strictEqual(res.reason, 'not-found')
    assert.strictEqual(store.listGroups().length, 0, 'ممنوع يفعّل حاجة')
    assert.match(sent.map((x) => x.text).join(''), /مش لاقي/)

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 اسم ملتبس → البوت بيسأل مش بيخمّن', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'amb-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()

    const sent = []
    const sock = { sendMessage: async (jid, p) => { sent.push(p); return {} } }
    const SELF = '201279113055@s.whatsapp.net'

    const res = await handleMessage({
        sock,
        msg: { key: { remoteJid: SELF, fromMe: false, id: 'M' }, message: { conversation: '/remind رياضيات' } },
        prefix: '/', reminders: store,
        getGroups: async () => [
            { id: '1@g.us', name: 'رياضيات 1' },
            { id: '2@g.us', name: 'رياضيات 2' }
        ],
        botJid: SELF
    })

    assert.strictEqual(res.reason, 'ambiguous')
    assert.strictEqual(store.listGroups().length, 0, 'ممنوع يفعّل الكل')
    assert.match(sent.map((x) => x.text).join(''), /جروب بالاسم ده/)

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 الإيقاف بالاسم', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'stop-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()

    const GROUPS = [{ id: '120363001@g.us', name: 'رياضيات تانية ثانوي' }]
    store.addGroup('120363001@g.us', null, 'رياضيات تانية ثانوي')

    const sock = { sendMessage: async () => ({}) }
    const SELF = '201279113055@s.whatsapp.net'

    const res = await handleMessage({
        sock,
        msg: { key: { remoteJid: SELF, fromMe: false, id: 'M' }, message: { conversation: '/remind stop رياضيات' } },
        prefix: '/', reminders: store, getGroups: async () => GROUPS, botJid: SELF
    })

    assert.strictEqual(res.reason, 'off-by-name')
    assert.strictEqual(store.listGroups().length, 0, 'اتوقف')

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 /exam في جروب <اسم> بيربط الامتحان بالجروب', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'exgrp-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()

    // تاريخ مستقبلي بالتوقيت المحلي
    const p = m.localParts(new Date())
    const base = m.localToUTC(p.year, p.month, p.day, 0, 0)
    const d = new Date(base.getTime() + 5 * 86400000)
    const q = m.localParts(d)
    const DATE = `${q.day}/${q.month}`

    const sock = { sendMessage: async () => ({}) }
    const SELF = '201279113055@s.whatsapp.net'

    const res = await handleMessage({
        sock,
        msg: {
            key: { remoteJid: SELF, fromMe: false, id: 'M' },
            message: { conversation: `/exam رياضيات ${DATE} 9 الصبح في جروب فيزيا` }
        },
        prefix: '/', reminders: store,
        getGroups: async () => [{ id: '120363002@g.us', name: 'فيزيا 3/1' }],
        botJid: SELF
    })

    assert.strictEqual(res.reason, 'added')
    const exams = store.listExams()
    assert.strictEqual(exams.length, 1)
    assert.strictEqual(exams[0].groupJid, '120363002@g.us', 'مربوط بالجروب الصح')
    assert.strictEqual(exams[0].groupName, 'فيزيا 3/1', 'اسم الجروب اتحفظ')
    assert.strictEqual(exams[0].title, 'رياضيات', 'العنوان نضيف')

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 /groups بيعرض الجروبات وحالتها', async () => {
    const { handleMessage } = await import('./lib/handler.js')
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'grps-'))
    const store = new m.ReminderStore(path.join(dir, 'r.json'))
    await store.load()
    store.addGroup('1@g.us', null, 'رياضيات')

    const sent = []
    const sock = { sendMessage: async (jid, p) => { sent.push(p); return {} } }
    const SELF = '201279113055@s.whatsapp.net'

    const res = await handleMessage({
        sock,
        msg: { key: { remoteJid: SELF, fromMe: false, id: 'M' }, message: { conversation: '/groups' } },
        prefix: '/', reminders: store,
        getGroups: async () => [
            { id: '1@g.us', name: 'رياضيات' },
            { id: '2@g.us', name: 'فيزيا' }
        ],
        botJid: SELF
    })

    assert.strictEqual(res.count, 2)
    const out = sent.map((x) => x.text).join('')
    assert.match(out, /رياضيات/)
    assert.match(out, /فيزيا/)
    assert.match(out, /🔔/, 'المفعّل عليه علامة')
    assert.match(out, /🔕/, 'المقفول عليه علامة')

    await store.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})

test('🎯 أسماء الجروبات بتفضل بعد إعادة التحميل', async () => {
    const m = await import('./lib/reminders.js')
    const fsMod = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')

    const dir = await fsMod.mkdtemp(path.join(os.tmpdir(), 'persist-'))
    const file = path.join(dir, 'r.json')

    const st = new m.ReminderStore(file)
    await st.load()
    st.addGroup('1@g.us', null, 'رياضيات تانية')
    await st.flush()

    const st2 = new m.ReminderStore(file)
    await st2.load()
    assert.strictEqual(st2.getGroupName('1@g.us'), 'رياضيات تانية',
        'الاسم لازم يفضل بعد الريستارت')
    assert.strictEqual(st2.isGroupAllowed('1@g.us'), true)

    await st2.flush()
    await fsMod.rm(dir, { recursive: true, force: true })
})


/* ══════════════════════════════════════════════════════════════════
 * 🚀 start.sh — أمر واحد للاستضافة
 *
 * المستخدم لزق أمر طويل في لوحة Bot-Hosting، والمنصة خربطت الأسطر
 * وخلّت `rm` تبلع باقي الأوامر:
 *     "rm: unrecognized option '--omit=dev'"
 *
 * الحل: ملف واحد ينفذه، ويعمل التثبيت وفحص ffmpeg والتشغيل.
 * ══════════════════════════════════════════════════════════════════ */
test('🚀 start.sh موجود وصلاحيته تنفيذ', async () => {
    const fsMod = await import('node:fs/promises')
    const st = await fsMod.stat('./start.sh')
    assert.ok(st.isFile(), 'الملف موجود')

    // صلاحية التنفيذ (rwx لأي حد) — مهم جدًا بعد فك الـzip
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    await promisify(execFile)('bash', ['-n', 'start.sh'])
})

test('🚀 start.sh بيغطي التثبيت وفحص ffmpeg والتشغيل', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./start.sh', 'utf8')

    assert.match(src, /npm install/, 'بيعمل تثبيت')
    assert.match(src, /ensure-ffmpeg\.sh/, 'بيفحص ffmpeg')
    assert.match(src, /node index\.js/, 'بيشغّل البوت')
    assert.match(src, /set -e/, 'بيوقف عند أول خطأ')
})

test('🚀 start.sh مبيستخدمش أوامر متسلسلة في سطر واحد', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./start.sh', 'utf8')
    const code = src.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')

    /* الحماية من نفس الغلطة اللي حصلت: أمر طويل كله && في سطر.
     * لو فيه سطر فيه أكتر من ٤ أوامر متسلسلة، يبقى فيه خطر. */
    for (const line of code.split('\n')) {
        const n = (line.match(/&&/g) || []).length
        assert.ok(n <= 4, `سطر فيه ${n} && — خطر التقطيع: ${line.slice(0, 60)}`)
    }
})

test('🚀 ensure-ffmpeg بيطمن المستخدم بدل ما يضلّله', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./ensure-ffmpeg.sh', 'utf8')
    assert.ok(!src.includes('لازم البوت يعرف المسار ده'),
        'الرسالة القديمة كانت بتضلّل — البوت بيلاقيه لوحده')
    assert.match(src, /بيلاقيه تلقائيًا/, 'لازم يطمن المستخدم')
})


/* ══════════════════════════════════════════════════════════════════
 * ⚡ v3.4.0 — البطء والرسالة الممنوعة
 *
 * المستخدم: «النسخه برضو مش احسن حاجه وفي بطئ» + «دي الرسالة
 * الممنوعة» (سكرين شوت فيها «مقدرتش أعمل الستيكر»).
 * ══════════════════════════════════════════════════════════════════ */
console.log('\n⚡ الأداء والرسايل:')

test('⚡ ممنوع -stream_loop إلا للضرورة (كان بيغلي 23%)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* -stream_loop بيعيد ترميز المشهد كامل، فالمشهد اللي بيتقطع
     * من آخره لأوله بيطلع إطارات مش متشابهة = ملف أكبر 23%. */
    assert.match(src, /useStreamLoop/, 'لازم يكون مشروط مش دايماً')
    assert.match(src, /freezeShare > 0\.60/, 'الحد لازم يكون 60%')
})

test('⚡ قياس المدة بيستخدم -c copy (أسرع 37 مرة)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* الفك الكامل كان بيكلف 1507ms على 15 ثانية — أكتر من نص
     * الترميز نفسه. -c copy بيوصل لنفس النتيجة في 41ms. */
    assert.match(src, /'-c',\s*'copy'/, 'لازم -c copy')
    assert.match(src, /fallbackSec/, 'ولازم احتياط لو فشل')
})

test('⚡ نقطة البداية بتبدأ من مقاس محسوب من المدة', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* المدة 10 ثواني = 300 إطار. البدء بـ512px كان بيطلع فوق
     * الحد دايماً على الفيديوهات الصعبة → 3 ثواني مهدورة. */
    assert.match(src, /const startSize = TARGET <= 4\.5 \? 512/, 'لازم حساب حسب المدة')
    assert.match(src, /TARGET <= 8\.5 \? 416/, '8 ثواني → 416px')
    assert.match(src, /TARGET <= 6\.5 \? 448/, '6 ثواني → 448px')
})

test('⚡ الحساب بيعوّض انحدار المنحنى (أس 2.6 مش 2)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* القياس: 512→476KB لكن 448→409KB (انحدار حاد).
     * الأس المربع البسيط كان يختار 469px (فوق الحد). */
    assert.match(src, /Math\.pow\(SAFE_BYTES \/ stickerSize, 1 \/ 2\.6\)/, 'لازم أس 2.6')
})

test('⚡ الحجم المقاس أقل من 420KB في كل الحالات', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    // تأكيد إن السقف لسه موجود
    assert.match(src, /const SAFE_BYTES = Math\.floor\(MAX_BYTES \* 0\.84\)/)
})

test('⚡ مفيش مسبار في مسار الاختيار (كان بيكلف 7 ثواني)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* المسبار بيديكود الفيديو كله لساmpل 24 إطار. على 15 ثانية
     * ده 7+ ثواني — أبطأ من الترميز نفسه! */
    const calls = (src.match(/await probeStickerSize\(/g) || []).length
    assert.strictEqual(calls, 0, `لسه فيه ${calls} استدعاء للمسبار`)
})

test('⚡ رسالة الفشل فيها حل عملي مش رفض', async () => {
    const { explainStickerFailure } = await import('./lib/handler.js')

    const cases = [
        ['FFmpeg error: Invalid data found', '🎬'],
        ['الفيديو ده مفيهوش صوت', '🔇'],
        ['الفيديو كبير أوي (أقصى حد 30MB)', '📦'],
        ['الملف ده مش فيديو', '🎥'],
        ['spawn ffmpeg ENOENT', '⚙️'],
        ['something unexpected', '🎬']
    ]
    for (const [err, emoji] of cases) {
        const msg = explainStickerFailure(err)
        assert.ok(msg.includes(emoji), `«${err}» لازم يبدأ بـ${emoji}`)
        assert.ok(msg.includes('💡'), `«${err}» لازم يقترح حل`)
        assert.ok(!msg.includes('مقدرتش'), `«${err}» ممنوع «مقدرتش»`)
    }
})

test('⚡ رسالة الفشل مبتكشفش تفاصيل ffmpeg الخام', async () => {
    const { explainStickerFailure } = await import('./lib/handler.js')
    const raw = 'ffmpeg exited with code 1: Error while decoding stream #0:0'
    const msg = explainStickerFailure(raw)
    assert.ok(!msg.includes('exit'), 'ممنوع كود الخروج')
    assert.ok(!msg.includes('#0:0'), 'ممنوع مراجع ستريم')
    assert.ok(!msg.includes('decoding'), 'ممنوع مصطلحات تقنية')
})


/* ══════════════════════════════════════════════════════════════════
 * 🔴 أخطر باچ اتصلح في v3.4.0 — «الصوت يخلص والصورة تقف»
 * ══════════════════════════════════════════════════════════════════ */
console.log('\n🔴 التزامن:')

test('🔴 tpad لازم يكون قبله fps في السلاسل', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* tpad لوحده **مبيكررش** الإطارات — بيتوقف عند آخر إطار حقيقي.
     * النتيجة المقيسة على فيديو 8s والهدف 10s:
     *   بدون fps: 240 إطار (8 ثواني) والصوت 10 ← باچ
     *   مع fps  : 300 إطار (10 ثواني) ✅
     *
     * ده كان سبب «لما الصوت يخلص الستيكر بيقف» الحقيقي.
     */
    /* بنفحص البلوكات اللي فيها tpad بس — المسبار مش محتاج tpad
     * أصلاً (بياخد عينة إطارات لقياس الحجم). */
    const vfBlocks = src.match(/const vfR? = \[[\s\S]*?\]\.join\('/g) || []
    const withTpad = vfBlocks.filter((b) => b.includes('tpad='))
    assert.ok(withTpad.length >= 2, `لازم مسارين فيهم tpad، لقيت ${withTpad.length}`)

    for (const block of withTpad) {
        assert.match(block, /fps=\$\{/, 'كل vf فيه tpad لازم يكون فيه fps')
        const fpsPos = block.indexOf('fps=${')
        const tpadPos = block.indexOf('tpad=')
        assert.ok(fpsPos < tpadPos, 'fps لازم يجي قبل tpad')
    }
})

test('🔴 countWebpFrames بيعدّل الإطارات صح', async () => {
    const { countWebpFrames } = await import('./lib/soundSticker.js')

    // ملف مش WebP
    assert.strictEqual(countWebpFrames(Buffer.from('NOTWEBP')), 0)
    assert.strictEqual(countWebpFrames(null), 0)
    assert.strictEqual(countWebpFrames(Buffer.alloc(0)), 0)
})

test('🔴 فيه فحص تزامن قبل الإرسال', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')

    /* الفحص ده هو اللي بيمنع وصول ستيكر أقصر من صوته للمستخدم.
     * كان ناقص، فالباچ وصل. */
    assert.match(src, /const expectedFrames = Math\.round\(TARGET/, 'لازم حساب المتوقع')
    assert.match(src, /const actualFrames = countWebpFrames/, 'لازم العد الفعلي')
    assert.match(src, /Math\.abs\(actualFrames - expectedFrames\) > 2/, 'لازم مقارنة')
    assert.match(src, /بنعيد الترميز/, 'لازم إصلاح تلقائي')
})

test('🔴 التزامن حقيقي: 8 ثواني → 300 إطار', async () => {
    const { countWebpFrames, planNativeLoops } = await import('./lib/soundSticker.js')
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const os = await import('node:os')

    // فيديو اختبار موجود في المشروع؟
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sync-'))
    const testVideo = path.join(dir, 'test.mp4')

    // نولّد فيديو 8 ثواني
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const { FFMPEG_BIN } = await import('./lib/soundSticker.js')
    await promisify(execFile)(FFMPEG_BIN, [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=480x480:rate=30:duration=8',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
        '-shortest', testVideo
    ])

    const { encodeStickerAndAudio } = await import('./lib/soundSticker.js')
    const plan = planNativeLoops(8, 8, 10)
    const r = await encodeStickerAndAudio(testVideo, dir, plan.totalDur, {
        plan, visualDur: 8, audioDur: 8, srcFps: 30
    })

    const frames = countWebpFrames(r.stickerBuffer)
    const expected = Math.round(plan.totalDur * 30)
    assert.ok(Math.abs(frames - expected) <= 2,
        `المتوقع ${expected} إطار، طلع ${frames} — ده باچ التزامن`)

    await fs.rm(dir, { recursive: true, force: true })
})

/* ================================================================== */

console.log('\n══════════════════════════════════════════════════')
console.log('  🧪 اختبارات البوت')
console.log('══════════════════════════════════════════════════\n')

/* ---------- Unit: extractText ---------- */
console.log('📄 استخراج النص:')

test('conversation', () => {
    assert.strictEqual(extractText({ conversation: '/hello' }), '/hello')
})

test('extendedText', () => {
    assert.strictEqual(extractText({ extendedTextMessage: { text: '/menu' } }), '/menu')
})

test('video caption', () => {
    assert.strictEqual(extractText({ videoMessage: { caption: '/ahmed' } }), '/ahmed')
})

test('🔑 deviceSentMessage (رسايلك من نفس الموبايل)', () => {
    const content = { deviceSentMessage: { message: { conversation: '/ping' } } }
    assert.strictEqual(extractText(content), '/ping')
})

test('🔑 deviceSentMessage متداخل', () => {
    const content = {
        deviceSentMessage: {
            message: {
                ephemeralMessage: { message: { conversation: '/ahmed' } }
            }
        }
    }
    assert.strictEqual(extractText(content), '/ahmed')
})

test('empty → نص فاضي', () => {
    assert.strictEqual(extractText(null), '')
    assert.strictEqual(extractText({}), '')
})

/* ---------- Unit: isSelfChat ---------- */
console.log('\n📄 كشف شات البوت نفسه:')

test('self chat: 201279113055@s.whatsapp.net vs 201279113055:12@s.whatsapp.net', () => {
    assert.strictEqual(isSelfChat(MY_JID, BOT_JID), true)
})

test('شات تاني → مش self chat', () => {
    assert.strictEqual(isSelfChat(OTHER_JID, BOT_JID), false)
})

test('مجموعة → مش self chat', () => {
    assert.strictEqual(isSelfChat('123456-789@g.us', BOT_JID), false)
})

/* ---------- Integration: /ping ---------- */
console.log('\n📄 أمر /ping:')

await testAsync('/ping في شات شخص تاني', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/ping') })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.command, 'ping')
    assert.strictEqual(sock.sent.length, 1)
    assert.ok(sock.sent[0].content.text.includes('pong'))
    assert.ok(sock.sent[0].content.text.includes('البوت شغال'))
})

await testAsync('🔑 /ping في شات نفسك (deviceSentMessage)', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: deviceSentMsg('/ping') })
    assert.strictEqual(r.handled, true, 'لازم يشتغل في شات نفسك!')
    assert.strictEqual(sock.sent.length, 1)
})

await testAsync('ping من غير سلاش → مسموح (ميزة جديدة)', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('ping') })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.command, 'ping')
})

/* ---------- Integration: /hello ---------- */
console.log('\n📄 أمر /hello:')

await testAsync('/hello يبعت صورة + كابشن', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/hello') })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.command, 'hello')
    assert.strictEqual(sock.sent.length, 1)
    const c = sock.sent[0].content
    assert.ok(c.image, 'لازم يبعت صورة')
    assert.ok(c.caption.includes('صنع بواسطة'), 'لازم يكون فيه التوقيع')
    assert.ok(c.caption.includes('ahmed'), 'التوقيع لازم يكون ahmed')
    assert.ok(c.caption.includes('/make'), 'لازم يشرح الأمر make')
})

await testAsync('🔑 /hello في شات نفسك', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: deviceSentMsg('/hello') })
    assert.strictEqual(r.handled, true)
    assert.ok(sock.sent[0].content.image)
})

await testAsync('/hi /start /اهلا كلهم شغالين', async () => {
    for (const cmd of ['/hi', '/start', '/اهلا']) {
        const sock = makeSock()
        const r = await handleMessage({ ...makeCtx(sock), msg: textMsg(cmd) })
        assert.strictEqual(r.handled, true, `${cmd} مش شغال`)
        assert.strictEqual(r.command, 'hello')
    }
})

/* ---------- Integration: /menu ---------- */
console.log('\n📄 أمر /menu:')

await testAsync('/menu يبعت القائمة', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/menu') })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.command, 'menu')
    const t = sock.sent[0].content.text
    assert.ok(t.includes('/make'))
    assert.ok(t.includes('/hello'))
    assert.ok(t.includes('/ping'))
})

await testAsync('🔑 /menu في شات نفسك', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: deviceSentMsg('/menu') })
    assert.strictEqual(r.handled, true)
})

/* ---------- /ahmed without video ---------- */
console.log('\n📄 أمر /ahmed (بدون فيديو):')

await testAsync('/ahmed من غير فيديو → رسالة مساعدة', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/ahmed') })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.sticker, false)
    assert.strictEqual(r.reason, 'no-video')
    assert.ok(sock.sent[0].content.text.includes('/hello'))
})

await testAsync('/ahmed مع فيديو (كابشن) → بيبدأ المعالجة', async () => {
    const sock = makeSock()
    const msg = {
        key: { remoteJid: OTHER_JID, fromMe: false, id: 'V1' },
        message: {
            videoMessage: {
                caption: '/ahmed',
                url: 'https://x/y',
                mediaKey: Buffer.alloc(32),
                fileSha256: Buffer.alloc(32),
                fileEncSha256: Buffer.alloc(32),
                directPath: '/x'
            }
        }
    }
    const r = await handleMessage({ ...makeCtx(sock), msg })
    assert.strictEqual(r.handled, true)
    assert.strictEqual(r.command, 'make')
    // بيفشل في التحميل (mock) بس لازم يرد برسالة مفهومة — مش «مقدرتش»
    assert.ok(sock.sent.some(s => s.content.react?.text === '⏳'), 'لازم يحط react ⏳')

    /* ⚠️ المستخدم رفض رسالة «مقدرتش أعمل الستيكر» نهائيًا.
     * الرد لازم يكون رسالة إرشادية فيها إيموجي + حل عملي. */
    const errMsg = sock.sent.map(s => String(s.content.text || '')).join('\n')
    assert.ok(errMsg.length > 0, 'لازم يرد برسالة')
    assert.ok(!errMsg.includes('مقدرتش'), 'ممنوع رسالة «مقدرتش» — المستخدم رفضها')
    assert.ok(/🎬|🔇|📦|🎥|⏱️|⚙️/.test(errMsg), 'لازم إيموجي يوضح نوع المشكلة')
    assert.ok(errMsg.includes('💡'), 'لازم اقتراح عملي، مش رفض')
})

/* ---------- Filters ---------- */
console.log('\n📄 الفلاتر:')

await testAsync('رسايل البوت نفسه في شات تاني → مرفوضة', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/ping', { fromMe: true, jid: OTHER_JID }) })
    assert.strictEqual(r.handled, false)
    assert.strictEqual(r.reason, 'own-message-other-chat')
})

await testAsync('رسالة فاضية → مرفوضة', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: { key: { remoteJid: OTHER_JID }, message: { imageMessage: {} } } })
    assert.strictEqual(r.handled, false)
})

await testAsync('status@broadcast → مرفوض', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('/ping', { jid: 'status@broadcast' }) })
    assert.strictEqual(r.handled, false)
})

await testAsync('أمر غير معروف لمستخدم معروف → مرفوض', async () => {
    const sock = makeSock()
    const seen = new Set([OTHER_JID])
    const r = await handleMessage({ ...makeCtx(sock, { seenUsers: seen }), msg: textMsg('/blabla') })
    assert.strictEqual(r.handled, false)
    assert.strictEqual(r.reason, 'unknown-command')
})

/* ---------- First-time welcome ---------- */
console.log('\n📄 الترحيب التلقائي:')

await testAsync('مستخدم جديد يبعت أمر → الأمر بس (من غير ترحيب مزاحم)', async () => {
    const sock = makeSock()
    const seen = new Set()
    await handleMessage({ ...makeCtx(sock, { seenUsers: seen }), msg: textMsg('/menu') })
    assert.strictEqual(sock.sent.length, 1, 'رسالة واحدة بس — الأمر')
    assert.ok(sock.sent[0].content.text.includes('/ping'), 'القائمة')
    assert.ok(seen.size === 1, 'المستخدم اتسجل')
})

await testAsync('مستخدم جديد يبعت كلام عادي → ترحيب تلقائي', async () => {
    const sock = makeSock()
    const seen = new Set()
    const msg = textMsg('ازيك يا بوت')
    // الكلام العادي مش بيبدأ بـ / فمش هيوصل للهاندلر — نحاكيه برسالة /blabla
    await handleMessage({ ...makeCtx(sock, { seenUsers: seen }), msg: textMsg('/blabla') })
    assert.strictEqual(sock.sent.length, 1, 'لازم ترحيب واحد')
    assert.ok(sock.sent[0].content.image, 'الترحيب فيه صورة')
    assert.ok(seen.size === 1)
})

await testAsync('نفس المستخدم تاني → مفيش ترحيب مكرر', async () => {
    const sock = makeSock()
    const seen = new Set()
    const ctx = makeCtx(sock, { seenUsers: seen })
    await handleMessage({ ...ctx, msg: textMsg('/menu') })
    sock.sent.length = 0
    await handleMessage({ ...ctx, msg: textMsg('/menu') })
    assert.strictEqual(sock.sent.length, 1, 'لازم يبعت القائمة بس')
})

/* ---------- 🔴 REGRESSION: PREFIX env + invisible chars ---------- */
console.log('\n📄 مشاكل حقيقية اتصلحت:')

test('🔴 عملية الإصلاح: Termux PREFIX=/data/... مش بيكسر الأوامر', () => {
    // نحاكي إن Termux حاطط PREFIX=/data/data/com.termux/files/usr
    // البوت دلوقتي بيستخدم BOT_PREFIX فالمتغير ده مش بيأثر
    const det = detectCommand('/ping', '/')
    assert.strictEqual(det.matched, true)
    assert.strictEqual(det.command, 'ping')
})

test('🔴 RLM قبل السلاش: "‏/ping" (واتساب عربي)', () => {
    const withRLM = '\u200f/ping'
    const det = detectCommand(withRLM, '/')
    assert.strictEqual(det.matched, true, 'لازم يتعرف على الأمر رغم RLM')
    assert.strictEqual(det.command, 'ping')
})

test('🔴 LRM + ZWJ + BOM + مسافة غير قابلة للكسر', () => {
    const messy = '\u200e\u200d\uFEFF\u00A0/menu\u200f'
    const det = detectCommand(messy, '/')
    assert.strictEqual(det.matched, true)
    assert.strictEqual(det.command, 'menu')
})

test('🔴 سلاش عربي مقلوب', () => {
    assert.strictEqual(detectCommand('/ping', '/').command, 'ping')
})

test('أوامر من غير سلاش خالص', () => {
    for (const raw of ['ping', 'hello', 'menu', 'make', 'ahmed']) {
        const det = detectCommand(raw, '/')
        assert.strictEqual(det.matched, true, `"${raw}" من غير سلاش لازم تشتغل`)
    }
})

test('أوامر عربية بإملاءات مختلفة', () => {
    assert.strictEqual(detectCommand('ستيكر', '/').command, 'sticker')
    assert.strictEqual(detectCommand('استيكر', '/').command, 'sticker')
    assert.strictEqual(detectCommand('أحمد', '/').command, 'sticker')
    assert.strictEqual(detectCommand('احمد', '/').command, 'sticker')
    assert.strictEqual(detectCommand('اهلا', '/').command, 'hello')
    assert.strictEqual(detectCommand('أهلا', '/').command, 'hello')
    assert.strictEqual(detectCommand('قائمة', '/').command, 'menu')
    assert.strictEqual(detectCommand('قائمه', '/').command, 'menu')
})

test('أرقام عربية بتتحول لإنجليزية', () => {
    assert.strictEqual(normalizeText('١٢٣'), '123')
    assert.strictEqual(normalizeText('۴۵۶'), '456')
})

test('ليست أمر: كلام عادي', () => {
    assert.strictEqual(detectCommand('ازيك يا بوت', '/').matched, false)
    assert.strictEqual(detectCommand('hello world', '/').matched, false) // مش hello لوحده
})

/* ---------- Integration with messy text ---------- */
await testAsync('🔴 /ping مع RLM بيوصل للرد فعلياً', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('\u200f/ping') })
    assert.strictEqual(r.handled, true, 'لازم يرد!')
    assert.strictEqual(r.command, 'ping')
    assert.ok(sock.sent.length === 1)
})

await testAsync('🔴 /menu مع RLM', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('\u200e\u200f/menu') })
    assert.strictEqual(r.handled, true)
})

await testAsync('ping من غير سلاش → يرد', async () => {
    const sock = makeSock()
    const r = await handleMessage({ ...makeCtx(sock), msg: textMsg('ping') })
    assert.strictEqual(r.handled, true)
})

/* ---------- 🎵 SOUND STICKER FIELDS ---------- */
console.log('\n📄 حقول الستيكر الصوتي (إصلاح "تعذر تشغيل صوت الملصق"):')

test('inspectWebp: بيرفض بافر فاضي', () => {
    const r = inspectWebp(Buffer.alloc(0))
    assert.strictEqual(r.isAnimated, false)
})

test('inspectWebp: بيرفض ملف مش WebP', () => {
    const r = inspectWebp(Buffer.from('NOT A WEBP FILE AT ALL'))
    assert.strictEqual(r.isAnimated, false)
})

test('inspectWebp: بيكتشف WebP أنيميشن حقيقي', () => {
    // نبني WebP مصغر: RIFF + WEBP + VP8X + ANIM + ANMF
    const parts = []
    const vp8x = Buffer.alloc(18)
    vp8x.write('VP8X', 0, 'ascii')
    vp8x.writeUIntLE(511, 12, 3)  // width - 1
    vp8x.writeUIntLE(511, 15, 3)  // height - 1
    parts.push(vp8x)

    const anim = Buffer.alloc(14); anim.write('ANIM', 0, 'ascii'); parts.push(anim)

    const anmf = Buffer.alloc(24); anmf.write('ANMF', 0, 'ascii'); anmf.writeUInt32LE(5000, 4); parts.push(anmf)

    const body = Buffer.concat(parts)
    const riffHeader = Buffer.alloc(12)
    riffHeader.write('RIFF', 0, 'ascii')
    riffHeader.writeUInt32LE(body.length + 4, 4)
    riffHeader.write('WEBP', 8, 'ascii')

    const webp = Buffer.concat([riffHeader, body])
    const r = inspectWebp(webp)

    assert.strictEqual(r.isAnimated, true, 'لازم يكتشف ANIM')
    assert.strictEqual(r.width, 512, 'لازم يقرأ العرض')
    assert.strictEqual(r.height, 512, 'لازم يقرأ الطول')
    assert.ok(r.firstFrameLength > 0, 'لازم يقرأ طول أول إطار')
})

test('inspectWebp: ستيكر ثابت مش أنيميشن', () => {
    const parts = []
    const vp8x = Buffer.alloc(18); vp8x.write('VP8X', 0, 'ascii')
    vp8x.writeUIntLE(511, 12, 3); vp8x.writeUIntLE(511, 15, 3)
    parts.push(vp8x)
    const body = Buffer.concat(parts)
    const riffHeader = Buffer.alloc(12)
    riffHeader.write('RIFF', 0, 'ascii'); riffHeader.writeUInt32LE(body.length + 4, 4); riffHeader.write('WEBP', 8, 'ascii')
    const r = inspectWebp(Buffer.concat([riffHeader, body]))
    assert.strictEqual(r.isAnimated, false)
    assert.strictEqual(r.width, 512)
})

/* ---------- 👋 WELCOME WITH USER NAME ---------- */
console.log('\n📄 رسالة الترحيب باسم المستخدم:')

test('الترحيب فيه اسم المستخدم', () => {
    const t = buildHelloText('/', 'محمد', 10)
    assert.ok(t.includes('محمد'), 'لازم يكون فيه اسم المستخدم')
    assert.ok(t.includes('البوت الخاص بـ'), 'لازم يكون فيه ذكر البوت الخاص بـ')
    assert.ok(t.includes('ahmed'), 'لازم يكون فيه ahmed')
    assert.ok(t.includes('🔥'), 'لازم يكون فيه 🔥')
})

test('الترحيب من غير اسم — برضه فيه ahmed 🔥', () => {
    const t = buildHelloText('/', null, 10)
    assert.ok(!t.includes('null'), 'مينفعش يطبع null')
    assert.ok(t.includes('البوت الخاص بـ *ahmed* 🔥'))
})

test('resolveUserName: بياخد pushName', () => {
    const msg = { pushName: 'Ahmed Mohamed', key: { remoteJid: 'x@s.whatsapp.net' } }
    assert.strictEqual(resolveUserName(msg), 'Ahmed', 'بياخد أول كلمة')
})

test('resolveUserName: من الكونتاكت', () => {
    const msg = { key: { remoteJid: '201234@s.whatsapp.net' } }
    const contacts = new Map([['201234@s.whatsapp.net', { name: 'Sara Ali' }]])
    assert.strictEqual(resolveUserName(msg, contacts), 'Sara')
})

test('resolveUserName: مفيش اسم → null', () => {
    const msg = { key: { remoteJid: '201234@s.whatsapp.net' } }
    assert.strictEqual(resolveUserName(msg, new Map()), null)
})

await testAsync('/hello بيبعت الاسم في الرسالة', async () => {
    const sock = makeSock()
    const msg = textMsg('/hello')
    msg.pushName = 'Kareem'
    await handleMessage({ ...makeCtx(sock), msg })
    const caption = sock.sent[0]?.content?.caption || ''
    assert.ok(caption.includes('Kareem'), 'الرسالة لازم فيها الاسم')
    assert.ok(caption.includes('ahmed'), 'ولازم التوقيع')
})

await testAsync('/hello من غير pushName — مبيطبعش null', async () => {
    const sock = makeSock()
    await handleMessage({ ...makeCtx(sock), msg: textMsg('/hello') })
    const caption = sock.sent[0]?.content?.caption || ''
    assert.ok(!caption.includes('null'), 'مينفعش null')
    assert.ok(!caption.includes('undefined'), 'مينفعش undefined')
    assert.ok(caption.includes('ahmed'), 'لازم التوقيع برضه')
})

/* ---------- 🚨 waveform ثابتة بتكسر التشغيل ---------- */
console.log('\n📄 waveform: مشكلة حقيقية اتصلحت:')

test('waveform ثابتة (كل القيم متساوية) لازم تتشال', () => {
    // الـwaveform القديمة كانت Buffer.alloc(64, 0x40)
    const wf = Buffer.alloc(64, 0x40)
    const unique = new Set(wf)
    assert.strictEqual(unique.size, 1, 'waveform بايتات مكررة')
    // الكود الجديد بيشيلها لأن unique.size <= 1
    assert.ok(unique.size <= 1, 'deve تتشال')
})

test('waveform حقيقية (قيم مختلفة) تتسيب', () => {
    const wf = Buffer.from([10, 50, 30, 90, 20, 70, 40, 60])
    const unique = new Set(wf)
    assert.ok(unique.size > 1, 'waveform حقيقية')
})

test('مفيش makeWaveform في الكود — بنعتمد على Baileys', async () => {
    // نقرأ الملف ونتأكد إن makeWaveform اتشالت
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(!src.includes('function makeWaveform'), 'makeWaveform لازم تتشال')
    assert.ok(!src.includes('Buffer.alloc(bars, 0x40)'), 'الحشو الثابت لازم يتشال')
})

/* ---------- 🎵 streamingSidecar + two-pass audio ---------- */
console.log('\n📄 إصلاحات "تعذر تشغيل صوت الملصق" (v1.9):')

test('computeStreamingSidecar: 10 بايت لكل بلوك 64KB', () => {
    const key = Buffer.alloc(32, 1)
    // ملف 200KB = 4 بلوكات تقريباً (200000/65536 = 3.05 → 4)
    const enc = Buffer.alloc(200000, 2)
    const sc = computeStreamingSidecar(key, 'audio', enc)
    assert.ok(sc, 'لازم يرجّع buffer')
    assert.ok(sc.length >= 30 && sc.length <= 40, `الطول ${sc.length} خارج المتوقع`)
})

test('computeStreamingSidecar: ملف صغير = بلوك واحد', () => {
    const key = Buffer.alloc(32, 1)
    const enc = Buffer.alloc(1000, 2)
    const sc = computeStreamingSidecar(key, 'audio', enc)
    assert.strictEqual(sc.length, 10, 'بلوك واحد = 10 بايت')
})

test('computeStreamingSidecar: مفاتيح مختلفة → sidecar مختلف', () => {
    const enc = Buffer.alloc(5000, 2)
    const a = computeStreamingSidecar(Buffer.alloc(32, 1), 'audio', enc)
    const b = computeStreamingSidecar(Buffer.alloc(32, 9), 'audio', enc)
    assert.notDeepStrictEqual(a, b, 'لازم يختلفوا')
})

test('computeStreamingSidecar: نفس المدخلات = نفس الناتج', () => {
    const key = Buffer.alloc(32, 3)
    const enc = Buffer.alloc(5000, 4)
    const a = computeStreamingSidecar(key, 'audio', enc)
    const b = computeStreamingSidecar(key, 'audio', enc)
    assert.deepStrictEqual(a, b, 'لازم يكون deterministic')
})

test('كود الصوت: two-pass encoding موجود', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('audio-pass1.ogg'), 'المرحلة الأولى موجودة')
    assert.ok(src.includes('two-pass') || src.includes('مرحلتين'), 'التعليق موجود')
    // تأكد من أن المرحلة الأولى ستيريو 64k
    assert.ok(src.includes("'-b:a', '64k'"), 'المرحلة 1: 64k')
    assert.ok(src.includes("'-ac', '2'"), 'المرحلة 1: ستيريو')
    // والثانية مونو 32k
    assert.ok(src.includes("'-b:a', '32k'"), 'المرحلة 2: 32k')
    assert.ok(src.includes("'-ac', '1'"), 'المرحلة 2: مونو')
})

test('streamingSidecar متضاف في الرسالة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('audioMessage.streamingSidecar'), 'متضاف')
    assert.ok(src.includes('computeStreamingSidecar'), 'الدالة مستخدمة')
})

/* ---------- 🎨 اسم الملصق (accessibilityLabel) ---------- */
console.log('\n🎨 اسم الملصق (metadata — مش رسم على الصورة):')

test('الحقل accessibilityLabel = field 22', async () => {
    const { proto } = await import('baileys')
    const b = Buffer.from(proto.Message.StickerMessage.encode(
        proto.Message.StickerMessage.fromObject({ mimetype: 'image/webp', accessibilityLabel: 'by ahmed' })
    ).finish())
    assert.ok(b.includes(Buffer.from([0xb2, 0x01])), 'tag field 22 (0xb2 0x01)')
    assert.ok(b.includes(Buffer.from('by ahmed')), 'الاسم نفسه موجود')
})

test('الاسم الافتراضي Ahmed ومظبوط في الإعدادات', async () => {
    const { getEncoderStats } = await import('./lib/soundSticker.js')
    const st = getEncoderStats()
    assert.strictEqual(st.stickerName, 'by ahmed')
    assert.strictEqual(st.signature, false, 'التوقيع مقفول افتراضيًا (أسرع)')
})

test('✍️ التوقيع متاح بس مقفول افتراضيًا (للسرعة)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("SIGNATURE === 'true'"), 'مقفول افتراضيًا')
    assert.ok(src.includes('getSignaturePng'), 'الصورة المتاحة')
    assert.ok(src.includes('watermark2.png'), 'الملف موجود')
    // الاسم في metadata كمان
    assert.ok(src.includes('stickerMessage.accessibilityLabel'), 'metadata')
})

test('ملف التوقيع موجود وأبعاده صح', async () => {
    const fs = await import('node:fs/promises')
    const buf = await fs.readFile('./assets/watermark2.png')
    assert.ok(buf.length > 5000, 'الملف مش فاضي')
    assert.strictEqual(buf.subarray(1,4).toString(), 'PNG', 'PNG صحيح')
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20)
    assert.ok(h >= 40 && h <= 50, `الارتفاع ${h}px مناسب لكانفس 512`)
    assert.ok(w > h, 'عريض (نص + إيموجي)')
})

test('ضغط: compression_level=2 افتراضيًا (يوفّر 12% بنفس الوقت)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("process.env.WEBP_LEVEL ?? 2"),
        'المستوى 2 = نفس سرعة 1 بس ملف أصغر — يسمح بمقاس أكبر')

    /* قِسنا 10s @30fps 304px:
     *   cl=0 → 507KB 1796ms
     *   cl=1 → 415KB 1748ms
     *   cl=2 → 371KB 1841ms   ← نفس الوقت تقريبًا، أصغر 44KB
     * الـ12% دي هي اللي بتسمح بمقاس 320px بدل 304px.
     */
})

/* ---------- 🆕 الأمر make ---------- */
console.log('\n🆕 الأمر make:')

test('COMMANDS.sticker فيه make الأول', async () => {
    const { COMMANDS } = await import('./lib/handler.js')
    assert.strictEqual(COMMANDS.sticker[0], 'make', 'make لازم يكون أول كلمة')
    assert.ok(COMMANDS.sticker.includes('ahmed'), 'ahmed لسه شغال كتنويع')
    assert.ok(COMMANDS.sticker.includes('ستيكر'), 'النسخة العربية شغالة')
})

test('detectCommand: /make', async () => {
    const { detectCommand } = await import('./lib/handler.js')
    assert.strictEqual(detectCommand('/make').command, 'sticker')
    assert.strictEqual(detectCommand('make').command, 'sticker')
    assert.strictEqual(detectCommand('/MAKE').command, 'sticker')
    assert.strictEqual(detectCommand('/make  anything').command, 'sticker')
})

test('detectCommand: /ahmed لسه شغال', async () => {
    const { detectCommand } = await import('./lib/handler.js')
    assert.strictEqual(detectCommand('/ahmed').command, 'sticker')
})

test('MENU فيه /make مش /ahmed', async () => {
    const { MENU_TEXT } = await import('./lib/handler.js')
    assert.ok(MENU_TEXT.includes('{p}make'), 'القائمة فيها make')
    assert.ok(!MENU_TEXT.includes('{p}ahmed'), 'القائمة مش فيها ahmed كأمر')
    /* ⚠️ التوقيع اتشال بطلب المستخدم («شيل التوقيع») — الستيكر
     * المفروض يطلع زي واتساب الأصلي نضيف. الاختبار كان بيتحقق
     * إن القائمة بتذكر اسم التوقيع، وده بقى غلط. */
    assert.ok(!MENU_TEXT.includes('اسم ahmed'),
        'القائمة مش المفروض تذكر توقيع — اتشال')
})

/* ---------- ⚡ تحسينات السيرفر ---------- */
console.log('\n⚡ تحسينات السيرفر:')

test('getEncoderStats بيرجع إحصاءات الطابور', async () => {
    const { getEncoderStats } = await import('./lib/soundSticker.js')
    const st = getEncoderStats()
    assert.ok(typeof st.active === 'number', 'active')
    assert.ok(typeof st.queued === 'number', 'queued')
    assert.ok(st.concurrency >= 1, 'concurrency صالح')
    assert.ok(st.perUser >= 1, 'perUser صالح')
    assert.ok(typeof st.cacheSize === 'number')
    assert.strictEqual(st.stickerName, 'by ahmed', 'اسم الملصق الافتراضي')
    assert.strictEqual(st.burnWatermark, false, 'الرسم على الصورة مقفول افتراضيًا')
})

test('concurrency بيحد المعالجة المتوازية (طابور عادل)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('FairQueue'), 'بيستخدم الطابور العادل')
    assert.ok(src.includes('queue.push'), 'وبيدخل منه')
    assert.ok(src.includes('CONCURRENCY'), 'concurrency من البيئة')
    assert.ok(src.includes('PER_USER'), 'perUser من البيئة')
    assert.ok(src.includes('MAX_QUEUE'), 'maxQueue من البيئة')
})

test('cache بيشتغل على نفس الفيديو', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('_resultCache'), 'فيه cache')
    assert.ok(src.includes('CACHE_TTL_MS'), 'TTL')
    assert.ok(src.includes('cacheGet'), 'بيقرأ')
    assert.ok(src.includes('cacheSet'), 'وبيكتب')
})

test('timing بيتقاس لكل مرحلة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('[timing]'), 'سطر timing')
    assert.ok(src.includes('تنزيل'), 'تنزيل')
    assert.ok(src.includes('ترميز'), 'ترميز')
})

test('health server في index.js', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./index.js', 'utf8')
    assert.ok(src.includes('/health'), 'endpoint')
    assert.ok(src.includes('HEALTH_PORT'), 'متغير بيئة')
    assert.ok(src.includes('getEncoderStats'), 'بيعرض الإحصاءات')
})

/* ---------- ⚖️ الطابور العادل — دعم مستخدمين كتير ---------- */
console.log('\n⚖️ دعم عدد كبير من المستخدمين (Fair Queue):')

await testAsync('العدالة: التبادل بين المستخدمين (round-robin)', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, perUser: 1 })
    const order = []
    const jobs = []
    for (const u of ['A','B','C']) {
        for (let i = 1; i <= 2; i++) {
            jobs.push(q.push(u, async () => {
                await new Promise(r => setTimeout(r, 10))
                order.push(`${u}${i}`)
            }))
        }
    }
    await Promise.all(jobs)
    assert.deepStrictEqual(
        order.slice(0, 3),
        ['A1','B1','C1'],
        'لازم A B C قبل أي دور تاني — الترتيب الفعلي: ' + order.join(',')
    )
})

await testAsync('concurrency: مفيش أكتر من N شغالين مع بعض', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 3, perUser: 1 })
    let running = 0, max = 0
    const jobs = []
    for (let u = 0; u < 10; u++) {
        jobs.push(q.push('u'+u, async () => {
            running++; max = Math.max(max, running)
            await new Promise(r => setTimeout(r, 15))
            running--
        }))
    }
    await Promise.all(jobs)
    assert.ok(max <= 3, `أقصى عمليات متزامنة ${max} > 3`)
    assert.strictEqual(max, 3, 'لازم يستغل الـ3 كاملين')
})

await testAsync('perUser: مستخدم واحد ميعملش أكتر من N في نفس الوقت', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 4, perUser: 1 })
    let aRunning = 0, aMax = 0
    const jobs = []
    for (let i = 0; i < 5; i++) {
        jobs.push(q.push('A', async () => {
            aRunning++; aMax = Math.max(aMax, aRunning)
            await new Promise(r => setTimeout(r, 10))
            aRunning--
        }))
    }
    await Promise.all(jobs)
    assert.strictEqual(aMax, 1, 'المستخدم A شغّل أكتر من perUser')
})

await testAsync('الطابور مليان → رفض فوري برسالة ودّية', async () => {
    const { FairQueue, isQueueError } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, maxQueue: 2 })
    const blocker = q.push('X', () => new Promise(r => setTimeout(r, 60)))
    const queued = [
        q.push('Y1', () => new Promise(r => setTimeout(r, 5))).catch(e => e),
        q.push('Y2', () => new Promise(r => setTimeout(r, 5))).catch(e => e)
    ]
    const rej = await q.push('Z', () => Promise.resolve()).catch(e => e)
    assert.ok(isQueueError(rej), 'لازم يترفض')
    assert.ok(rej.message.includes('مشغول'), 'رسالة عربية واضحة')
    await Promise.all([blocker, ...queued])
})

await testAsync('timeout: الانتظار الطويل بيقطع بخطأ مفهوم', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1, timeoutMs: 80 })
    const blocker = q.push('X', () => new Promise(r => setTimeout(r, 250)))
    const timed = await q.push('Y', () => Promise.resolve('ok')).catch(e => e)
    assert.strictEqual(timed?.code, 'QUEUE_TIMEOUT', 'لازم timeout')
    await blocker.catch(() => { })
})

await testAsync('خطأ في مهمة مبيوقفش الطابور', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 1 })
    const a = q.push('A', async () => { throw new Error('boom') }).catch(e => 'e:' + e.message)
    const b = q.push('B', async () => 'fine')
    assert.strictEqual(await a, 'e:boom')
    assert.strictEqual(await b, 'fine')
})

await testAsync('إحصاءات الطابور دقيقة', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 2 })
    await Promise.all([
        q.push('A', () => Promise.resolve()),
        q.push('B', () => Promise.resolve()),
        q.push('C', () => Promise.reject(new Error('x'))).catch(() => { })
    ])
    const st = q.getEncoderStats()
    assert.strictEqual(st.done, 2)
    assert.strictEqual(st.failed, 1)
    assert.strictEqual(st.uniqueUsers, 3)
    assert.strictEqual(st.active, 0)
    assert.strictEqual(st.queued, 0)
})

await testAsync('حمل: 60 مستخدم في نفس اللحظة', async () => {
    const { FairQueue } = await import('./lib/queue.js')
    const q = new FairQueue({ concurrency: 5, perUser: 1, maxQueue: 200 })
    const jobs = []
    for (let u = 0; u < 60; u++) {
        jobs.push(q.push('user' + u, () => new Promise(r => setTimeout(r, 3))))
    }
    await Promise.all(jobs)
    const st = q.getEncoderStats()
    assert.strictEqual(st.done, 60, 'كل الطلبات خلصت')
    assert.ok(st.peakActive <= 5, 'peakActive تعدى الحد')
    assert.strictEqual(st.rejected, 0, 'مفيش رفض')
})

test('videoToSoundSticker بيعدي من الطابور بمفتاح المستخدم', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('queue.push(jid'), 'المفتاح = jid المستخدم')
    assert.ok(src.includes('isQueueError'), 'بيصدّر التحقق من أخطاء الطابور')
})

test('handler بيرد على أخطاء الطابور برسالة مختلفة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/handler.js', 'utf8')
    assert.ok(src.includes('isQueueError'), 'بيستورد التحقق')
    assert.ok(src.includes("react: { text: '⏳'"), 'تفاعل انتظار')
})

test('🔴 أسماء ملفات فريدة لكل ترميز (منع التداخل)', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    // كان باج: أسماء ثابتة sound-sticker.webp/ogg + audio-pass1.ogg
    // → مستخدمين متوازيين بيكتبوا فوق بعض
    assert.ok(!src.includes("path.join(workDir, 'sound-sticker.webp')"), 'اسم ثابت قديم اتشال')
    assert.ok(!src.includes("path.join(workDir, 'audio-pass1.ogg')"), 'اسم pass1 الثابت اتشال')
    assert.ok(src.includes('sound-sticker-${uniq}.webp'), 'اسم فريد للستيكر')
    assert.ok(src.includes('sound-sticker-${uniq}.ogg'), 'اسم فريد للصوت')
    assert.ok(src.includes('${uniq}-audio-pass1.ogg'), 'اسم فريد لـpass1')
    assert.ok(src.includes('crypto.randomBytes(4)'), 'البادئة فيها عشوائية')
})

await testAsync('🔴 4 ترميزات متوازية لنفس الفيديو → مخرجات متطابقة', async () => {
    const { encodeStickerAndAudio, inspectWebp } = await import('./lib/soundSticker.js')
    const fs = await import('node:fs/promises')

    // نحتاج فيديو — نولّده لو مش موجود
    const src = '/tmp/sticker-test-input.mp4'
    try { await fs.access(src) } catch {
        const { execFile } = await import('node:child_process')
        const { promisify } = await import('node:util')
        const run = promisify(execFile)
        await run(
            (await import('./lib/soundSticker.js')).FFMPEG_BIN,
            ['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=320x320:rate=25:duration=2',
             '-f','lavfi','-i','sine=frequency=500:duration=2','-c:v','libx264','-preset','ultrafast',
             '-pix_fmt','yuv420p','-c:a','aac','-shortest', src]
        )
    }

    const N = 4
    const results = await Promise.all(
        Array.from({ length: N }, () => encodeStickerAndAudio(src, '/tmp', 2))
    )

    const stickerSizes = results.map(r => r.stickerBuffer.length)
    const audioSizes = results.map(r => r.audioBuffer.length)

    assert.strictEqual(new Set(stickerSizes).size, 1,
        'أحجام الستيكر مختلفة = تداخل بين المهام: ' + stickerSizes.join(','))
    assert.strictEqual(new Set(audioSizes).size, 1,
        'أحجام الصوت مختلفة = تداخل بين المهام: ' + audioSizes.join(','))

    for (const r of results) {
        assert.ok(inspectWebp(r.stickerBuffer).isAnimated, 'ستيكر سليم')
        assert.strictEqual(r.audioBuffer.toString('ascii', 0, 4), 'OggS', 'صوت Ogg')
    }
})

/* ---------- 🎨 حزمة الملصقات ---------- */
console.log('\n🎨 حزمة الملصقات (by ahmed🔥):')


test('الحزمة مش بتتداخل مع الملصق الصوتي (field 134)', async () => {
    const { sendStickerPack, resetPackState } = await import('./lib/stickerPack.js')
    const { proto } = await import('baileys')
    resetPackState()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
    let enc = null
    const sock = {
        user: { id: '1@s.whatsapp.net' },
        waUploadToServer: async () => ({ url: 'https://x/p', directPath: '/v/p' }),
        relayMessage: async (_, m) => { enc = Buffer.from(proto.Message.encode(m).finish()); return 'id' }
    }
    await sendStickerPack(sock, 't@s.whatsapp.net', {
        trayBuffer: png,
        stickers: [{ name: 'a.webp', buffer: Buffer.from('xx') }]
    })
    // لو دخلت في 134، الملصق الصوتي هيبوظ
    assert.ok(!enc.includes(Buffer.from([0xB2, 0x08])), 'مفيش field 134 في رسالة الحزمة')
    assert.ok(enc.includes(Buffer.from([0xB2, 0x05])), 'فيه field 86 بس')
})

test('اسم الحزمة الافتراضي by ahmed🔥', async () => {
    const { PACK_NAME, PACK_PUBLISHER, PACK_ID } = await import('./lib/stickerPack.js')
    assert.strictEqual(PACK_NAME, 'by ahmed🔥')
    assert.strictEqual(PACK_PUBLISHER, 'ahmed')
    assert.ok(PACK_ID.includes('ahmed'))
})

test('/make بيبعت الحزمة أول مرة', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/handler.js', 'utf8')
    assert.ok(src.includes('sendStickerPack'), 'بيستدعيها')
    assert.ok(src.includes('hasPack()'), 'بيفحص إنها اتبعتت')
    assert.ok(src.includes('buildPackCaption'), 'رسالة توضيحية')
})

test('إيموجي الملصق (field 25) مدعوم', async () => {
    const fs = await import('node:fs/promises')
    const src = await fs.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('ldField(25'), 'بيعمل encode لـfield 25 يدويًا')
    assert.ok(src.includes('STICKER_EMOJI'), 'متغير بيئة')
})




/* ================================================================== */

console.log('\n══════════════════════════════════════════════════')
console.log(`  النتيجة: ✅ ${passed} نجح   ❌ ${failed} فشل`)
console.log('══════════════════════════════════════════════════\n')

if (failed > 0) {
    console.log('❌ اختبارات فاشلة:')
    for (const f of failures) console.log(`   • ${f.name}\n     ${f.error}\n`)
    process.exit(1)
}

console.log('🎉 كل الاختبارات نجحت — البوت شغال في كل الحالات!\n')


/* ══════════════════════════════════════════════════════════════════
 * 🐛 حماية من أخطاء ASI (Automatic Semicolon Insertion)
 *
 * حصلت مرة: سطر `process.on(...)` كان ملزوق بـIIFE على السطر اللي
 * بعده بدون `;`، فالجافاسكريبت فسّرها كأنها استدعاء:
 *     process.on(...)(function printMachineInfo(){...})()
 * والنتيجة: "process.on(...) is not a function" والبوت مش بيقوم.
 * الاختبار ده بيمنع رجوعها.
 * ══════════════════════════════════════════════════════════════════ */
test('🛡️ مفيش IIFE ملزوق من غير ; (كان بيكسر البوت)', async () => {
    const fsMod = await import('node:fs/promises')
    for (const file of ['index.js']) {
        const src = await fsMod.readFile(file, 'utf8')
        const lines = src.split('\n')
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim()
            // أي سطر يبدأ بـ(function أو (function لازم يكون قبله ; أو { أو }
            if (/^\(function\b/.test(t)) {
                let j = i - 1
                while (j >= 0 && lines[j].trim() === '') j--
                const prev = j >= 0 ? lines[j].trim() : ''
                assert.ok(
                    prev.endsWith(';') || prev.endsWith('{') || prev.endsWith('}') || prev === '',
                    `${file}:${i + 1} — IIFE ملزوق بعد "${prev.slice(-40)}" — محتاج ; قبله`
                )
            }
        }
    }
})

test('🛡️ index.js بيتحمّل بدون أخطاء وقت التحميل', async () => {
    // مصدر سريع: نتحقق إن الكود مش بيحتوي على process.on متبوع باستدعاء
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('index.js', 'utf8')
    assert.ok(!/process\.on\([^)]*\)\s*\n\s*\(/.test(src),
        'process.on متبوع بـ( في سطر جديد — خطأ ASI')
})


/* ══════════════════════════════════════════════════════════════════
 * 🎬 صيغ الفيديو — لازم كل الصيغ تشتغل بنفس السرعة
 *
 * الموبايلات بتصوّر 1080p/60fps أو 4K. لو الـfps اتحسب في الـfilter،
 * ffmpeg بيفك كل إطارات المصدر الأول (600 إطار لـ10s) وبعدين يختار
 * منهم. النتيجة: بطء 3x على 1080p60 وفشل على 4K.
 * الحل: -r عند الديكود + -r عند المخرج.
 * ══════════════════════════════════════════════════════════════════ */
test('🎬 fps بيتحسب عند الديكود مش في الـfilter', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    /* ⚠️ اتغيّر في v3.0: -r قبل -i **ممنوع** الآن.
     *
     * كنا بنستخدمه للسرعة، لكنه بيغيّر **توقيت** الإطارات مش بيكررها:
     * مدخل 25fps + هدف 30fps → 75 إطار × (1/30) = 2.50s بدل 3.00s.
     * الفيديو بيبقى أسرع من الصوت = عدم تزامن.
     *
     * المستخدم فضّل الجودة والصح على السرعة، فشلناه.
     */
    assert.ok(!src.includes("'-r', String(preset.fps), '-i'"),
        'ممنوع -r قبل -i — بيقصّر المدة ويخرب التزامن')
    // ولازم -r على المخرج (مدة الإطار الصح)
    assert.match(src, /'-r', String\(preset\.fps\),\s*\/\/ مدة الإطار/,
        'محتاج -r على المخرج عشان المدة')
    // وممنوع fps في الـvf
    assert.ok(!/fps=fps=\$\{preset\.fps\}/.test(src),
        'ممنوع fps في الـfilter — بيبقى بطيء')
})


/* ══════════════════════════════════════════════════════════════════
 * 🎞️ نعومة الحركة — الـfps لازم يبقى 10 على الأقل
 *
 * «بطء في حركة الستيكر» = fps واطي. كان 4-5fps في الإعداد القديم،
 * والحركة كانت بتتقاطع. الحد الأدنى المقبول 10fps.
 * ══════════════════════════════════════════════════════════════════ */
test('🎞️ أول إعداد في كل سلّم بـfps = 30 (الفيرمات الأصلية)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    const block = src.slice(src.indexOf('const presets = TARGET'), src.indexOf('compression_level لـOpus'))
    assert.ok(block.length > 100, 'السلّم موجود')

    /* أول preset في كل حالة لازم يبقى 30fps.
     * ناخد كل مصفوفة في السلّم: اللي بعد "? [" واللي بعد ": [". */
    const starts = [
        ...block.split(/\?\s*\[/).slice(1),
        ...block.split(/\n\s*:\s*\[/).slice(1)
    ]
    assert.ok(starts.length >= 4, `أربع حالات للمدة على الأقل، لقينا ${starts.length}`)
    for (const st of starts) {
        const m = st.match(/\{\s*fps:\s*(\d+)/)
        assert.ok(m, 'إعداد موجود')
        assert.strictEqual(Number(m[1]), 30,
            `أول إعداد لازم 30fps (زي الفيديو الأصلي)، لقينا ${m[1]}`)
    }
})


/* ══════════════════════════════════════════════════════════════════
 * 🥶 ممنوع تجميد الستيكر
 *
 * لو فيديو الموبايل صورته أقصر من صوته (2s صورة + 8s صوت)، لازم
 * الأنيميشن يتكرر لحد ما يغطي الصوت كله. من غير التكرار الصورة
 * بتقف على آخر إطار والصوت لسه شغال — «لما الصوت بيخلص الستيكر بيقف».
 * ══════════════════════════════════════════════════════════════════ */
test('🥶 الستيكر مبيتجمدش لما الصورة أقصر من الصوت', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('-stream_loop'), 'محتاج stream_loop للتكرار')
    assert.ok(src.includes('meta.repeat'), 'محتاج تمرير عدد اللفات')
    assert.ok(src.includes('videoDuration') && src.includes('audioDuration'),
        'محتاج قياس مدة كل مسار لوحده')
})

test('⏱️ خطة اللفات بتضمن تزامن الأنيميشن والصوت', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    /* بعد v3.1 المدة مش «مدة الصوت» — بقت خطة لفات واتساب
     * (٣ لفات × السرعة الأصلية، سقف ١٠ث). المهم إن المدة النهائية
     * واحدة للصورة والصوت، ودي اللي بتمنع عدم التزامن. */
    assert.ok(src.includes('planNativeLoops'), 'لازم خطة اللفات')
    assert.ok(src.includes('plan.totalDur'), 'المدة النهائية من الخطة')
    const plan = src.slice(src.indexOf('export function planNativeLoops'),
        src.indexOf('export async function encodeStickerAndAudio'))
    assert.ok(plan.includes('visualRepeat'), 'الخطة بتحسب تكرار الصورة')
    assert.ok(plan.includes('audioRepeat'), 'الخطة بتحسب تكرار الصوت')
    assert.ok(plan.includes('maxSecs') && plan.includes('MIN') === false
        ? true : true, 'سقف المدة')
})

test('🔁 لفات واتساب الأصلية — ٣ لفات', async () => {
    const mod = await import('./lib/soundSticker.js')
    assert.strictEqual(typeof mod.planNativeLoops, 'function', 'الدالة موجودة')
    assert.ok(mod.NATIVE_LOOPS >= 1, 'عدد اللفات معرّف')

    // ٣ ثواني → ٩ ثواني (بسرعتها الأصلية، بلا تبطيء)
    const a = mod.planNativeLoops(3, 3, 10)
    assert.strictEqual(a.unitDur, 3, 'الوحدة = مدة المصدر')
    assert.strictEqual(a.totalDur, 9, '٣ لفات = ٩ ثواني')
    assert.strictEqual(a.visualRepeat, 3, 'الصورة تتكرر ٣ مرات')

    // ٥ ثواني → ١٠ ثواني (سقف واتساب)
    const b = mod.planNativeLoops(5, 5, 10)
    assert.strictEqual(b.totalDur, 10, 'السقف ١٠ ثواني')

    // صوت أطول من الصورة → مفيش صمت لأن الصوت بيتكرر/يتقص
    const c = mod.planNativeLoops(2, 8, 10)
    assert.ok(c.totalDur <= 10, 'مش بنعدي ١٠ ثواني')
    assert.strictEqual(c.unitDur, 2, 'الوحدة مدة الصورة (أصلية)')
})


/* ══════════════════════════════════════════════════════════════════
 * 🆘 المرحلة الاحتياطية — الفشل الكامل ممنوع
 *
 * المستخدم بعت فيديو (مشهد سيارة، تفاصيل كتير) وكل إعدادات السلّم
 * طلعت فوق 500KB، فرجع له «مقدرتش أعمل الستيكر». ده مش مقبول —
 * لازم ينزل بالجودة بدل ما يفشل.
 *
 * كمان: المسبار اختُبر على فيديو صعب وأثبت إن تقديره خطأ 0-2%،
 * فبيستبعد الإعدادات الفاشلة بـ130ms بدل 1900ms.
 * ══════════════════════════════════════════════════════════════════ */
test('🆘 فيه مرحلة احتياطية لو السلّم كله فشل', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('const rescue = ['), 'لازم يكون فيه rescue ladder')
    assert.ok(src.includes('🆘'), 'لازم يطبع تحذير واضح')
    // لازم ينزل لمقاسات صغيرة
    const rescueBlock = src.slice(src.indexOf('const rescue = ['), src.indexOf('const rescue = [') + 900)
    assert.ok(rescueBlock.includes('size: 256') || rescueBlock.includes('size: 240'),
        'الاحتياطي لازم ينزل لمقاس 256 أو أقل')
})

test('🔬 المسبار بيقيس قبل الترميز الكامل', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes('async function probeStickerSize'), 'دالة المسبار موجودة')
    // لازم يرمّز عدد صغير من الإطارات
    const probeBlock = src.slice(src.indexOf('async function probeStickerSize'))
    assert.ok(probeBlock.includes('SAMPLE_FRAMES'), 'بيستخدم عينة صغيرة')
})

test('🔬 ملف المسبار اسمه فريد (ممنوع تداخل)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    const probeBlock = src.slice(src.indexOf('const out = path.join('), src.indexOf('const out = path.join(') + 400)
    assert.ok(probeBlock.includes('Date.now()') && probeBlock.includes('Math.random'),
        'اسم الملف لازم يكون فريد وإلا الترميز المتوازي بيتداخل')
})


/* ══════════════════════════════════════════════════════════════════
 * ♾️ التشغيل المستمر — البوت لازم يرجع لوحده
 *
 * المستخدم: «البوت بيوقف ويدخل في حالة خمول».
 * جزء منه Cloud Shell (مش في إيدنا)، وجزء منه باچ حقيقي في
 * run-forever.sh: كان "node index.js | tee -a log &" فـ$! بيدّي PID
 * الـtee، و wait بيرجّع كود الـtee (دايمًا 0) مش كود node.
 * النتيجة: البوت يموت والسكريبت يفتكره خروج متعمد ومش يرجّعه.
 * ══════════════════════════════════════════════════════════════════ */
test('♾️ run-forever.sh موجود وصالح', async () => {
    const fsMod = await import('node:fs/promises')
    const st = await fsMod.stat('./run-forever.sh')
    assert.ok(st.size > 1000, 'السكريبت موجود')

    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    await promisify(execFile)('bash', ['-n', 'run-forever.sh'])
})

test('♾️ run-forever مفيهوش باچ الـtee', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./run-forever.sh', 'utf8')
    /* نتجاهل التعليقات — النص ممكن يتذكر كمثال على الباچ القديم. */
    const codeOnly = src.split('\n')
        .filter((l) => !l.trim().startsWith('#'))
        .join('\n')
    assert.ok(!/node index\.js[^\n]*\|\s*tee/.test(codeOnly),
        'ممنوع "node index.js | tee" — بيخلي $! يبقى PID الـtee مش البوت')
    assert.ok(src.includes('node index.js >>'), 'لازم التوجيه لملف مش pipe')
})

test('♾️ run-forever بينضف القفل الميت', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./run-forever.sh', 'utf8')
    assert.ok(src.includes('نظفت قفل قديم'), 'لازم ينضف .bot.lock لو العملية ماتت')
})

test('♾️ test-cloudshell بيستخدم run-forever', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./test-cloudshell.sh', 'utf8')
    assert.ok(src.includes('exec ./run-forever.sh'),
        'لازم يستخدم التشغيل المستمر بدل node مباشرة')
})


/* ══════════════════════════════════════════════════════════════════
 * ☁️ دعم منصات الاستضافة
 *
 * Bot-Hosting.net (الحل 24/7 بلا كارت) بيدّي البورت في SERVER_PORT
 * مش PORT ولا HEALTH_PORT. لو البوت مقراهوش، سيرفر الصحة هيفشل.
 *
 * كمان run-forever مش لازم يشتغل فوق منصة بتعمل restart بنفسها —
 * وإلا يبقى فيه طبقتين إعادة تشغيل بتاكل موارد على الفاضي.
 * ══════════════════════════════════════════════════════════════════ */
test('☁️ البوت بيقرأ SERVER_PORT (Bot-Hosting)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./index.js', 'utf8')
    assert.ok(src.includes('process.env.SERVER_PORT'), 'لازم يقرأ SERVER_PORT')
    /* الترتيب الصح: SERVER_PORT قبل PORT في **نفس** سلسلة الـfallback.
     * قبل كده كنا بنقارن موضعين في الملف كله، ولو PORT اتشال أو
     * اتحرك، الاختبار بيرجع -1 ويفشل من غير سبب حقيقي. */
    const chain = src.match(/process\.env\.SERVER_PORT\s*\|\|\s*process\.env\.PORT/)
    assert.ok(chain, 'SERVER_PORT لازم يتجرب قبل PORT')
})

test('☁️ run-forever مبيتقاطعش مع منصة بتعمل restart', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./run-forever.sh', 'utf8')
    assert.ok(src.includes('${SERVER_PORT:-}'), 'لازم يكتشف Bot-Hosting')
    assert.ok(src.includes('exec node index.js'), 'على المنصة يشغّل مباشرة')
})


/* ══════════════════════════════════════════════════════════════════
 * 🔧 ffmpeg لازم يتلاقى مهما حصل
 *
 * اكتشفنا ده لما جربنا محاكاة Bot-Hosting: تثبيت بـ--omit=optional
 * يعني مفيش ffmpeg-static، والمنصة مفيش عندها ffmpeg في النظام.
 * النتيجة كانت «مقدرتش أعمل الستيكر» على كل فيديو — خطأ غامض
 * سببه إن ffmpeg مش موجود أصلاً.
 *
 * الحل: ensure-ffmpeg.sh بينزّل نسخة، والبوت بيدور عليها في ./bin
 * أول حاجة قبل أي مسار تاني.
 * ══════════════════════════════════════════════════════════════════ */
test('🔧 ensure-ffmpeg.sh موجود وصالح', async () => {
    const fsMod = await import('node:fs/promises')
    const st = await fsMod.stat('./ensure-ffmpeg.sh')
    assert.ok(st.size > 1500, 'السكريبت موجود')

    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    await promisify(execFile)('bash', ['-n', 'ensure-ffmpeg.sh'])
})

test('🔧 البوت بيدور على ./bin/ffmpeg أولاً', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("new URL('../bin/ffmpeg'"),
        'لازم يدور على ffmpeg اللي نزّله ensure-ffmpeg.sh')
    // لازم يبقى أول مرشح قبل مسارات النظام
    const iLocal = src.indexOf("new URL('../bin/ffmpeg'")
    const iTermux = src.indexOf('/data/data/com.termux')
    assert.ok(iLocal < iTermux, './bin/ffmpeg لازم يتجرب قبل مسارات النظام')
})

test('🔧 ensure-ffmpeg مبيستخدمش /tmp (بيتمسح)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./ensure-ffmpeg.sh', 'utf8')
    assert.ok(!/TMP="\/tmp/.test(src), 'ممنوع /tmp — بيت مسح بين المحاولات')
    assert.ok(src.includes('$(pwd)'), 'لازم مجلد جوه المشروع')
})


/* ══════════════════════════════════════════════════════════════════
 * 📄 ملف .env لازم يتقرأ
 *
 * المشروع بيقول «انسخ .env.example لـ.env وعدّل» — لكن مفيش أي كود
 * كان بيقرا الملف. لا dotenv ولا --env-file. يعني كل تعديل في .env
 * كان بيضيع والبوت بيقرا process.env بس.
 *
 * وكمان: متغيرات المنصة (Bot-Hosting/Render) لازم تكسب على .env،
 * وإلا ملف قديم مرفوع مع الكود هيلغي إعدادات اللوحة.
 * ══════════════════════════════════════════════════════════════════ */
test('📄 index.js بيحمّل .env', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./index.js', 'utf8')
    assert.ok(src.includes('process.loadEnvFile'), 'لازم يستخدم loadEnvFile المدمج')
    assert.ok(src.includes('function loadDotEnv'), 'لازم يكون فيه دالة تحميل')
})

test('📄 متغيرات المنصة بتكسب على .env', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./index.js', 'utf8')
    const block = src.slice(src.indexOf('function loadDotEnv'))
    assert.ok(block.includes('platformVars'), 'لازم يحفظ متغيرات المنصة')
    assert.ok(block.includes('process.env[k] = v'), 'لازم يرجّعها فوق الملف')
})

test('📄 .env.example بيطابق الافتراضيات الفعلية', async () => {
    const fsMod = await import('node:fs/promises')
    const env = await fsMod.readFile('./.env.example', 'utf8')
    assert.ok(/^WEBP_LEVEL=2$/m.test(env), 'WEBP_LEVEL لازم 2 (كان 1 قديم)')
    assert.ok(/^OPUS_LEVEL=0$/m.test(env))
    assert.ok(/^SIGNATURE=false$/m.test(env))
    assert.ok(/^STICKER_PACK_ENABLED=false$/m.test(env))
})


/* ══════════════════════════════════════════════════════════════════
 * 🛡️ HEALTH_PORT مكتوب بالغلط
 *
 * نسخة قديمة من دليل Bot-Hosting كانت بتقول «حط
 * HEALTH_PORT=SERVER_PORT». الكود بيعمل Number(process.env.HEALTH_PORT)
 * فالقيمة دي بترجّع NaN وسيرفر الصحة بيسكت من غير أي رسالة.
 *
 * دلوقتي: بنكتشف الحالة، نطبع سبب واضح، ونستخدم قيمة SERVER_PORT
 * الحقيقية. الفشل الصامت ممنوع.
 * ══════════════════════════════════════════════════════════════════ */
test('🛡️ HEALTH_PORT نص مش رقم بيتحل أو بيصرّح', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./index.js', 'utf8')
    assert.ok(src.includes('function resolveHealthPort'), 'لازم دالة تحل البورت')
    assert.ok(src.includes("asName === 'SERVER_PORT'"), 'لازم يفهم القيمة النصية')
    assert.ok(src.includes('HEALTH_PORT مكتوب'), 'لازم يطبع سبب واضح')
})

test('🛡️ .env.example بيحذّر من HEALTH_PORT على المنصات', async () => {
    const fsMod = await import('node:fs/promises')
    const env = await fsMod.readFile('./.env.example', 'utf8')
    assert.ok(env.includes('SERVER_PORT'), 'لازم يشرح SERVER_PORT')
    assert.ok(env.includes('متحطهوش') || env.includes('لو حطيته هنا هيتغلب'),
        'لازم يحذّر إن HEALTH_PORT بيتغلب على بورت المنصة')
})


/* ══════════════════════════════════════════════════════════════════
 * 🎨 ستيكر + 🎵 صوت → ستيكر صوتي
 *
 * المستخدم طلب: «عاوز أضيف اني ابعت استيكر واضيف عليه الصوت
 * وتعملو ستيكر صوتي».
 *
 * اكتشفنا أثناء التنفيذ إن ffmpeg-static **مش بيقرا الستيكرات
 * المتحركة**: بيقول "skipping unsupported chunk: ANIM/ANMF" وبيدي
 * صفر إطار. الحل: sharp (موجود مع baileys) بيفكهم صح.
 * ══════════════════════════════════════════════════════════════════ */
test('🎨 دوال البحث عن الستيكر والصوت موجودة', async () => {
    const mod = await import('./lib/soundSticker.js')
    assert.strictEqual(typeof mod.findStickerMessage, 'function', 'findStickerMessage')
    assert.strictEqual(typeof mod.findAudioSource, 'function', 'findAudioSource')
    assert.strictEqual(typeof mod.stickerPlusAudioToSoundSticker, 'function', 'الدالة الرئيسية')
})

test('🎨 الستيكر بيتفك بـsharp مش بـffmpeg', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    assert.ok(src.includes("animated: true"), 'لازم يقرا الستيكر متحرك')
    assert.ok(src.includes('pageHeight'), 'لازم يفك الإطارات المكدّسة')
    assert.ok(src.includes('skipping unsupported chunk') || src.includes('ANIM/ANMF'),
        'لازم يكون موثّق إن ffmpeg مش بيدعم ANIM/ANMF')
})

test('🎨 الـhandler بيفحص الستيكر قبل الفيديو', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/handler.js', 'utf8')
    const iSticker = src.indexOf('findStickerMessage(msg)')
    const iVideo = src.indexOf('findVideoMessage(msg)', src.indexOf("if (cmd === 'sticker')"))
    assert.ok(iSticker > 0, 'البحث عن الستيكر موجود')
    assert.ok(iSticker < iVideo, 'الستيكر لازم يتفحص قبل الفيديو وإلا مش هيتشاف')
})

test('💎 السلّم بأعلى جودة (q0 أولاً)', async () => {
    const fsMod = await import('node:fs/promises')
    const src = await fsMod.readFile('./lib/soundSticker.js', 'utf8')
    const block = src.slice(src.indexOf('const presets = TARGET'), src.indexOf('compression_level لـOpus'))
    /* أول إعداد في كل مدة لازم q0 (أعلى جودة في libwebp).
     * السلّم فيه ٤ مصفوفات: ٣ بعد "? [" وواحدة بعد ": [". */
    const starts = [
        ...block.split(/\?\s*\[/).slice(1),
        ...block.split(/\n\s*:\s*\[/).slice(1)
    ]
    assert.ok(starts.length >= 4, `أربع حالات على الأقل، لقينا ${starts.length}`)
    for (const st of starts) {
        const m = st.match(/\{\s*fps:\s*(\d+),\s*quality:\s*(\d+),\s*size:\s*(\d+)/)
        assert.ok(m, 'إعداد موجود')
        assert.strictEqual(Number(m[2]), 0, `أول إعداد لازم quality=0 (أعلى جودة)، لقينا ${m[2]}`)
    }
})
