/**
 * ================================================================
 *  WhatsApp Sound Sticker Bot  v3.3.2
 * ================================================================
 *  Terminal UI is ENGLISH on purpose — Termux has no RTL support,
 *  so Arabic looks broken in the console. All WhatsApp messages
 *  stay in Arabic (WhatsApp renders them correctly).
 *
 *  Usage:
 *    npm start                          -> interactive menu
 *    node index.js 201012345678         -> pairing code directly
 *    PHONE_NUMBER=201012345678 npm start
 *
 *  Commands:  /hello /menu /make /exam /exams /remind /groups /ping
 *  Test:      npm test                 -> offline handler tests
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
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { assertFfmpeg, FFMPEG_BIN, getEncoderStats } from './lib/soundSticker.js'
import http from 'node:http'
import { handleMessage as routeMessage } from './lib/handler.js'
import { ReminderStore, startReminderScheduler } from './lib/reminders.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/* ══════════════════════════════════════════════════════════════════
 * 📄 تحميل .env — كان ناقص تمامًا
 *
 * المشكلة اللي اكتُشفت: المشروع بيوثّق .env.example ويقول
 * «انسخه لـ.env وعدّل»، لكن مفيش أي كود بيقرا الملف ده. لا dotenv
 * ولا --env-file. يعني أي حد يعدّل .env كان بيعدّله على الفاضي —
 * البوت بيقرا process.env بس.
 *
 * إصلاح خفيف: Node 20.12+ فيه process.loadEnvFile مدمج، فمش
 * محتاجين مكتبة إضافية وزنها 15KB.
 *
 * ⚠️ الأهم: متغيرات البيئة الحقيقية بتكسب دايمًا. على Bot-Hosting
 * وRender وغيرهم بتحط القيم في لوحة المنصة، ولازم مايتلغوش من
 * ملف .env قديم مرفوع مع الكود.
 *
 * process.loadEnvFile بتحط القيم في process.env فعلًا وتغلب أي
 * قيمة موجودة — فبنلف حولها: بنحفظ اللي موجود، نشيله، نحمّل
 * الملف، وبعدين نرجّع الأصلي فوقه.
 * ══════════════════════════════════════════════════════════════════ */
function loadDotEnv() {
    const envPath = path.join(__dirname, '.env')
    try {
        if (!fs.existsSync(envPath)) return null
    } catch { return null }

    if (typeof process.loadEnvFile !== 'function') return null

    try {
        // نحفظ متغيرات المنصة الحقيقية
        const platformVars = {}
        for (const key of Object.keys(process.env)) {
            platformVars[key] = process.env[key]
        }

        process.loadEnvFile(envPath)

        // نرجّع متغيرات المنصة فوق أي حاجة في الملف
        const fromFile = Object.keys(process.env).filter((k) => !(k in platformVars))
        for (const [k, v] of Object.entries(platformVars)) {
            process.env[k] = v
        }

        return { loaded: fromFile.length, path: envPath }
    } catch (e) {
        console.warn(`[env] ⚠️  مش قادر أقرا .env: ${e?.message}`)
        return null
    }
}

const dotEnvInfo = loadDotEnv()

/* ------------------------------------------------------------------ */
/*  Config                                                            */
/* ------------------------------------------------------------------ */

/* ⚠️ مهم جداً: مش بنستخدم process.env.PREFIX
 * لأن Termux بيستخدم متغير اسمه PREFIX وبيخليه
 * "/data/data/com.termux/files/usr" — فالبوت كان بيستنى
 * المسار ده قبل كل أمر وميردش خالص.
 */
const PREFIX = process.env.BOT_PREFIX || '/'
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'session')
const PAIRING_FILE = path.join(__dirname, 'pairing-code.txt')
const DEBUG = process.env.DEBUG === 'true'

const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/[^0-9]/g, '')
const CLI_PHONE = (process.argv[2] || '').replace(/[^0-9]/g, '')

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
/*  📋 جروبات واتساب (للتفعيل بالاسم)                                  */
/* ------------------------------------------------------------------ */
/*
 * المستخدم: «أبعت اسم الجروب اللي عاوز التذكير يشتغل فيه».
 *
 * واتساب مش بيديك أسماء الجروبات غير لما تسأل. البوت بيجيبهم مرة
 * وبيحدّثهم كل ١٠ دقايق (مش كل رسالة — عشان ميبطأش).
 */
