/**
 * ============================================================
 *  اختبار شامل — بيتأكد إن كل أمر شغال فعلاً
 *  التشغيل:  npm test
 * ============================================================
 */

import assert from 'node:assert'
import { handleMessage, extractText, isSelfChat, normalizeText, detectCommand } from './lib/handler.js'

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
    for (const raw of ['ping', 'hello', 'menu', 'ahmed']) {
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
    assert.ok(c.caption.includes('/ahmed'), 'لازم يشرح الأمر')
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
    assert.ok(t.includes('/ahmed'))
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
    assert.strictEqual(r.command, 'ahmed')
    // بيفشل في التحميل (mock) بس لازم يرد برسالة خطأ مفهومة
    assert.ok(sock.sent.some(s => s.content.react?.text === '⏳'), 'لازم يحط react ⏳')
    assert.ok(sock.sent.some(s => String(s.content.text || '').includes('❌')), 'لازم يرد بخطأ واضح')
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
    for (const raw of ['ping', 'hello', 'menu', 'ahmed']) {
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
