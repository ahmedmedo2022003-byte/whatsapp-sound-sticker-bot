/**
 * ================================================================
 *  WhatsApp Sound Sticker Bot
 *  ------------------------------------------------
 *  بوت واتساب بيحوّل الفيديوهات لستيكرات صوتية أصلية
 *  (الستيكر نفسه فيه الصوت — المستقبِل بيدوس 🔊 ويسمع)
 *
 *  الأمر الأساسي:  /ahmed
 *  - ابعت فيديو فيه صوت واكتب /ahmed في الكابشن
 *  - أو ردّ على فيديو فيه صوت واكتب /ahmed
 *
 *  التشغيل:  npm start
 *  الربط:    - QR (لو شغال على جهاز تاني)
 *            - أو كود ربط 8 أرقام (لو شغال على نفس الموبايل)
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
import readline from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findVideoMessage, videoToSoundSticker, MAX_SECONDS, assertFfmpeg, FFMPEG_BIN } from './lib/soundSticker.js'
import { sendHello } from './lib/hello.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/* ------------------------------------------------------------------ */
/*  الإعدادات                                                          */
/* ------------------------------------------------------------------ */

const PREFIX = process.env.PREFIX || '/'
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'session')

// رقم الواتساب اللي هيتشغل عليه البوت (بصيغة دولية بدون + مثال: 201234567890)
// لو حطيته، البوت هيطلب كود ربط تلقائيًا بدل الـQR
const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/[^0-9]/g, '')

// أوامر إنشاء الستيكر الصوتي
// المستخدمين اللي شافوا الترحيب (بيتحفظ على القرص)
const SEEN_FILE = path.join(SESSION_DIR, '..', 'seen-users.json')
let seenUsers = new Set()
try {
    if (fs.existsSync(SEEN_FILE)) {
        seenUsers = new Set(JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')))
    }
} catch { seenUsers = new Set() }
function persistSeen() {
    try { fs.writeFileSync(SEEN_FILE, JSON.stringify([...seenUsers])) } catch { }
}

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
┃ *الأوامر:*
┃ ${PREFIX}hello  — الترحيب والمميزات
┃ ${PREFIX}ahmed  — تحويل فيديو لستيكر صوتي
┃ ${PREFIX}menu   — القائمة دي
┃
┃ *الطريقة:*
┃ ابعت فيديو فيه صوت واكتب ${PREFIX}ahmed
┃ في الكابشن، أو ردّ على فيديو واكتبها
┃
┃ ✨ الستيكر بيطلع أنيميشن والصوت
┃    جواه — دوس 🔊 واسمعه
┃
┃ ⏱️ أقصى مدة: ${MAX_SECONDS} ثواني
┃ 🎨 الجودة: 512×512 WebP
╰━━━━━━━━━━━━━━━━━⬣`

const HELP_TEXT =
`👋 اكتب *${PREFIX}hello* عشان تشوف كل المميزات وطريقة الاستخدام`

/* ------------------------------------------------------------------ */
/*  Logger                                                             */
/* ------------------------------------------------------------------ */

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' }).child({ module: 'main' })

/* ------------------------------------------------------------------ */
/*  Pairing helper — لو مفيش رقم، نسأل المستخدم                   */
/* ------------------------------------------------------------------ */

function askPhoneNumber() {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        console.log(`
╭──────────────────────────────────────────────╮
│  🔗 ربط البوت بواتساب                        │
├──────────────────────────────────────────────┤
│  1) QR   — لو بتشغّل على جهاز تاني           │
│  2) كود  — لو بتشغّل على نفس الموبايل        │
╰──────────────────────────────────────────────╯
`)
        rl.question('اكتب اختيارك (1 = QR، 2 = كود ربط): ', (choice) => {
            if (String(choice).trim() === '2') {
                rl.question('\n📱 اكتب رقم الواتساب بالصيغة الدولية (بدون + أو 00)\nمثال: 201012345678\n> ', (num) => {
                    rl.close()
                    resolve((num || '').replace(/[^0-9]/g, ''))
                })
            } else {
                rl.close()
                resolve('')
            }
        })
    })
}

/* ------------------------------------------------------------------ */
/*  Connection                                                         */
/* ------------------------------------------------------------------ */

async function start(phoneOverride) {
    fs.mkdirSync(SESSION_DIR, { recursive: true })

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)
    const { version } = await fetchLatestBaileysVersion()

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        markOnlineOnConnect: false, // عشان تفضل تستقبل إشعارات على تليفونك
        syncFullHistory: false,
        generateHighQualityLinkPreview: false
    })

    sock.ev.on('creds.update', saveCreds)

    let pairingRequested = false
    let qrShown = false

    const requestPairing = async (phone) => {
        if (pairingRequested || !phone) return
        pairingRequested = true
        try {
            await new Promise((r) => setTimeout(r, 1500)) // نفسح فرصة للاتصال
            const code = await sock.requestPairingCode(phone)
            const pretty = code?.match(/.{1,4}/g)?.join('-') || code
            console.log(`