let groupCache = []
let groupCacheAt = 0
const GROUP_CACHE_TTL_MS = 10 * 60_000

async function refreshGroupCache(sock, force = false) {
    if (!sock) return groupCache
    const age = Date.now() - groupCacheAt
    if (!force && groupCache.length && age < GROUP_CACHE_TTL_MS) return groupCache

    try {
        const map = await sock.groupFetchAllParticipating()
        const list = []
        for (const [id, meta] of Object.entries(map || {})) {
            if (!meta) continue
            const name = meta.subject || meta.name
            if (id && name) list.push({ id, name })
        }
        groupCache = list
        groupCacheAt = Date.now()
        console.log(`[groups] 📋 ${list.length} جروب`)
        return groupCache
    } catch (err) {
        console.warn(`[groups] ⚠️ مش قادر أجيب الجروبات: ${err?.message || err}`)
        return groupCache
    }
}

/* ------------------------------------------------------------------ */
/*  📅 التذكيرات                                                       */
/* ------------------------------------------------------------------ */
/*
 * المخزن في data/reminders.json — على القرص الدائم.
 * ⚠️ مهم: المجلد لازم يبقى موجود في المشروع وله صلاحية كتابة.
 */
const REMINDER_FILE = path.join(__dirname, 'data', 'reminders.json')
const reminders = new ReminderStore(REMINDER_FILE, console)

/* ------------------------------------------------------------------ */
/*  Logger                                                            */
/* ------------------------------------------------------------------ */

// Logs are always visible so you can SEE that messages arrive
const logger = pino({
    level: process.env.LOG_LEVEL || 'info'
}).child({ module: 'bot' })

function log(msg) {
    console.log(`[${new Date().toLocaleTimeString('en-GB')}] ${msg}`)
}

/* ------------------------------------------------------------------ */
/*  Terminal helpers (English only)                                   */
/* ------------------------------------------------------------------ */

const line = '='.repeat(52)

function ask(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
        rl.question(question, (answer) => { rl.close(); resolve((answer || '').trim()) })
    })
}

async function askPairingMethod() {
    console.log(`
${line}
  HOW DO YOU WANT TO LINK THE BOT?
${line}
  1) Pairing code  - run on THIS phone (Termux)  [recommended]
  2) QR code       - run on a PC / server, scan with phone
${line}`)

    const choice = await ask('Choose 1 or 2: ')
    if (choice === '2') return ''

    console.log(`
${line}
  Enter your WhatsApp number, international format
  Example for Egypt: 201012345678  (no +, no 00, no leading 0)
${line}`)

    const phone = (await ask('Phone number: ') || '').replace(/[^0-9]/g, '')
    if (phone.length < 8) {
        console.log('\n[!] Number too short - falling back to QR mode.\n')
        return ''
    }
    return phone
}

function printPairingCode(code) {
    const pretty = code?.match(/.{1,4}/g)?.join('-') || code
    try { fs.writeFileSync(PAIRING_FILE, String(pretty)) } catch { }

    console.log(`
${'#'.repeat(52)}
#
#        PAIRING CODE:   ${pretty}
#
${'#'.repeat(52)}

  On THIS phone, right now:
    1. Open WhatsApp
    2. Settings > Linked Devices
    3. Tap "Link a device"
    4. Tap "Link with phone number instead"
    5. Type:   ${pretty}

  IMPORTANT:
    - Use ONLY the newest code shown on this screen.
    - Old codes are cancelled the moment a new one appears.
    - Code expires in a few minutes.
`)
}

/* ------------------------------------------------------------------ */
/*  Connection                                                        */
/* ------------------------------------------------------------------ */

let wasConnected = false
let pairingAttempts = 0
let reconnectTimer = null
let conflictCount = 0

