/**
 * ================================================================
 *  WhatsApp Sound Sticker Bot
 *  ------------------------------------------------
 *  بوت واتساب بيحوّل الفيديوهات لستيكرات صوتية أصلية
 *  (الستيكر نفسه فيه الصوت — المستقبِل بيدوس 🔊 ويسمع)
 *
 *  الأمر الأساسي:  /ahmed
 *  - ردّ على فيديو فيه صوت واكتب /ahmed
 *
 *  التشغيل:  npm start
 *  أول مرة: هيطلع QR — امسحه من واتساب > الأجهزة المرتبطة
 * ================================================================
 */

import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    Browsers,
    jidNormalizedUser
} from 'baileys'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findVideoMessage, videoToSoundSticker, MAX_SECONDS } from './lib/soundSticker.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/* ------------------------------------------------------------------ */
/*  الإعدادات                                                          */
/* ------------------------------------------------------------------ */

const PREFIX = process.env.PREFIX || '/'
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'session')

// أوامر إنشاء الستيكر الصوتي
const STICKER_COMMANDS = new Set([
    'ahmed',
    'sticker',
    'sound',
    'ستيكر',
    'استيكر'
])

const MENU_TEXT = 
`╭━━━〔 *Sound Sticker Bot* 〕━━━⬣
┃ 🎬 *تحويل فيديو لستيكر صوتي*
┃
┃ *الأمر:*
┃ ${PREFIX}ahmed
┃
┃ *الطريقة:*
┃ 1️⃣ ردّ على فيديو فيه صوت
┃ 2️⃣ واكتب ${PREFIX}ahmed
┃
┃ ✨ الستيكر بيطلع أنيميشن والصوت
┃    جواه — دوس 🔊 واسمعه
┃
┃ ⏱️ أقصى مدة: ${MAX_SECONDS} ثواني
┃ 🎨 جودة: ${MAX_SECONDS > 10 ? 'ممتازة' : 'عالية'} — 512×512
╰━━━━━━━━━━━━━━━━━⬣`

const HELP_TEXT =
`👋 أهلاً! أنا بوت الستيكرات الصوتية.

ابعت أو ردّ على *فيديو فيه صوت* واكتب:
*${PREFIX}ahmed*

وهعملّك ستيكر أنيميشن الصوت جواه 🔊`

/* ------------------------------------------------------------------ */
/*  Logger                                                             */
/* ------------------------------------------------------------------ */

const logger = pino({
    level: process.env.LOG_LEVEL || 'warn',
    transport: process.env.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined
}).child({ module: 'main' })

/* ------------------------------------------------------------------ */
/*  Connection                                                         */
/* ------------------------------------------------------------------ */

async function start() {
    fs.mkdirSync(SESSION_DIR, { recursive: true })

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)
    const { version } = await fetchLatestBaileysVersion()

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        // markOnlineOnConnect: false عشان تفضل تستقبل إشعارات على تليفونك
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false
    })

    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
        if (qr) {
            console.log('\n📱 امسح الـQR ده من واتساب > الإعدادات > الأجهزة المرتبطة > ربط جهاز:\n')
            qrcode.generate(qr, { small: true })
        }

        if (connection === 'open') {
            const me = sock.user?.id ? jidNormalizedUser(sock.user.id) : '?'
            console.log(`\n✅ البوت اتوصّل بنجاح — ${me}`)
            console.log(`   اكتب ${PREFIX}ahmed بعد ردّك على فيديو فيه صوت 🎬🔊\n`)

            // رسالة للرقم نفسه عشان تتأكد إن كل حاجة تمام
            if (process.env.NOTIFY_SELF === 'true' && me !== '?') {
                sock.sendMessage(me, { text: '✅ بوت الستيكرات الصوتية شغّال!\n\nردّ على فيديو فيه صوت واكتب ' + `${PREFIX}ahmed` })
                    .catch(() => { })
            }
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const loggedOut = statusCode === DisconnectReason.loggedOut
            if (loggedOut) {
                console.log('\n❌ تم تسجيل الخروج. امسح مجلد session/ وامسح QR من جديد.')
                process.exit(1)
            }
            console.log(`\n⚠️ الاتصال اتقطع (${statusCode}) — بحاول أرجع تاني...`)
            setTimeout(start, 3000)
        }
    })

    /* -------------------------------------------------------------- */
    /*  Message handling                                              */
    /* -------------------------------------------------------------- */

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return

        for (const msg of messages) {
            try {
                await handleMessage(sock, msg)
            } catch (err) {
                logger.error({ err }, 'unhandled message error')
            }
        }
    })

    return sock
}

/* ------------------------------------------------------------------ */
/*  Message handler                                                    */
/* ------------------------------------------------------------------ */

async function handleMessage(sock, msg) {
    if (!msg?.message || msg.key.fromMe) return

    const jid = msg.key.remoteJid
    if (!jid || jid === 'status@broadcast') return

    // استخراج النص (رسالة عادية، مع caption، أو أزرار...)
    const content = msg.message
    const text =
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ''

    const trimmed = text.trim()
    if (!trimmed) return

    // لازم يبدأ بالبريفكس (/ أو أي بريفكس تحدده)
    if (!trimmed.startsWith(PREFIX)) return

    const body = trimmed.slice(PREFIX.length).trim()
    const command = body.split(/\s+/)[0]?.toLowerCase()

    /* ---------------- Help / Menu ---------------- */
    if (['menu', 'help', 'اوامر', 'أوامر', 'مساعدة'].includes(command)) {
        await sock.sendMessage(jid, { text: MENU_TEXT }, { quoted: msg })
        return
    }

    /* ---------------- /ahmed → sound sticker ---------------- */
    if (STICKER_COMMANDS.has(command)) {
        const found = findVideoMessage(msg)

        if (!found) {
            await sock.sendMessage(jid, { text: HELP_TEXT }, { quoted: msg })
            return
        }

        // رد فعل سريع إن البوت شغال على الطلب
        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })

        try {
            await videoToSoundSticker(sock, jid, found.message, msg, logger)
            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => { })
        } catch (err) {
            const reason = String(err?.message || err).slice(0, 220)
            logger.error({ err }, 'sound sticker failed')
            await sock.sendMessage(
                jid,
                { text: `❌ مقدرتش أعمل الستيكر:\n${reason}` },
                { quoted: msg }
            ).catch(() => { })
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => { })
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Boot                                                               */
/* ------------------------------------------------------------------ */

console.log(`
╔══════════════════════════════════╗
║   🎬 WhatsApp Sound Sticker Bot  ║
║   الأمر: ${PREFIX}ahmed                  ║
╚══════════════════════════════════╝
`)

process.on('uncaughtException', (e) => logger.error({ e }, 'uncaughtException'))
process.on('unhandledRejection', (e) => logger.error({ e }, 'unhandledRejection'))

start()
