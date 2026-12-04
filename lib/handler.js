/**
 * ============================================================
 *  Message handler — منفصل عن الاتصال عشان يتاختبر
 * ============================================================
 */

import { findVideoMessage, videoToSoundSticker, MAX_SECONDS } from './soundSticker.js'
import { sendHello } from './hello.js'

/* ------------------------------------------------------------------ */
/*  النصوص اللي تتبعت على واتساب (عربي — واتساب بيعرضه صح)           */
/* ------------------------------------------------------------------ */

export const MENU_TEXT =
`╭━━━〔 *Sound Sticker Bot* 〕━━━⬣
┃ 🎬 *تحويل فيديو لستيكر صوتي*
┃
┃ *الأوامر:*
┃ {p}hello  — الترحيب والمميزات
┃ {p}ahmed  — تحويل فيديو لستيكر صوتي
┃ {p}ping   — اختبار إن البوت شغال
┃ {p}menu   — القائمة دي
┃
┃ *الطريقة:*
┃ ابعت فيديو فيه صوت واكتب {p}ahmed
┃ في الكابشن، أو ردّ على فيديو واكتبها
┃
┃ ✨ الستيكر بيطلع أنيميشن والصوت
┃    جواه — دوس 🔊 واسمعه
┃
┃ ⏱️ أقصى مدة: {max} ثواني
┃ 🎨 الجودة: 512×512 WebP
╰━━━━━━━━━━━━━━━━━⬣`

export const HELP_TEXT = '👋 اكتب *{p}hello* عشان تشوف كل المميزات وطريقة الاستخدام'

export const COMMANDS = {
    hello: ['hello', 'hi', 'start', 'اهلا', 'أهلا', 'السلام', 'سلام'],
    menu: ['menu', 'help', 'اوامر', 'أوامر', 'مساعدة'],
    sticker: ['ahmed', 'sticker', 'sound', 'ستيكر', 'استيكر'],
    ping: ['ping', 'test', 'اختبار']
}

function render(template, prefix, extra = {}) {
    return template
        .replaceAll('{p}', prefix)
        .replaceAll('{max}', String(extra.max ?? MAX_SECONDS))
}

/**
 * استخراج النص من أي نوع رسالة.
 * مهم جدًا: بيفكّ deviceSentMessage (رسايلك من نفس الموبايل بتيجي ملفوفة).
 */
export function extractText(messageContent) {
    if (!messageContent) return ''

    let c = messageContent

    // فك اللفّات المتكررة (deviceSentMessage / ephemeral / viewOnce ...)
    for (let i = 0; i < 5; i++) {
        if (!c) break
        const inner =
            c.deviceSentMessage?.message ||
            c.ephemeralMessage?.message ||
            c.viewOnceMessage?.message ||
            c.viewOnceMessageV2?.message ||
            c.documentWithCaptionMessage?.message ||
            c.editedMessage?.message
        if (!inner) break
        c = inner
    }

    return (
        c.conversation ||
        c.extendedTextMessage?.text ||
        c.imageMessage?.caption ||
        c.videoMessage?.caption ||
        c.documentMessage?.caption ||
        ''
    )
}

/** بيشوف هل الرسالة دي جاية من شات البوت نفسه (self-chat) */
export function isSelfChat(jid, botJid) {
    if (!jid || !botJid) return false
    const clean = (j) => String(j).split('@')[0].split(':')[0]
    return jid.endsWith('@s.whatsapp.net') && clean(jid) === clean(botJid)
}

/**
 * المعالج الرئيسي.
 * @param {object} ctx
 * @param {object} ctx.sock        socket
 * @param {object} ctx.msg         WAMessage
 * @param {string} ctx.prefix
 * @param {string} ctx.botJid      jid البوت
 * @param {Set}    ctx.seenUsers
 * @param {Function} ctx.persistSeen
 * @param {Function} [ctx.log]
 */