async function start(phoneArg) {
    fs.mkdirSync(SESSION_DIR, { recursive: true })

    /* 📅 تحميل المواعيد المحفوظة — لازم قبل استقبال أي رسالة،
     * وإلا أول /exam هيلاقي المخزن فاضي ويضيع اللي قبلها. */
    await reminders.load()
    const _nExams = reminders.listExams().length
    const _nGroups = reminders.listGroups().length
    if (_nExams || _nGroups) {
        console.log(`[reminders] 📂 اتحمّل: ${_nExams} موعد · ${_nGroups} جروب`)
    }

    const phone = (phoneArg || '').replace(/[^0-9]/g, '')
    const usePairing = Boolean(phone)

    const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)
    const { version } = await fetchLatestBaileysVersion()

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: process.env.WA_LOG_LEVEL || 'silent' }),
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
            await new Promise((r) => setTimeout(r, 2500))
            const code = await sock.requestPairingCode(phone)
            printPairingCode(code)
        } catch (err) {
            console.log(`\n[!] Could not request pairing code: ${err?.message || err}`)
            console.log('    Will retry with a fresh code automatically.\n')
        }
    }

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        /* -------- QR -------- */
        if (qr) {
            if (usePairing) {
                await requestPairing()
            } else if (!qrShown) {
                qrShown = true
                console.log('\nScan this QR  (WhatsApp > Linked Devices > Link a device):\n')
                qrcode.generate(qr, { small: true })
                console.log('\n(If it keeps refreshing, restart and pick option 1 for a pairing code.)\n')
            }
        }

        /* -------- OPEN -------- */
        if (connection === 'open') {
            wasConnected = true
            pairingAttempts = 0
            try { fs.rmSync(PAIRING_FILE, { force: true }) } catch { }

            const rawId = sock.user?.id || ''
            const me = rawId ? jidNormalizedUser(rawId) : 'unknown'

            console.log(`
${line}
  ✅ CONNECTED
${line}
  Number : ${me}
  Prefix : ${PREFIX}
  Commands: ${PREFIX}hello  ${PREFIX}menu  ${PREFIX}make  ${PREFIX}exam  ${PREFIX}exams  ${PREFIX}remind  ${PREFIX}groups  ${PREFIX}ping

  💡 To test: send  ${PREFIX}ping  in WhatsApp.
     In your OWN chat ("Message yourself") it works too.
${line}
`)

            conflictCount = 0   // اتصال ناجح = صفر عداد الصراع

            if (process.env.NOTIFY_SELF === 'true' && me !== 'unknown') {
                sock.sendMessage(me, {
                    text: `✅ البوت اشتغل!\n\nجرّب:\n/hello\n/menu\n/ping\n\nوبعدين ابعت فيديو فيه صوت واكتب /ahmed`
                }).catch(() => { })
            }
        }

        /* -------- CLOSE -------- */
        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const loggedOut = statusCode === DisconnectReason.loggedOut

            if (loggedOut) {
                console.log(`
${line}
  [!] DEVICE UNLINKED
${line}
  WhatsApp removed this device. You need to link it again.

  Copy ONLY the command below (do NOT copy the "Run:" prefix):

      rm -rf session && npm start

${line}
`)
                process.exit(1)
            }

            if (!wasConnected && usePairing) {
                console.log(`\n[!] Pairing not complete (status ${statusCode}).`)
                if (pairingAttempts >= 3) {
                    console.log('    Common causes:')
                    console.log('      • Wrong number format (use 20XXXXXXXXXX, no + or 0)')
                    console.log('      • Already 4 linked devices - remove one in WhatsApp')
                    console.log('      • Code expired before it was typed\n')
                }
                console.log('    New pairing code in 5s...  >>> ONLY THE NEWEST CODE WORKS <<<\n')
                clearTimeout(reconnectTimer)
                reconnectTimer = setTimeout(() => start(phone), 5000)
                return
            }

            /* ══════════════════════════════════════════════════════
             * 🔴 440 = «تم استبدال الرابط» (conflict/replaced)
             *
             * ده بيحصل لما نفس رقم واتساب يتصل من مكانين بنفس الـsession.
             * أشهر سبب: نسختين من البوت شغالين (واحدة في Termux
             * وواحدة في Cloud Shell) — كل واحدة بتطرد التانية.
             *
             * الإصلاح: نستنى مدة أطول (مش 3 ثواني) عشان نكسر دورة
             * الطرد المتواصلة، ونوضح للمستخدم السبب.
             * ══════════════════════════════════════════════════════ */
            const isReplaced = statusCode === 440 || statusCode === 401

            if (isReplaced) {
                conflictCount++
                const waitMs = Math.min(30_000, 5_000 * conflictCount)
                console.log(`
${line}
  🔴 CONNECTION CONFLICT (status ${statusCode})
${line}
  WhatsApp says another client is using the SAME session.

  Most likely: the bot is running in TWO places at once
  (e.g. Termux on your phone AND Cloud Shell).

  ⚠️  Only ONE instance can run at a time. Stop the other one.

  Retrying in ${Math.round(waitMs / 1000)}s (attempt ${conflictCount})...
${line}
`)
                clearTimeout(reconnectTimer)
                reconnectTimer = setTimeout(() => start(phone), waitMs)
                return
            }

            console.log(`\n[!] Connection closed (status ${statusCode}). Reconnecting in 3s...`)
            clearTimeout(reconnectTimer)
            reconnectTimer = setTimeout(() => start(phone), 3000)
        }
    })

    /* -------------------------------------------------------------- */
    /*  Messages                                                      */
    /* -------------------------------------------------------------- */

    let msgCount = 0

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        for (const msg of messages) {
            msgCount++

            if (DEBUG) {
                const keys = Object.keys(msg.message || {})
                log(`📥 #${msgCount} type=${type} fromMe=${msg.key.fromMe} jid=${msg.key.remoteJid} keys=[${keys.join(',')}]`)
            }

            // 'notify' = رسالة جديدة، 'append' = مزامنة قديمة
            if (type !== 'notify' && !DEBUG) continue

            try {
                const result = await routeMessage({
                    sock,
                    msg,
                    prefix: PREFIX,
                    botJid: sock.user?.id,
                    seenUsers,
                    persistSeen,
                    reminders,
                    getGroups: () => refreshGroupCache(sock),
                    log: DEBUG ? log : () => { }
                })

                if (result?.handled) {
                    log(`✅ ${PREFIX}${result.command} → done${result.sticker ? ' (sticker sent)' : ''}`)
                } else if (DEBUG) {
                    log(`⏭️  ignored: ${result?.reason}`)
                }
            } catch (err) {
                logger.error(err, 'handler error')
                log(`❌ handler error: ${err?.message || err}`)
            }
        }
    })

    /* ------------------------------------------------------------------ */
    /*  📅 مجدول التذكيرات                                                 */
    /* ------------------------------------------------------------------ */
    /*
     * بيبدأ أول ما الاتصال يفتح — قبل كده sendMessage هيفشل.
     * ⚠️ لو الـsocket اتقفل ورجع، الـsock نفسه بيتغير في بعض نسخ
     * Baileys، فبنمرر دالة بتاخد الـsock الحالي بدل ما نمسكه هنا.
     */
    let reminderScheduler = null

    function ensureReminderScheduler(activeSock) {
        if (reminderScheduler) return reminderScheduler
        reminderScheduler = startReminderScheduler({
            store: reminders,
            logger: console,
            send: async (targetJid, text) => {
                await activeSock.sendMessage(targetJid, { text })
            }
        })
        const n = reminders.listExams().length
        const g = reminders.listGroups().length
        console.log(`[reminders] ⏰ اشتغل — ${n} موعد · ${g} جروب مفعّل`)
        return reminderScheduler
    }

    sock.ev.on('connection.update', ({ connection }) => {
        if (connection === 'open') {
            isConnected = true
            log('🎧 Listening for messages...')
            ensureReminderScheduler(sock)
            // نجيب أسماء الجروبات في الخلفية (مش بنستنى)
            refreshGroupCache(sock, true).catch(() => { })
        } else if (connection === 'close') {
            isConnected = false
            // ⚠️ مش بنوقف المجدول — بيفضل شغال وبيحاول، وأول ما
            // الـconnection يرجع الإرسال يشتغل تاني.
        }
    })

    return sock
}

