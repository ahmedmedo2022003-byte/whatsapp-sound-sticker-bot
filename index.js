/**
 * ================================================================
 *  WhatsApp Sound Sticker Bot
 * ================================================================
 *  Terminal UI is ENGLISH on purpose — Termux has no RTL support,
 *  so Arabic looks broken in the console. All WhatsApp messages
 *  stay in Arabic (WhatsApp renders them correctly).
 *
 *  Usage:
 *    npm start                          -> interactive menu
 *    npm start -- 201012345678          -> pairing code directly
 *    PHONE_NUMBER=201012345678 npm start
 *
 *  Commands:  /hello   /menu   /ahmed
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
/*  Config                                                            */
/* ------------------------------------------------------------------ */

const PREFIX = process.env.PREFIX || '/'
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'session')
const PAIRING_FILE = path.join(__dirname, 'pairing-code.txt')

// Phone number in international format, digits only (e.g. 201012345678)
const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/[^0-9]/g, '')
const CLI_PHONE = (process.argv[2] || '').replace(/[^0-9]/g, '')

const STICKER_COMMANDS = new Set(['ahmed', 'sticker', 'sound', 'ستيكر', 'استيكر'])
const HELLO_COMMANDS = new Set(['hello', 'hi', 'start', 'اهلا', 'أهلا', 'السلام', 'سلام'])
const MENU_COMMANDS = new Set(['menu', 'help', 'اوامر', 'أوامر', 'مساعدة'])

/* ------------------------------------------------------------------ */
/*  WhatsApp-side messages (Arabic is fine here)                      */
/* ------------------------------------------------------------------ */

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

const HELP_TEXT = `👋 اكتب *${PREFIX}hello* عشان تشوف كل المميزات وطريقة الاستخدام`

/* ------------------------------------------------------------------ */
/*  Seen users (first-time auto welcome)                              */
/* ------------------------------------------------------------------ */

const SEEN_FILE = path.join(__dirname, 'seen-users.json')
let seenUsers = new Set()
try {
    if (fs.existsSync(SEEN_FILE)) seenUsers = new Set(JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')))
} catch { seenUsers = new Set() }
function persistSeen() {
    try { fs.writeFileSync(SEEN_FILE, JSON.stringify([...seenUsers])) } catch { }
}

/* ------------------------------------------------------------------ */
/*  Logger                                                            */
/* ------------------------------------------------------------------ */

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' }).child({ module: 'main' })

/* ------------------------------------------------------------------ */
/*  Terminal helpers (English only)                                   */
/* ------------------------------------------------------------------ */

const line = '='.repeat(50)

function banner(text) {
    console.log(`\n${line}\n  ${text}\n${line}`)
}

function ask(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        rl.question(question, (answer) => {
            rl.close()
            resolve((answer || '').trim())
        })
    })
}

async function askPairingMethod() {
    console.log(`
${line}
  HOW DO YOU WANT TO LINK THE BOT?
${line}
  1) Pairing code  - run on THIS phone (Termux)
  2) QR code       - run on a PC / server, scan with phone
${line}`)

    const choice = await ask('Choose 1 or 2: ')

    if (choice === '2') return ''

    console.log(`
${line}
  Enter your WhatsApp number in international format
  Example: 201012345678   (country code first, no +, no 00)
${line}`)

    const phone = await ask('Phone number: ')
    const digits = (phone || '').replace(/[^0-9]/g, '')

    if (digits.length < 8) {
        console.log('\n[!] That number looks too short. Falling back to QR mode.\n')
        return ''
    }
    return digits
}

function printPairingCode(code) {
    const pretty = code?.match(/.{1,4}/g)?.join('-') || code

    // Save for later reference
    try { fs.writeFileSync(PAIRING_FILE, String(pretty)) } catch { }

    console.log(`
${'#'.repeat(50)}
#
#     PAIRING CODE:   ${pretty}
#
${'#'.repeat(50)}

  On THIS phone:
    1. Open WhatsApp
    2. Settings  >  Linked Devices
    3. Tap  "Link a device"
    4. Tap  "Link with phone number instead"
    5. Type:   ${pretty}

  ${line}
  - The code expires after a few minutes.
  - Only the NEWEST code works. If a new one appears below,
    use that one instead.
  - Keep this window open while linking.
  ${line}
`)
}

/* ------------------------------------------------------------------ */
/*  Connection                                                        */
/* ------------------------------------------------------------------ */

let wasConnected = false
let pairingAttempts = 0