export async function handleMessage({ sock, msg, prefix = '/', botJid, seenUsers, persistSeen, log = () => { } }) {
    if (!msg?.message) return { handled: false, reason: 'no-message' }

    const jid = msg.key?.remoteJid
    if (!jid) return { handled: false, reason: 'no-jid' }
    if (jid === 'status@broadcast') return { handled: false, reason: 'status' }

    const fromMe = Boolean(msg.key.fromMe)
    const selfChat = isSelfChat(jid, botJid)

    // ❗️ الأساس: بنرفض بس الرسايل اللي البوت نفسه بعتها في شاتات تانية.
    //    رسايل شات نفسك (self-chat) لازم تتقبل عشان البوت يشتغل.
    if (fromMe && !selfChat) {
        return { handled: false, reason: 'own-message-other-chat' }
    }

    const text = extractText(msg.message)
    const trimmed = text.trim()

    if (!trimmed) {
        log(`📭 رسالة من غير نص (${Object.keys(msg.message).join(',')})`)
        return { handled: false, reason: 'no-text' }
    }

    log(`📨 ${selfChat ? '[self]' : ''}${trimmed.slice(0, 60)}`)

    if (!trimmed.startsWith(prefix)) {
        return { handled: false, reason: 'no-prefix' }
    }

    const body = trimmed.slice(prefix.length).trim()
    const cmd = (body.split(/\s+/)[0] || '').toLowerCase()
    const senderId = msg.key.participant || jid

    /* ---------------- /ping ---------------- */
    if (COMMANDS.ping.includes(cmd)) {
        const up = Math.floor(process.uptime())
        const h = Math.floor(up / 3600)
        const m = Math.floor((up % 3600) / 60)
        const s = up % 60
        await sock.sendMessage(jid, {
            text: `🏓 *pong!*\n\n✅ البوت شغال\n⏱️ مدة التشغيل: ${h}س ${m}د ${s}ث`
        }, { quoted: msg })
        return { handled: true, command: 'ping' }
    }

    /* ---------------- /hello ---------------- */
    if (COMMANDS.hello.includes(cmd)) {
        seenUsers?.add(senderId); persistSeen?.()
        await sendHello(sock, jid, msg, prefix)
        return { handled: true, command: 'hello' }
    }

    /* ---------------- أول مرة (ترحيب تلقائي) ---------------- */
    // بنرحّب بس لو الرسالة مش أمر — عشان مانبعتش رسالتين مع بعض
    const isAnyCommand = Object.values(COMMANDS).some(list => list.includes(cmd))
    if (seenUsers && !seenUsers.has(senderId)) {
        seenUsers.add(senderId); persistSeen?.()
        if (!isAnyCommand && !jid.endsWith('@g.us')) {
            await sendHello(sock, jid, null, prefix).catch(() => { })
        }
    }

    /* ---------------- /menu ---------------- */
    if (COMMANDS.menu.includes(cmd)) {
        await sock.sendMessage(jid, { text: render(MENU_TEXT, prefix) }, { quoted: msg })
        return { handled: true, command: 'menu' }
    }

    /* ---------------- /ahmed ---------------- */
    if (COMMANDS.sticker.includes(cmd)) {
        const found = findVideoMessage(msg)
        if (!found) {
            await sock.sendMessage(jid, { text: render(HELP_TEXT, prefix) }, { quoted: msg })
            return { handled: true, command: 'ahmed', sticker: false, reason: 'no-video' }
        }

        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })
        try {
            await videoToSoundSticker(sock, jid, found.message, msg, console)
            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => { })
            return { handled: true, command: 'ahmed', sticker: true }
        } catch (err) {
            const reason = String(err?.message || err).slice(0, 220)
            await sock.sendMessage(jid, { text: `❌ مقدرتش أعمل الستيكر:\n${reason}` }, { quoted: msg }).catch(() => { })
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => { })
            return { handled: true, command: 'ahmed', sticker: false, reason }
        }
    }

    return { handled: false, reason: 'unknown-command' }
}