/* ------------------------------------------------------------------ */
/*  Health check server (for servers / Docker / uptime monitors)       */
/* ------------------------------------------------------------------ */
/*
 * بيشتغل تلقائياً لو HEALTH_PORT محدد (أو لو SELF_PING_URL موجود).
 * المدخلات:  GET /health  →  { ok, uptime, connected, encoder }
 *
 * مفيد لو رفعته على سيرفر: أي منصة (Railway/Render/Fly/VPS) بتقدر
 * تتابع إن البوت شغال، والـload balancer يعرف إذا كان حي.
 */
/* ⚠️ كل منصة بتسمي البورت بحاجة:
 *   Railway       → PORT          (تلقائي، إجباري)
 *   Render        → PORT          (تلقائي)
 *   Bot-Hosting   → SERVER_PORT   (تلقائي — ده اللي كشفه الدليل)
 *   Fly           → HEALTH_PORT   (إحنا اللي بنحدده في fly.toml)
 *   VPS / Termux  → HEALTH_PORT
 *
 * لو مفيش ولا واحد مفيش سيرفر صحة — البوت نفسه شغال عادي.
 * يعني غياب البورت مش مشكلة، مجرد ميزة إضافية بتختفي.
 */
/* 🛡️ حماية: لو حد كتب HEALTH_PORT=SERVER_PORT حرفيًا (زي ما دليل
 * قديم كان بيقول)، Number() بترجّع NaN وسيرفر الصحة بيسكت خالص.
 * بنكتشف الحالة دي ونطبع سبب واضح بدل الفشل الصامت.
 */