╔══════════════════════════════════════════════════╗
║  🔑 كود الربط بتاعك:  ${pretty}
╠══════════════════════════════════════════════════╣
║  الخطوات في واتساب:                              ║
║                                                  ║
║  1) افتح واتساب على نفس الموبايل                 ║
║  2) الإعدادات (⚙️) > الأجهزة المرتبطة            ║
║  3) دوس "ربط جهاز"                               ║
║  4) اختار "الربط برقم الهاتف"                    ║
║  5) اكتب الكود اللي فوق 👆                       ║
║                                                  ║
║  ⏳ الكود صالح لدقايق قليلة — لو انتهى،          ║
║     اقفل البوت وشغّله تاني عشان يجيب كود جديد   ║
╚══════════════════════════════════════════════════╝
`)
        } catch (err) {
            console.log(`\n⚠️ مش قادر أطلب كود ربط: ${err?.message || err}`)
            console.log('   جرّب تشغّل تاني، أو استخدم QR لو بتشغل على جهاز تاني.')
        }
    }

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (qr) {
            if (PHONE_NUMBER || phoneOverride) {
                // في رقم → كود ربط، من غير QR
                await requestPairing(PHONE_NUMBER || phoneOverride)
            } else if (!qrShown) {
                qrShown = true
                console.log('\n📱 امسح الـQR ده من واتساب > الإعدادات > الأجهزة المرتبطة > ربط جهاز:\n')
                qrcode.generate(qr, { small: true })
                console.log('\n⏳ (لو الـQR بيتبدل بسرعة، شغّل البوت تاني واختار "كود ربط" بدل الـQR)\n')
            }
        }

        if (connection === 'open') {
            const me = sock.user?.id ? jidNormalizedUser(sock.user.id) : '?'
            console.log(`
╔════════════════════════════════════════╗
║  ✅ البوت اتوصّل واشتغل!              ║
╚════════════════════════════════════════╝
   الرقم: ${me}
   الأمر: ${PREFIX}ahmed

   📹 ابعت فيديو فيه صوت واكتب ${PREFIX}ahmed في الكابشن
   ↳ أو ردّ على فيديو واكتب ${PREFIX}ahmed
