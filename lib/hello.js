/**
 * ============================================================
 *  أمر /hello — رسالة الترحيب
 * ============================================================
 *  بيعرض: الصورة الشخصية + ترحيب + المميزات + طريقة الاستخدام
 *  + التوقيع "صنع بواسطة ahmed 😎"
 *
 *  الصورة:  assets/hello.jpg
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const IMAGE_PATH = path.join(__dirname, '..', 'assets', 'hello.jpg')

/* ------------------------------------------------------------------ */
/*  نص الترحيب                                                         */
/* ------------------------------------------------------------------ */

export function buildHelloText(prefix = '/') {
    return `╭──────────────────────────────╮
│   👋 *أهلاً بيك في Sound Bot!*   
╰──────────────────────────────╯

🎬 *بوت الستيكرات الصوتية*
بيحوّل أي فيديو فيه صوت لستيكر أنيميشن
الصوت جواه — دوس 🔊 واسمعه!

━━━━━━━━━━━━━━━━━━━━

✨ *المميزات:*
┃ 🎵 ستيكر صوتي أصلي (Native)
┃ 🖼️ جودة 512×512 WebP أنيميشن
┃ ⚡️ تحويل سريع — 5 ثواني بس
┃ 🔒 آمن — مفيش تخزين لملفاتك
┃ 🇪🇬 عربي بالكامل

━━━━━━━━━━━━━━━━━━━━

📖 *إزاي تستخدمه:*

1️⃣ ابعت أو ردّ على *فيديو فيه صوت*
2️⃣ اكتب  ${prefix}ahmed  (في الكابشن أو في شات)
3️⃣ استنى ⏳ ثواني
4️⃣ هيوصلك الستيكر ✅
5️⃣ دوس على الستيكر ← 🔊 ← اسمع! 🎧

━━━━━━━━━━━━━━━━━━━━

🛠️ *أوامر تانية:*
┃ ${prefix}hello  — الرسالة دي
┃ ${prefix}menu   — قائمة الأوامر

━━━━━━━━━━━━━━━━━━━━

⏱️ أقصى مدة: *10 ثواني*
📦 أقصى حجم: *50MB*

╭──────────────────────────────╮
│  ⚡️ صنع بواسطة  *ahmed* 😎
╰──────────────────────────────╯`
}

/** نسخة نصية مختصرة لو الصورة مش موجودة */
export function buildHelloFallback(prefix = '/') {
    return `${buildHelloText(prefix)}

_(الصورة مش موجودة على السيرفر)_`
}

/* ------------------------------------------------------------------ */
/*  إرسال الترحيب                                                      */
/* ------------------------------------------------------------------ */

/**
 * بيبعت رسالة الترحيب مع الصورة.
 * لو الصورة مش موجودة، بيبعت النص لوحده.
 */
export async function sendHello(sock, jid, quotedMsg, prefix = '/') {
    const text = buildHelloText(prefix)

    // يحاول يبعت مع الصورة
    if (fs.existsSync(IMAGE_PATH)) {
        try {
            const imageBuffer = fs.readFileSync(IMAGE_PATH)
            await sock.sendMessage(
                jid,
                {
                    image: imageBuffer,
                    caption: text,
                    mimetype: 'image/jpeg'
                },
                quotedMsg ? { quoted: quotedMsg } : {}
            )
            return
        } catch (err) {
            // لو الصورة فشلت لأي سبب، كمّل بالنص
            console.error('[HELLO] image send failed, falling back to text:', err?.message)
        }
    }

    await sock.sendMessage(
        jid,
        { text: buildHelloFallback(prefix) },
        quotedMsg ? { quoted: quotedMsg } : {}
    )
}