function resolveHealthPort() {
    const raw = process.env.HEALTH_PORT
    const platform = process.env.SERVER_PORT || process.env.PORT || ''

    // HEALTH_PORT مكتوب بنص مش رقم؟
    if (raw && !/^\d+$/.test(String(raw).trim())) {
        const asName = String(raw).trim()

        // الحالة الشائعة: HEALTH_PORT=SERVER_PORT
        if (asName === 'SERVER_PORT' || asName === 'PORT') {
            const val = Number(process.env[asName]) || 0
            console.warn(
                `[health] ⚠️  HEALTH_PORT مكتوب "${asName}" — مش رقم. ` +
                `استخدمنا قيمته: ${val || 'مفيش'}`
            )
            return val
        }

        console.warn(
            `[health] ⚠️  HEALTH_PORT="${raw}" مش رقم — سيرفر الصحة مش هيشتغل`
        )
        return 0
    }

    return Number(raw || platform) || 0
}

const HEALTH_PORT = resolveHealthPort()
let healthServer = null
let isConnected = false

/* ══════════════════════════════════════════════════════════════════
 * 🔄 Keep-Alive — بيحمي السيرفر من السحب
 *
 * بعض المنصات المجانية (Oracle Cloud بالذات) بتسحب السيرفر لو شافته
 * "فاضي" 7 أيام: CPU أقل من 20% + شبكة أقل من 20% + رام أقل من 20%.
 * بوت واتساب ممكن يقعد ساعات مفيش رسايل — فيبان فاضي.
 *
 * الحل: ping على نفسنا كل KEEP_ALIVE_SEC ثانية + شغل حقيقي بسيط.
 * ده بيرفع الشبكة والـCPU فوق العتبة وبيمنع السحب.
 *
 * الاستخدام:  KEEP_ALIVE_SEC=300
 * ══════════════════════════════════════════════════════════════════ */
const KEEP_ALIVE_SEC = Number(process.env.KEEP_ALIVE_SEC) || 0
let keepAliveTimer = null