`)
            if (process.env.NOTIFY_SELF === 'true' && me !== '?') {
                sock.sendMessage(me, {
                    text: `✅ بوت الستيكرات الصوتية شغّال!\n\nابعت فيديو فيه صوت واكتب ${PREFIX}ahmed في الكابشن 🎬🔊`
                }).catch(() => { })
            }
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const loggedOut = statusCode === DisconnectReason.loggedOut
            if (loggedOut) {
                console.log('\n❌ تم تسجيل الخروج من الجهاز ده.')
                console.log('   امسح مجلد session/ وامسح QR أو اطلب كود ربط من جديد.')
                process.exit(1)
            }
            // 401/428 = فشل الاقتران → مش هنلف في حلقة
            const fatal = statusCode === 401 || statusCode === 428
            console.log(`\n⚠️ الاتصال اتقطع (${statusCode}) — بحاول أرجع تاني...`)
            if (fatal) {
                console.log('   لو فضل يفشل: امسح مجلد session/ وشغّل البوت تاني.')
            }
            setTimeout(() => start(phoneOverride), 3000)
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

    // استخراج النص (رسالة عادية أو كابشن ميديا)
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
    if (!trimmed.startsWith(PREFIX)) return

    const body = trimmed.slice(PREFIX.length).trim()
    const command = body.split(/\s+/)[0]?.toLowerCase()

    const senderId = msg.key.participant || msg.key.remoteJid

    /* ---------------- /hello → الترحيب ---------------- */
    if (['hello', 'hi', 'start', 'اهلا', 'أهلا', 'السلام', 'سلام'].includes(command)) {
        seenUsers.add(senderId)
        persistSeen()
        await sendHello(sock, jid, msg, PREFIX)
        return
    }

    /* ---------------- ترحيب تلقائي لأول مرة ---------------- */
    if (!seenUsers.has(senderId)) {
        seenUsers.add(senderId)
        persistSeen()
        // بس في الشات الفردي — عشان ميزعجش الجروبات
        if (!jid.endsWith('@g.us')) {
            await sendHello(sock, jid, null, PREFIX).catch(() => { })
        } else {
            await sock.sendMessage(jid, { text: HELP_TEXT }, { quoted: msg }).catch(() => { })
        }
    }

    /* ---------------- قائمة / مساعدة ---------------- */
    if (['menu', 'help', 'اوامر', 'أوامر', 'مساعدة'].includes(command)) {
        await sock.sendMessage(jid, { text: MENU_TEXT }, { quoted: msg })
        return
    }

    /* ---------------- /ahmed → ستيكر صوتي ---------------- */
    if (STICKER_COMMANDS.has(command)) {
        const found = findVideoMessage(msg)

        if (!found) {
            await sock.sendMessage(jid, { text: HELP_TEXT }, { quoted: msg })
            return
        }

        // ⏳ إن البوت شغال على الطلب
        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })

        try {
            await videoToSoundSticker(sock, jid, found.message, msg, logger)
            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => { })
        } catch (err) {
            const reason = String(err?.message || err).slice(0, 220)
            logger.error({ err }, 'sound sticker failed')
            await sock.sendMessage(jid, { text: `❌ مقدرتش أعمل الستيكر:\n${reason}` }, { quoted: msg }).catch(() => { })
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => { })
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Boot                                                               */
/* ------------------------------------------------------------------ */

console.log(`
╔══════════════════════════════════════╗
║   🎬 WhatsApp Sound Sticker Bot      ║
║   الأمر: ${PREFIX}ahmed                      ║
╚══════════════════════════════════════╝
`)

process.on('uncaughtException', (e) => logger.error({ e }, 'uncaughtException'))
process.on('unhandledRejection', (e) => logger.error({ e }, 'unhandledRejection'))

/* ---------------- فحص FFmpeg عند الإقلاع ---------------- */
try {
    await assertFfmpeg()
    console.log(`🎬 FFmpeg جاهز: ${FFMPEG_BIN}\n`)
} catch (e) {
    console.log(`
╔══════════════════════════════════════════════════╗
║  ⚠️  تحذير: FFmpeg مش متسطّب!                     ║
╚══════════════════════════════════════════════════╝
   البوت هيشتغل، بس أمر /ahmed مش هيقدر يعمل ستيكر.

   📱 على Termux اكتب:
      pkg install ffmpeg

   💻 على اللينكس/أوبونتو:
      sudo apt install ffmpeg

   وبعدين شغّل البوت تاني.
`)
}

// لو مجلد الجلسة فيه session موجودة → اتصل على طول
const hasSession = fs.existsSync(SESSION_DIR) && fs.readdirSync(SESSION_DIR).length > 0

if (hasSession) {
    start()
} else if (PHONE_NUMBER) {
    start(PHONE_NUMBER)
} else {
    // أول تشغيل ومن غير رقم → نسأله
    const phone = await askPhoneNumber()
    start(phone || undefined)
}
