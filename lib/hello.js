/**
 * ============================================================
 *  أمر /hello — رسالة الترحيب
 * ============================================================
 *  بيعرض: الصورة + ترحيب باسم المستخدم + المميزات
 *  + طريقة الاستخدام + التوقيع "صنع بواسطة ahmed 😎"
 *
 *  الصورة:  assets/hello.jpg
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const IMAGE_PATH = path.join(__dirname, '..', 'assets', 'hello.jpg')

/* ------------------------------------------------------------------ */
/*  اسم المستخدم                                                       */
/* ------------------------------------------------------------------ */

/**
 * بيجيب اسم المستخدم من الرسالة أو من الكونتاكتس.
 * بيرجع اسم قصير مناسب للعرض، أو null لو مش لاقي.
 */
export function resolveUserName(msg, contacts = new Map()) {
    try {
        // 1) pushName = الاسم اللي المستخدم حاططه في واتساب (الأفضل)
        const push = msg?.pushName
        if (push && String(push).trim()) return String(push).trim().split(/\s+/)[0]

        // 2) من الكونتاكتس
        const id = msg?.key?.participant || msg?.key?.remoteJid || ''
        const clean = String(id).split('@')[0].split(':')[0]
        for (const [jid, contact] of contacts) {
            const cClean = String(jid).split('@')[0].split(':')[0]
            if (cClean === clean) {
                const n = contact?.name || contact?.notify || contact?.verifiedName
                if (n) return String(n).trim().split(/\s+/)[0]
            }
        }
    } catch { /* تجاهل */ }
    return null
}

/* ------------------------------------------------------------------ */
/*  نص الترحيب                                                         */
/* ------------------------------------------------------------------ */

export function buildHelloText(prefix = '/', userName = null, maxSeconds = 10,
    beforeMinutes = Number(process.env.REMIND_BEFORE_MINUTES ?? 30)) {
    const helloLine = userName
        ? `أهلاً يا *${userName}* في البوت الخاص بـ *ahmed* 🔥`
        : `أهلاً بيك في البوت الخاص بـ *ahmed* 🔥`

    return `╭──────────────────────────────╮
│   👋 *${userName ? 'أهلاً يا ' + userName + '!' : 'أهلاً بيك!'}*
╰──────────────────────────────╯

${helloLine}

🎬 *بوت الستيكرات الصوتية*
بيحوّل أي فيديو فيه صوت لستيكر أنيميشن
الصوت جواه — دوس 🔊 واسمعه!

━━━━━━━━━━━━━━━━━━━━

✨ *المميزات:*
┃ 🎵 ستيكر صوتي أصلي (Native)
┃ 🔲 خلفية *شفافة* زي ستيكر واتساب
┃ 🔁 الحركة بتلف *٣ مرات* والصوت معاها
┃ 🎨 ستيكر + صوت = ستيكر صوتي جديد
┃ 📅 تذكير بمواعيد الامتحانات
┃ 🖼️ جودة 512×512 WebP أنيميشن
┃ ⚡️ تحويل سريع — ثواني بس
┃ 🔒 آمن — مفيش تخزين لملفاتك
┃ 🇪🇬 عربي بالكامل

━━━━━━━━━━━━━━━━━━━━

📖 *إزاي تستخدمه:*

*أ) من فيديو:*
1️⃣ ابعت أو ردّ على *فيديو فيه صوت*
2️⃣ اكتب  ${prefix}make

*ب) من ستيكر + صوت:*
1️⃣ ردّ على أي *ستيكر* (ثابت أو متحرك)
2️⃣ وابعت *صوت* مع  ${prefix}make

3️⃣ استنى ⏳ ثواني
4️⃣ هيوصلك الستيكر ✅
5️⃣ دوس على الستيكر ← 🔊 ← اسمع! 🎧

━━━━━━━━━━━━━━━━━━━━

📅 *التذكيرات:*

1️⃣ في الجروب اكتب  ${prefix}remind
2️⃣ ضيف موعد: ${prefix}exam رياضيات 10/12 9 الصبح
3️⃣ هفكّرك قبلها بـ*${beforeMinutes} دقيقة*
   وفي الميعاد نفسه 🔔

💬 واسأل براحتك: «علينا امتحان النهارده؟»
   وهرد عليك باللي عندك — أو أقرب موعد

━━━━━━━━━━━━━━━━━━━━

🛠️ *كل الأوامر:*
┃ ${prefix}hello   — الرسالة دي
┃ ${prefix}menu    — قائمة الأوامر
┃ ${prefix}ping    — اختبار إن البوت شغال
┃ ${prefix}make    — ستيكر صوتي
┃ ${prefix}exam    — تضيف موعد امتحان
┃ ${prefix}exams   — كل مواعيدك
┃ ${prefix}remind  — تفعّل التذكيرات هنا

💡 الأوامر بتشتغل من غير سلاش كمان
   (اكتب  hello  أو  make  لوحدها)

━━━━━━━━━━━━━━━━━━━━

⏱️ أقصى مدة: *${maxSeconds} ثواني*
📦 أقصى حجم: *50MB*

╭──────────────────────────────╮
│  ⚡️ صنع بواسطة  *ahmed* 😎
╰──────────────────────────────╯`
}

/** نسخة نصية مختصرة لو الصورة مش موجودة */
export function buildHelloFallback(prefix = '/', userName = null, maxSeconds = 10) {
    return `${buildHelloText(prefix, userName, maxSeconds)}

_(الصورة مش موجودة على السيرفر)_`
}

/* ------------------------------------------------------------------ */
/*  إرسال الترحيب                                                      */
/* ------------------------------------------------------------------ */

/**
 * بيبعت رسالة الترحيب مع الصورة.
 * @param {object} sock
 * @param {string} jid
 * @param {object|null} quotedMsg
 * @param {string} prefix
 * @param {object} [opts]  { userName, maxSeconds }
 */
export async function sendHello(sock, jid, quotedMsg, prefix = '/', opts = {}) {
    // نجيب اسم المستخدم من الرسالة لو مش متحدد
    const userName = opts.userName !== undefined
        ? opts.userName
        : resolveUserName(quotedMsg)

    const maxSeconds = opts.maxSeconds || 10
    const text = buildHelloText(prefix, userName, maxSeconds)

    // يحاول يبعت مع الصورة
    if (fs.existsSync(IMAGE_PATH)) {
        try {
            const imageBuffer = fs.readFileSync(IMAGE_PATH)
            await sock.sendMessage(
                jid,
                { image: imageBuffer, caption: text, mimetype: 'image/jpeg' },
                quotedMsg ? { quoted: quotedMsg } : {}
            )
            return { sent: true, withImage: true, userName }
        } catch (err) {
            console.error('[HELLO] image send failed, falling back to text:', err?.message)
        }
    }

    await sock.sendMessage(
        jid,
        { text: buildHelloFallback(prefix, userName, maxSeconds) },
        quotedMsg ? { quoted: quotedMsg } : {}
    )
    return { sent: true, withImage: false, userName }
}