function startKeepAlive() {
    if (!KEEP_ALIVE_SEC || keepAliveTimer) return
    const every = Math.max(60, KEEP_ALIVE_SEC) * 1000

    keepAliveTimer = setInterval(() => {
        const t0 = Date.now()
        // ping داخلي — بيرفع الشبكة والـCPU فوق عتبة السحب
        const req = http.request({
            host: '127.0.0.1',
            port: HEALTH_PORT,
            path: '/health',
            method: 'GET',
            timeout: 10_000
        }, (res) => { res.resume() })
        req.on('error', () => { })
        req.on('timeout', () => req.destroy())
        req.end()

        // لو SELF_PING_URL محدد، بينج عليه كمان (بيخلي المنصة تشوف
        // ترافيك خارجي حقيقي — أقوى في منع السحب)
        const ext = process.env.SELF_PING_URL
        if (ext) {
            const u = new URL(ext)
            const r2 = http.request({
                host: u.hostname,
                port: u.port || (u.protocol === 'https:' ? 443 : 80),
                path: u.pathname + u.search,
                method: 'GET',
                timeout: 10_000
            }, (res) => { res.resume() })
            r2.on('error', () => { })
            r2.on('timeout', () => r2.destroy())
            r2.end()
        }

        console.log(`[keepalive] 🔄 ping ${Date.now() - t0}ms`)
    }, every)

    keepAliveTimer.unref?.()
    console.log(`[keepalive] 🔄 كل ${KEEP_ALIVE_SEC}s${process.env.SELF_PING_URL ? ' + خارجي' : ''}`)
}

function startHealthServer() {
    if (healthServer) return healthServer
    healthServer = http.createServer((req, res) => {
        if (req.url === '/health' || req.url === '/') {
            const body = JSON.stringify({
                ok: isConnected,
                bot: 'whatsapp-sound-sticker-bot',
                version: '3.3.2',
                uptime: Math.floor(process.uptime()),
                connected: isConnected,
                pid: process.pid,
                memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
                encoder: getEncoderStats(),
                time: new Date().toISOString()
            }, null, 2)
            res.writeHead(isConnected ? 200 : 503, {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store'
            })
            res.end(body)
            return
        }
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
    })
    healthServer.listen(HEALTH_PORT, '0.0.0.0', () => {
        console.log(`[health] ❤️  http://0.0.0.0:${HEALTH_PORT}/health`)
        startKeepAlive()
    })
    healthServer.on('error', (e) => {
        console.warn(`[health] مش قادر يفتح البورت ${HEALTH_PORT}: ${e?.message}`)
    })
    return healthServer
}

/* ------------------------------------------------------------------ */
/*  Boot                                                              */
/* ------------------------------------------------------------------ */

console.log(`
${line}
  🎬 WhatsApp Sound Sticker Bot  v3.3.2
${line}
  Commands : ${PREFIX}hello  ${PREFIX}menu  ${PREFIX}make  ${PREFIX}exam  ${PREFIX}exams  ${PREFIX}remind  ${PREFIX}groups  ${PREFIX}ping
  Debug    : DEBUG=true npm start   (shows every incoming message)
${line}`)

process.on('uncaughtException', (e) => logger.error(e, 'uncaughtException'))
process.on('unhandledRejection', (e) => logger.error(e, 'unhandledRejection'))

/* ══════════════════════════════════════════════════════════════════
 * 🚨 كاشف النسخة المكررة — بيمنع مشكلة 440 من أصلها
 *
 * لو شغّلت البوت مرتين (Termux + Cloud Shell، أو نسختين على نفس
 * الجهاز) الاتنين بيتخانقوا على نفس الـsession وواتساب بيطردهم
 * واحد ورا التاني للأبد.
 *
 * الحل: ملف قفل (lock) بيتكتب فيه PID العملية. لو النسخة الجديدة
 * لقت قفل شغال، بترفض تشتغل وبتقول للمستخدم يوقف التانية.
 * ══════════════════════════════════════════════════════════════════ */
const LOCK_FILE = path.join(SESSION_DIR, '..', '.bot.lock')

function readLock() {
    try {
        const txt = fs.readFileSync(LOCK_FILE, 'utf8').trim()
        return txt ? Number(txt) : null
    } catch { return null }
}

function isAlive(pid) {
    if (!pid) return false
    try { process.kill(pid, 0); return true } catch { return false }
}