async function start(phoneArg) {
    fs.mkdirSync(SESSION_DIR, { recursive: true })

    const phone = (phoneArg || '').replace(/[^0-9]/g, '')
    const usePairing = Boolean(phone)

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)
    const { version } = await fetchLatestBaileysVersion()

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false
    })

    sock.ev.on('creds.update', saveCreds)

    let pairingRequested = false
    let qrShown = false

    const requestPairing = async () => {
        if (pairingRequested) return
        pairingRequested = true
        pairingAttempts++

        try {
            // Give the websocket a moment to settle before asking for a code
            await new Promise((r) => setTimeout(r, 2000))
            const code = await sock.requestPairingCode(phone)
            printPairingCode(code)
        } catch (err) {
            console.log(`\n[!] Could not request a pairing code: ${err?.message || err}`)
            console.log('    Retrying with a fresh code in a moment...\n')
        }
    }

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        /* ---------- QR ---------- */
        if (qr) {
            if (usePairing) {
                await requestPairing()
            } else if (!qrShown) {
                qrShown = true
                console.log('\nScan this QR with WhatsApp > Linked Devices > Link a device:\n')
                qrcode.generate(qr, { small: true })
                console.log('\n(If the QR keeps refreshing, restart and choose option 1 for a pairing code.)\n')
            }
        }

        /* ---------- Open ---------- */
        if (connection === 'open') {
            wasConnected = true
            pairingAttempts = 0
            try { fs.rmSync(PAIRING_FILE, { force: true }) } catch { }

            const me = sock.user?.id ? jidNormalizedUser(sock.user.id) : 'unknown'
            console.log(`
${line}
  CONNECTED OK
${line}
  Number : ${me}
  Command: ${PREFIX}ahmed   (reply to a video with sound)

  Try:  /hello   /menu   /ahmed
${line}
`)
            if (process.env.NOTIFY_SELF === 'true' && me !== 'unknown') {
                sock.sendMessage(me, {
                    text: `✅ بوت الستيكرات الصوتية شغّال!\n\nابعت فيديو فيه صوت واكتب ${PREFIX}ahmed في الكابشن 🎬🔊`
                }).catch(() => { })
            }
        }

        /* ---------- Close ---------- */
        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const loggedOut = statusCode === DisconnectReason.loggedOut

            if (loggedOut) {
                console.log(`\n[!] This device was unlinked from WhatsApp.`)
                console.log(`    Delete the session folder and run again:\n      rm -rf session && npm start\n`)
                process.exit(1)
            }

            if (!wasConnected && usePairing) {
                // Pairing never completed -> old code is now invalid
                console.log(`\n[!] Pairing did not complete (status ${statusCode}).`)
                if (pairingAttempts >= 3) {
                    console.log('    Several attempts failed. Most common causes:')
                    console.log('      - Wrong phone number format (use 20XXXXXXXXXX, no + or 0)')
                    console.log('      - Too many linked devices (max 4) - remove one in WhatsApp')
                    console.log('      - The code expired before it was entered\n')
                }
                console.log('    Requesting a NEW pairing code in 5 seconds...')
                console.log('    >>> Only the NEWEST code on screen is valid. <<<\n')
                setTimeout(() => start(phone), 5000)
                return
            }

            console.log(`\n[!] Connection closed (status ${statusCode}). Reconnecting in 3s...`)
            setTimeout(() => start(phone), 3000)
        }
    })

    /* -------------------------------------------------------------- */
    /*  Messages                                                      */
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
/*  Message handler                                                   */
/* ------------------------------------------------------------------ */

async function handleMessage(sock, msg) {
    if (!msg?.message || msg.key.fromMe) return

    const jid = msg.key.remoteJid
    if (!jid || jid === 'status@broadcast') return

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

    /* ---- /hello ---- */
    if (HELLO_COMMANDS.has(command)) {
        seenUsers.add(senderId)
        persistSeen()
        await sendHello(sock, jid, msg, PREFIX)
        return
    }

    /* ---- first-time auto welcome (DMs only) ---- */
    if (!seenUsers.has(senderId)) {
        seenUsers.add(senderId)
        persistSeen()
        if (!jid.endsWith('@g.us')) {
            await sendHello(sock, jid, null, PREFIX).catch(() => { })
        } else {
            await sock.sendMessage(jid, { text: HELP_TEXT }, { quoted: msg }).catch(() => { })
        }
    }

    /* ---- /menu ---- */
    if (MENU_COMMANDS.has(command)) {
        await sock.sendMessage(jid, { text: MENU_TEXT }, { quoted: msg })
        return
    }

    /* ---- /ahmed -> sound sticker ---- */
    if (STICKER_COMMANDS.has(command)) {
        const found = findVideoMessage(msg)
        if (!found) {
            await sock.sendMessage(jid, { text: HELP_TEXT }, { quoted: msg })
            return
        }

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
/*  Boot                                                              */
/* ------------------------------------------------------------------ */

console.log(`
${line}
  WhatsApp Sound Sticker Bot  v1.2.0
${line}
  Commands : /hello   /menu   /ahmed
  Note     : Terminal is English only (Termux has no RTL).
             WhatsApp messages are still in Arabic.
${line}`)

process.on('uncaughtException', (e) => logger.error({ e }, 'uncaughtException'))
process.on('unhandledRejection', (e) => logger.error({ e }, 'unhandledRejection'))

/* FFmpeg check */
try {
    await assertFfmpeg()
    console.log(`\n[OK] FFmpeg ready: ${FFMPEG_BIN}`)
} catch {
    console.log(`
${line}
  WARNING: FFmpeg not found!
${line}
  The bot will connect, but /ahmed cannot make stickers.

  On Termux run:   pkg install ffmpeg
  On Linux run:    sudo apt install ffmpeg

  Then start the bot again.
${line}`)
}

const hasSession = fs.existsSync(SESSION_DIR) && fs.readdirSync(SESSION_DIR).length > 0

if (hasSession) {
    start()
} else if (CLI_PHONE) {
    start(CLI_PHONE)
} else if (PHONE_NUMBER) {
    start(PHONE_NUMBER)
} else {
    const phone = await askPairingMethod()
    start(phone || undefined)
}