function acquireLock() {
    const holder = readLock()
    if (holder && holder !== process.pid && isAlive(holder)) {
        console.log(`
${line}
  🚨 البوت شغّال بالفعل في عملية تانية (PID ${holder})
${line}
  لو شغّلت نسختين بنفس الـsession، واتساب هيطردهم الاتنين
  كل شوية (status 440) — البوت مش هيشتغل خالص.

  أوقف النسخة التانية الأول:
    • Termux       : اضغط Ctrl+C في التيرمينال
    • Cloud Shell  : اضغط Ctrl+C أو اقفل التاب

  أو لو متأكد إنها مش شغالة فعلاً:
    rm -f ${LOCK_FILE}
${line}
`)
        process.exit(1)
    }
    try { fs.writeFileSync(LOCK_FILE, String(process.pid)) } catch { }
}

function releaseLock() {
    try {
        if (readLock() === process.pid) fs.unlinkSync(LOCK_FILE)
    } catch { }
}

acquireLock()
process.on('exit', releaseLock)
process.on('SIGINT', () => { releaseLock(); process.exit(0) })
process.on('SIGTERM', () => { releaseLock(); process.exit(0) })

/* ══════════════════════════════════════════════════════════════════
 * 🔍 تشخيص الأداء — بيطبع مواصفات الآلة عند البداية
 *
 * رفع البوت على جهاز بطيء = ستيكرات بطيئة. السطور دي بتخليك
 * تعرف السبب فورًا بدل التخمين.
 *
 * ⚠️ الفاصلة المنقوطة قبل الـIIFE إجبارية. من غيرها السطر اللي
 * قبلها (process.on(...)) بيتفسّر كأنه الدالة اللي بتتنادى،
 * والنتيجة: "process.on(...) is not a function".
 * ══════════════════════════════════════════════════════════════════ */
;(function printMachineInfo() {
    try {
        const cpus = os.cpus()
        const cores = cpus.length
        const ramGB = (os.totalmem() / 1024 / 1024 / 1024).toFixed(1)
        const model = (cpus[0]?.model || 'unknown').replace(/\s+/g, ' ').slice(0, 48)

        let verdict = '🟢 كويس'
        if (cores <= 1) verdict = '🔴 نواة واحدة — بطيء جدًا'
        else if (cores === 2 && Number(ramGB) < 2) verdict = '🟡 نواتين + رام قليلة — متوسط'
        else if (cores >= 4) verdict = '🟢 ممتاز'

        console.log(`
${line}
  🖥️  الجهاز: ${cores} نواة · ${ramGB}GB رام
      ${model}
      الأداء: ${verdict}
${line}`)
    } catch { }
})()

/* ══════════════════════════════════════════════════════════════════
 * 📄 من فين جت الإعدادات؟ — بيبان عند الإقلاع
 *
 * عشان تعرف بسرعة لو .env مش مقروء أو لو متغيرات المنصة غلبت.
 * ده اللي كان بيخلي «عدّلت .env ومفيش حاجة اتغيرت» يحصل من غير سبب واضح.
 * ══════════════════════════════════════════════════════════════════ */
;(function printEnvSource() {
    try {
        const source = dotEnvInfo
            ? `.env (${dotEnvInfo.loaded} متغير) + متغيرات المنصة`
            : 'متغيرات المنصة فقط (مفيش .env)'

        const show = (k, d = '—') => `${k}=${process.env[k] ?? d}`
        console.log(`
${line}
  📄 الإعدادات: ${source}
      ${show('WEBP_LEVEL', '2')} · ${show('OPUS_LEVEL', '0')} · ${show('SIGNATURE', 'false')}
      ${show('PHONE_NUMBER')} · ${show('STICKER_PACK_ENABLED', 'false')}
${line}`)
    } catch { }
})()

/* FFmpeg check */
try {
    await assertFfmpeg()
    console.log(`\n[OK] FFmpeg ready: ${FFMPEG_BIN}`)
} catch {
    console.log(`
${line}
  ⚠️  WARNING: FFmpeg not found
${line}
  The bot will connect, but ${PREFIX}make cannot create stickers.

  Termux : pkg install ffmpeg
  Linux  : sudo apt install ffmpeg

  Then start the bot again.
${line}`)
}

/* Health check (اختياري — لو HEALTH_PORT محدد) */
if (HEALTH_PORT > 0) {
    startHealthServer()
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
