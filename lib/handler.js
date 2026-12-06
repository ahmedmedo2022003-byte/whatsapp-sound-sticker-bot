/**
 * ============================================================
 *  Message handler — منفصل عن الاتصال عشان يتاختبر
 * ============================================================
 */

import {
    findVideoMessage, videoToSoundSticker, isQueueError, MAX_SECONDS,
    findStickerMessage, findAudioSource, stickerPlusAudioToSoundSticker
} from './soundSticker.js'
import { sendHello } from './hello.js'
import {
    parseExamInput, detectExamQuestion, buildExamAnswer, buildExamList,
    planReminders, formatDateAr, formatTimeAr, relativeDayAr, relativeDurationAr,
    DEFAULT_TZ, REMIND_BEFORE_MINUTES, normalizeArabic,
    findGroupsByName, buildGroupList
} from './reminders.js'
import { sendStickerPack, hasPack, buildPackCaption } from './stickerPack.js'
import { makeTrayIcon } from './soundSticker.js'

/* ------------------------------------------------------------------ */
/*  النصوص اللي تتبعت على واتساب (عربي — واتساب بيعرضه صح)           */
/* ------------------------------------------------------------------ */

/* ══════════════════════════════════════════════════════════════════
 * 🩺 explainStickerFailure — رسالة مفيدة بدل «مقدرتش»
 *
 * المستخدم رفض صراحةً رسالة «مقدرتش أعمل الستيكر» نهائيًا. لو
 * العملية فشلت فعلًا (نادر جدًا بعد الإنقاذ)، لازم نقول:
 *   • إيه اللي حصل (بكلام مفهوم)
 *   • إيه اللي يعمله دلوقتي
 *
 * مش بنرمي رسالة ffmpeg خام على المستخدم — ملهاش معنى له.
 * ══════════════════════════════════════════════════════════════════ */
export function explainStickerFailure(reason = '') {
    const r = String(reason).toLowerCase()

    // فيديو مش مدعوم / تالف — أشهر حالة حقيقية
    if (r.includes('codec') || r.includes('invalid data') || r.includes('moov atom')) {
        return '🎬 الفيديو ده مش مقروء (ناقص أو تالف).\n\n' +
            '💡 جرّب:\n' +
            '  • ابعته تاني من واتساب (مش من معرض الصور)\n' +
            '  • أو حوّله لـMP4 من تطبيق تاني'
    }

    // مفيش صوت
    if (r.includes('مفيهوش صوت') || r.includes('no audio')) {
        return '🔇 الفيديو ده مالوش صوت.\n\n' +
            '💡 ابعت فيديو فيه صوت — أو ابعته بدون /make كستيكر عادي'
    }

    // كبير أوي
    if (r.includes('كبير') || r.includes('too large')) {
        return '📦 الفيديو أكبر من الحد المسموح.\n\n' +
            '💡 قصّه لأقصر من ٣٠ ثانية وجرّب تاني'
    }

    // مش فيديو
    if (r.includes('مش فيديو') || r.includes('not a video')) {
        return '🎥 ده مش فيديو — /make بيشتغل على فيديوهات بس.\n\n' +
            '💡 ابعت فيديو (مش صورة ولا GIF)'
    }

    // تايم أوت
    if (r.includes('timeout') || r.includes('etimedout')) {
        return '⏱️ الفيديو خد وقت أطول من اللازم.\n\n' +
            '💡 جرّب مقطع أقصر — أو ابعت تاني بعد شوية'
    }

    // ffmpeg نفسه مش موجود
    if (r.includes('ffmpeg') || r.includes('enoent')) {
        return '⚙️ في مشكلة في تثبيت البوت (محرر الفيديو مش موجود).\n\n' +
            '💡 كلّم مسؤول البوت — أو اكتب /ping للتأكد إن البوت شغال'
    }

    // غير معروف — منكشفش تفاصيل تقنية
    return '🎬 الفيديو ده معقد أكتر من اللازم للستيكر.\n\n' +
        '💡 جرّب:\n' +
        '  • مقطع أقصر (٥ ثواني)\n' +
        '  • مشهد بتفاصيل أقل\n' +
        '  • أو ابعته تاني'
}

export const MENU_TEXT =
`╭━━━〔 *Sound Sticker Bot* 〕━━━⬣
┃ 🎬 *تحويل فيديو لستيكر صوتي*
┃
┃ *الأوامر:*
┃ {p}hello  — الترحيب والمميزات
┃ {p}make   — تحويل فيديو لستيكر صوتي
┃ {p}exam   — تضيف موعد امتحان
┃ {p}exams  — كل مواعيدك
┃ {p}remind — تفعّل التذكيرات
┃ {p}groups — كل الجروبات
┃ {p}ping   — اختبار إن البوت شغال
┃ {p}menu   — القائمة دي
┃
┃ 💡 الأوامر بتشتغل حتى من غير السلاش
┃    مثال: اكتب  make  لوحده
┃
┃ *الطريقة ١ — فيديو:*
┃ ابعت فيديو فيه صوت واكتب {p}make
┃ في الكابشن، أو ردّ على فيديو واكتبها
┃
┃ *الطريقة ٢ — ستيكر + صوت:*
┃ ردّ على أي ستيكر (ثابت أو متحرك)
┃ وابعت صوت مع {p}make
┃
┃ ✨ الستيكر بيطلع شفاف زي واتساب
┃    والحركة بتلف ٣ مرات والصوت معاها
┃ 🔊 دوس على أيقونة الصوت واسمعه
┃
┃ ⏱️ أقصى مدة: {max} ثواني
┃ 🎨 الجودة: 512×512 WebP شفاف
┃
┃ *📅 المواعيد:*
┃ {p}exam رياضيات 10/12 9 الصبح
┃ هفكّرك قبلها بـ٣٠ دقيقة وفي الميعاد
┃
┃ *🎯 من الشات مع نفسك:*
┃ {p}groups
┃   → تشوف كل جروباتك
┃
┃ {p}remind رياضيات
┃   → تفعّل الجروب ده بالاسم
┃
┃ {p}exam كيميا 12/12 10 في جروب فيزيا
┃   → تضيف موعد لجروب معين
╰━━━━━━━━━━━━━━━━━⬣`

export const HELP_TEXT =
    '👋 ابعت فيديو فيه صوت واكتب *{p}make* في الكابشن — أو ردّ على فيديو واكتب *{p}make*\n\n' +
    '🎨 أو ردّ على *ستيكر* وابعت *صوت* مع *{p}make* → ستيكر صوتي شفاف زي واتساب\n\n' +
    '💡 اكتب *{p}hello* عشان تشوف كل المميزات'

export const COMMANDS = {
    hello: ['hello', 'hi', 'start', 'اهلا', 'أهلا', 'السلام', 'سلام', 'هلا'],
    menu: ['menu', 'help', 'اوامر', 'أوامر', 'قائمه', 'قائمة', 'مساعدة'],
    sticker: ['make', 'ahmed', 'sticker', 'sound', 'ستيكر', 'استيكر', 'احمد', 'أحمد', 'صوت'],
    ping: ['ping', 'test', 'اختبار', 'بينج'],
    /* 📅 المواعيد — exam لإضافة/عرض، remind لتفعيل جروب، exams للقائمة */
    exam: ['exam', 'امتحان', 'موعد', 'مواعيد', 'ميعاد'],
    exams: ['exams', 'امتحانات', 'مواعيدي', 'جدولي'],
    remind: ['remind', 'تذكير', 'فكرني', 'فكرنى'],
    groups: ['groups', 'جروبات', 'جروبه', 'قروبات']
}

/* ------------------------------------------------------------------ */
/*  تنظيف النص من الحروف الخفية                                        */
/* ------------------------------------------------------------------ */
/*
 * مشكلة حقيقية: لما تكتب في كيبورد عربي، واتساب بيحط حروف تحكم
 * مش بتتشاف (RLM/LRM/ZWJ/BOM...) قبل أو بعد النص. الـtrim() العادي
 * مش بيشيلها → الأوامر تبقى "no-prefix" والبوت ميردش.
 */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0\u0000-\u001F\u007F]/g

/** بيشيل الحروف الخفية ويوحّد الألف والياء والهاء والتاء المربوطة */
export function normalizeText(input) {
    if (typeof input !== 'string') return ''
    let t = input.replace(INVISIBLE, ' ')

    // حوّل الأرقام العربية/الفارسية لإنجليزية
    t = t.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    t = t.replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))

    // وحّد المسافات المتكررة
    t = t.replace(/\s+/g, ' ').trim()

    return t
}

/** توحيد الأوامر العربية (أ/ا، ي/ى، ة/ه) عشان أي كتابة تشتغل */
function normalizeCommand(word) {
    return String(word || '')
        .toLowerCase()
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[ـ]/g, '') // تشكيل/كشيدة
}

/* ------------------------------------------------------------------ */
/*  أدوات التذكيرات                                                    */
/* ------------------------------------------------------------------ */

/** هل ده جروب؟ */
export function isGroupJid(jid) {
    return typeof jid === 'string' && jid.endsWith('@g.us')
}

/**
 * بيشيل الأمر من أول النص ويرجّع الباقي.
 *   "/exam رياضيات 10/12" + prefix "/" + keyword "exam" → "رياضيات 10/12"
 */
export function stripCommand(rawText, prefix = '/', keyword = '') {
    let t = normalizeText(rawText)
    let guard = 0
    while (guard++ < 6) {
        if (t.startsWith(prefix)) { t = t.slice(prefix.length).trim(); continue }
        if (t.startsWith('／') || t.startsWith('\\')) { t = t.slice(1).trim(); continue }
        break
    }
    const words = t.split(/\s+/).filter(Boolean)
    if (!words.length) return ''
    // أول كلمة هي الأمر — نشيلها (سواء كانت الكلمة اللي اتطابقت أو أي مرادف)
    const first = normalizeCommand(words[0])
    const kws = keyword ? [normalizeCommand(keyword)] : []
    for (const list of Object.values(COMMANDS)) {
        for (const kw of list) kws.push(normalizeCommand(kw))
    }
    if (kws.includes(first)) {
        return words.slice(1).join(' ').trim()
    }
    return words.join(' ').trim()
}
/* ------------------------------------------------------------------ */
/*  استخراج النص                                                       */
/* ------------------------------------------------------------------ */

export function extractText(messageContent) {
    if (!messageContent) return ''

    let c = messageContent

    // فك اللفّات المتكررة (deviceSentMessage / ephemeral / viewOnce ...)
    for (let i = 0; i < 6; i++) {
        if (!c) break
        const inner =
            c.deviceSentMessage?.message ||
            c.ephemeralMessage?.message ||
            c.viewOnceMessage?.message ||
            c.viewOnceMessageV2?.message ||
            c.viewOnceMessageV2Extension?.message ||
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
        c.ptvMessage?.caption ||
        ''
    )
}

/** بيشوف هل الرسالة دي جاية من شات البوت نفسه (self-chat) */
export function isSelfChat(jid, botJid) {
    if (!jid || !botJid) return false
    const clean = (j) => String(j).split('@')[0].split(':')[0]
    return jid.endsWith('@s.whatsapp.net') && clean(jid) === clean(botJid)
}

/* ------------------------------------------------------------------ */
/*  استخراج الأمر — بيقبل سلاش أو من غير سلاش                          */
/* ------------------------------------------------------------------ */

/**
 * بيرجع { matched: bool, command: string, keyword: string }
 * - matched: هل الرسالة دي أمر معروف؟
 * - command: اسم المجموعة (hello/menu/sticker/ping)
 */
export function detectCommand(rawText, prefix = '/') {
    const text = normalizeText(rawText)
    if (!text) return { matched: false, command: null, keyword: '' }

    // بنشيل السلاش لو موجود (من أي مكان في الأول)
    let body = text
    while (body.startsWith(prefix)) body = body.slice(prefix.length).trim()
    // بعض الناس بيكتبوا سلاش عربي
    while (body.startsWith('／') || body.startsWith('\\')) body = body.slice(1).trim()

    const words = body.split(/\s+/).filter(Boolean)
    const first = words[0] || ''
    const key = normalizeCommand(first)
    const hadPrefix = text.startsWith(prefix) || text.startsWith('／')

    if (!key) return { matched: false, command: null, keyword: '' }

    // ✅ سلاش موجود → الأول كلمة كفاية (تقدر تكتب /ahmed أي حاجة بعدها)
    // ❌ من غير سلاش → لازم الرسالة تكون الأمر لوحده (كلمة واحدة بس)
    //    عشان "hello world" ميتقريش أمر
    if (!hadPrefix && words.length > 1) {
        return { matched: false, command: null, keyword: key }
    }

    for (const [command, keywords] of Object.entries(COMMANDS)) {
        for (const kw of keywords) {
            if (key === normalizeCommand(kw)) {
                return { matched: true, command, keyword: kw }
            }
        }
    }

    return { matched: false, command: null, keyword: key }
}

function render(template, prefix, extra = {}) {
    return template
        .replaceAll('{p}', prefix)
        .replaceAll('{max}', String(extra.max ?? MAX_SECONDS))
}

/* ------------------------------------------------------------------ */
/*  المعالج الرئيسي                                                    */
/* ------------------------------------------------------------------ */

export async function handleMessage({
    sock, msg, prefix = '/', botJid, seenUsers, persistSeen,
    reminders = null,   // 📅 ReminderStore — بيتحط من index.js
    /* 📋 دالة بترجّع قائمة الجروبات: [{id, name}]
     * بتيجي من index.js (سوكيت Baileys) — عشان تفعّل بالاسم
     * من الشات مع نفسك. */
    getGroups = null,
    log = () => { }
}) {
    if (!msg?.message) return { handled: false, reason: 'no-message' }

    const jid = msg.key?.remoteJid
    if (!jid) return { handled: false, reason: 'no-jid' }
    if (jid === 'status@broadcast') return { handled: false, reason: 'status' }

    const fromMe = Boolean(msg.key.fromMe)
    const selfChat = isSelfChat(jid, botJid)

    // رسايل البوت نفسه في شاتات تانية → نتجاهلها (عشان ميعملش loop)
    if (fromMe && !selfChat) {
        return { handled: false, reason: 'own-message-other-chat' }
    }

    const rawText = extractText(msg.message)
    const text = normalizeText(rawText)

    if (!text) {
        return { handled: false, reason: 'no-text', keys: Object.keys(msg.message).join(',') }
    }

    const det = detectCommand(rawText, prefix)

    log(`📨 "${text.slice(0, 70)}" → ${det.matched ? 'CMD:' + det.command : 'not-a-command'}`)

    const senderId = msg.key.participant || jid

    /* ══════════════════════════════════════════════════════════════
     * 📅 رد تلقائي على سؤال الامتحان
     *
     * المستخدم: «ولو حد بعت "علينا امتحانات النهارده" أو "علينا
     * امتحان النهارده" كده يرد عليه لو في امتحان يومها، لو مفيش
     * يقول أي أقرب مدة».
     *
     * بيشتغل في الجروبات المفعّلة بس — عشان ميردش في كل حتة.
     * ══════════════════════════════════════════════════════════════ */
    if (!det.matched && reminders) {
        const allowed = !isGroupJid(jid) || reminders.isGroupAllowed(jid)
        if (allowed) {
            const q = detectExamQuestion(rawText)
            if (q.ask) {
                const exams = reminders.listExams({
                    groupJid: isGroupJid(jid) ? jid : null
                })
                const answer = buildExamAnswer(exams, new Date(), DEFAULT_TZ, q.scope)
                await sock.sendMessage(jid, { text: answer }, { quoted: msg }).catch(() => { })
                return {
                    handled: true,
                    command: 'exam-answer',
                    reason: 'auto-answer',
                    scope: q.scope
                }
            }
        }
    }

    /* ---------------- مش أمر معروف ---------------- */
    if (!det.matched) {
        // ترحيب تلقائي لأول مرة في الخاص
        if (seenUsers && !seenUsers.has(senderId) && !jid.endsWith('@g.us')) {
            seenUsers.add(senderId); persistSeen?.()
            await sendHello(sock, jid, null, prefix).catch(() => { })
            return { handled: true, command: 'welcome', reason: 'first-time' }
        }
        return { handled: false, reason: 'unknown-command', text }
    }

    const cmd = det.command

    /* ══════════════════════════════════════════════════════════════
     * 📅 /exam — إضافة موعد امتحان
     *
     * المستخدم: «أبعت ميعاد الامتحان ووقته يفكرني قبل الامتحان بنص
     * ساعه والوقت المحدد».
     *
     * أمثلة:
     *   /exam رياضيات 10/12 9 الصبح
     *   /exam فيزيا بكرة 2 العصر
     *   /exam كيميا السبت 9 ونص
     *   /exam del 1        ← حذف
     * ══════════════════════════════════════════════════════════════ */
    if (cmd === 'exam') {
        seenUsers?.add(senderId); persistSeen?.()

        if (!reminders) {
            await sock.sendMessage(jid, {
                text: '⚠️ التذكيرات مش مفعّلة على البوت ده.'
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'exam', reason: 'no-reminder-store' }
        }

        const body = stripCommand(rawText, prefix, det.keyword)
        const norm = normalizeArabic(body).toLowerCase()

        // ─── حذف ───
        const delMatch = norm.match(/^(del|delete|حذف|امسح|شيل)\s+(.+)$/)
        if (delMatch) {
            // الإنجليزي مش بيتأثر بالتوحيد، بس العربي «حذف» بيبقى زي ما هو
            const target = delMatch[2].trim()
            const removed = reminders.removeExam(target)
            if (!removed) {
                await sock.sendMessage(jid, {
                    text: `❓ مش لاقي موعد بالرقم أو الـid ده: ${target}\n\nاكتب /exams تشوف الأرقام.`
                }, { quoted: msg }).catch(() => { })
                return { handled: true, command: 'exam', reason: 'not-found' }
            }
            await sock.sendMessage(jid, {
                text: `🗑️ اتحذف: *${removed.title}* — ${formatDateAr(new Date(removed.atISO))}`
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'exam', reason: 'deleted' }
        }

        // ─── عرض القائمة لو مفيش نص ───
        if (!norm.trim()) {
            const list = reminders.listExams({ groupJid: isGroupJid(jid) ? jid : null })
            await sock.sendMessage(jid, { text: buildExamList(list) }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'exam', reason: 'list' }
        }

        /* ─── إضافة ───
         *
         * ⚠️ مهم: لو المستخدم في الشات مع نفسه، الجروب مش معروف.
         * فينفع يحدده في النص:  /exam رياضيات 10/12 9 الصبح في جروب فيزيا
         * أو يقول «لجروب فيزيا».
         */
        let examBody = body
        let explicitGroup = null

        const groupHint = body.match(
            /(?:\bin\s+group\s+|في\s+جروب\s+|لجروب\s+|ل\s+جروب\s+|جروب\s+)(.+)$/i
        )
        if (groupHint && isSelfChat(jid, botJid || jid)) {
            const wanted = groupHint[1].trim()
            // نجرّب نلاقي الجروب
            if (typeof getGroups === 'function') {
                try {
                    const live = await getGroups()
                    const cached = (live || []).map((g) => ({
                        id: g?.id || g?.jid, name: g?.name || g?.subject
                    })).filter((g) => g.id && g.name)
                    const { matches } = findGroupsByName(wanted, {
                        knownJids: reminders.listGroups(),
                        names: reminders.db?.groupNames || {},
                        cached
                    })
                    if (matches.length === 1) {
                        explicitGroup = matches[0]
                        examBody = body.slice(0, groupHint.index).trim()
                    } else if (matches.length > 1 &&
                        matches[0].score === matches[1].score) {
                        await sock.sendMessage(jid, {
                            text: `🤔 في ${matches.length} جروب بالاسم ده:\n\n` +
                                matches.slice(0, 10).map((mm, i) => `${i + 1}. ${mm.name}`).join('\n') +
                                '\n\nاكتب الاسم أوضح شوية.'
                        }, { quoted: msg }).catch(() => { })
                        return { handled: true, command: 'exam', reason: 'group-ambiguous' }
                    } else if (!matches.length) {
                        await sock.sendMessage(jid, {
                            text: `❓ مش لاقي جروب اسمه «${wanted}».\n\n💡 اكتب /groups تشوف الأسماء.`
                        }, { quoted: msg }).catch(() => { })
                        return { handled: true, command: 'exam', reason: 'group-not-found' }
                    }
                } catch (err) {
                    log(`⚠️ مش قادر أجيب الجروبات: ${err?.message || err}`)
                }
            }
        }

        const parsed = parseExamInput(examBody)
        if (!parsed.ok) {
            await sock.sendMessage(jid, { text: `❌ ${parsed.error}` }, { quoted: msg })
                .catch(() => { })
            return { handled: true, command: 'exam', reason: 'parse-failed' }
        }

        const targetGroupJid = explicitGroup?.jid
            || (isGroupJid(jid) ? jid : null)
        const exam = reminders.addExam({
            title: parsed.exam.title,
            at: parsed.exam.at,
            groupJid: targetGroupJid,
            createdBy: senderId,
            /** اسم الجروب وقت الإضافة (للعرض) */
            groupName: explicitGroup?.name || reminders.getGroupName(targetGroupJid) || null
        })

        const tz = DEFAULT_TZ
        const at = new Date(exam.atISO)
        const plan = planReminders(exam)
        const warnTxt = parsed.warnings.length
            ? '\n\n⚠️ ' + parsed.warnings.join('\n⚠️ ')
            : ''

        await sock.sendMessage(jid, {
            text:
                `✅ *اتسجّل*\n\n` +
                `📖 *${exam.title}*\n` +
                `📆 ${formatDateAr(at, tz)} — ${relativeDayAr(new Date(), at, tz)}\n` +
                `🕐 ${formatTimeAr(at, tz)}\n` +
                `⏳ ${relativeDurationAr(at.getTime() - Date.now())}\n` +
                (explicitGroup?.name
                    ? `📢 *${explicitGroup.name}*\n`
                    : targetGroupJid ? `📢 *${reminders.getGroupName(targetGroupJid) || 'الجروب ده'}*\n` : '') +
                `\n🔔 هفكّرك:\n` +
                plan.map((r) => r.kind === 'before'
                    ? `  • قبلها بـ${r.minutesBefore} دقيقة (${formatTimeAr(r.at, tz)})`
                    : `  • في الميعاد نفسه (${formatTimeAr(r.at, tz)})`).join('\n') +
                (!targetGroupJid
                    ? `\n\n⚠️ مفيش جروب محدد — التذكير مش هيتبعت.\n` +
                      `💡 حدد الجروب: /exam رياضيات 10/12 9 الصبح في جروب فيزيا`
                    : '') +
                warnTxt
        }, { quoted: msg }).catch(() => { })

        // نتحقق إن الجروب مفعّل
        if (isGroupJid(jid) && !reminders.isGroupAllowed(jid)) {
            await sock.sendMessage(jid, {
                text: '⚠️ الجروب ده مش مفعّل للتذكيرات — التذكير مش هيتبعت.\nاكتب /remind عشان تفعّله.'
            }).catch(() => { })
        }

        return { handled: true, command: 'exam', reason: 'added', exam: exam.id }
    }

    /* ---------------- /exams — كل المواعيد ---------------- */
    if (cmd === 'exams') {
        if (!reminders) {
            return { handled: true, command: 'exams', reason: 'no-reminder-store' }
        }
        const list = reminders.listExams({ groupJid: isGroupJid(jid) ? jid : null })
        await sock.sendMessage(jid, { text: buildExamList(list) }, { quoted: msg })
            .catch(() => { })
        return { handled: true, command: 'exams', count: list.length }
    }

    /* ══════════════════════════════════════════════════════════════
     * 🔔 /remind — تفعيل التذكيرات (باسم الجروب أو من جواه)
     *
     * المستخدم: «أنا عاوز الميزة أعملها مع نفسي، مثلاً أبعت اسم
     * الجروب اللي عاوز التذكير يشتغل فيه».
     *
     * فبقى فيه طريقتين:
     *   ١) من داخل الجروب:  /remind
     *   ٢) من الشات مع نفسك: /remind رياضيات تانية   ← بالاسم
     *
     * أوامر:
     *   /remind                    → فعّل الجروب الحالي
     *   /remind <اسم>              → فعّل بالاسم
     *   /remind stop <اسم>         → أوقف بالاسم
     *   /remind off                → أوقف الجروب الحالي
     *   /remind list               → الجروبات المفعّلة
     * ══════════════════════════════════════════════════════════════ */
    if (cmd === 'remind') {
        if (!reminders) {
            return { handled: true, command: 'remind', reason: 'no-reminder-store' }
        }

        const body = normalizeArabic(stripCommand(rawText, prefix, det.keyword)).trim()
        const lower = body.toLowerCase()

        /* ---------- list ---------- */
        if (lower === 'list' || lower === 'قائمه' || lower === 'قائمة') {
            const groups = reminders.listGroups()
            const names = reminders.db?.groupNames || {}
            const txt = groups.length
                ? `🔔 *الجروبات المفعّلة* (${groups.length})\n\n` +
                  groups.map((g, i) => `${i + 1}. ${names[g] || g.split('@')[0]}`).join('\n') +
                  '\n\n⏹️ توقف: /remind stop اسم الجروب'
                : '📭 مفيش جروبات مفعّلة.\n\n' +
                  '▶️ فعّل: /remind اسم الجروب\n' +
                  '💡 أو اكتب /groups تشوف كل الجروبات'
            await sock.sendMessage(jid, { text: txt }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'list' }
        }

        /* ---------- off (الجروب الحالي) ---------- */
        if (lower === 'off' || lower === 'ايقاف' || lower === 'قفل' || lower === 'stop') {
            const ok = reminders.removeGroup(jid)
            await sock.sendMessage(jid, {
                text: ok
                    ? '🔕 *اتوقف*\n\nالتذكيرات مش هتتبعت هنا، وامتحانات الجروب ده اتمسحت.'
                    : 'ℹ️ الجروب ده مش مفعّل أصلًا.'
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'off' }
        }

        /* ---------- الحصول على قائمة الجروبات المتاحة ---------- */
        async function loadGroups() {
            const cached = []
            if (typeof getGroups === 'function') {
                try {
                    const live = await getGroups()
                    for (const g of live || []) {
                        const id = g?.id || g?.jid
                        const name = g?.name || g?.subject
                        if (id && name) cached.push({ id, name })
                    }
                } catch (err) {
                    log(`⚠️ مش قادر أجيب الجروبات: ${err?.message || err}`)
                }
            }
            return cached
        }

        /* ---------- stop <اسم> ---------- */
        const stopMatch = body.match(/^(?:stop|off|ايقاف|إيقاف|قفل|وقف)\s+(.+)$/i)
        if (stopMatch) {
            const query = stopMatch[1].trim()
            const cached = await loadGroups()
            const knownJids = reminders.listGroups()
            const names = reminders.db?.groupNames || {}
            const { matches } = findGroupsByName(query, { knownJids, names, cached })

            if (!matches.length) {
                await sock.sendMessage(jid, {
                    text: `❓ مش لاقي جروب اسمه «${query}».\n\n💡 اكتب /groups تشوف الأسماء.`
                }, { quoted: msg }).catch(() => { })
                return { handled: true, command: 'remind', reason: 'not-found' }
            }

            const activeMatches = matches.filter((m) => reminders.isGroupAllowed(m.jid))
            if (!activeMatches.length) {
                await sock.sendMessage(jid, {
                    text: `ℹ️ *${matches[0].name}* مش مفعّل أصلًا.`
                }, { quoted: msg }).catch(() => { })
                return { handled: true, command: 'remind', reason: 'already-off' }
            }

            const names2 = activeMatches.map((m) => `• ${m.name}`).join('\n')
            for (const m of activeMatches) reminders.removeGroup(m.jid)

            await sock.sendMessage(jid, {
                text: `🔕 *اتوقف*\n\n${names2}\n\nالتذكيرات مش هتتبعت فيهم، وامتحاناتهم اتمسحت.`
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'off-by-name', count: activeMatches.length }
        }

        /* ---------- من غير اسم: فعّل/أوقف الجروب الحالي ---------- */
        if (!body) {
            if (!isGroupJid(jid)) {
                const cached = await loadGroups()
                const names = reminders.db?.groupNames || {}
                const shown = cached.slice(0, 15)
                const txt = shown.length
                    ? '📋 *الجروبات المتاحة*\n\n' +
                      shown.map((g, i) => `${i + 1}. ${g.name}${reminders.isGroupAllowed(g.id) ? ' 🔔' : ''}`).join('\n') +
                      (cached.length > 15 ? `\n… و${cached.length - 15} كمان` : '') +
                      '\n\n▶️ فعّل واحد: */remind اسم الجروب*'
                    : 'ℹ️ /remind بيتفعّل بطريقتين:\n\n' +
                      '١️⃣ من *داخل الجروب*: اكتب /remind\n' +
                      '٢️⃣ من *الشات مع نفسك*: /remind اسم الجروب\n\n' +
                      '💡 اكتب /groups تشوف الجروبات.'
                await sock.sendMessage(jid, { text: txt }, { quoted: msg }).catch(() => { })
                return { handled: true, command: 'remind', reason: 'need-name' }
            }

            const added = reminders.addGroup(jid, senderId, null)
            await sock.sendMessage(jid, {
                text: added
                    ? `🔔 *التذكيرات اتفعّلت هنا*\n\n` +
                      `هبعت:\n` +
                      `  • تذكير قبل كل امتحان بـ${REMIND_BEFORE_MINUTES} دقيقة\n` +
                      `  • تذكير في الميعاد نفسه\n\n` +
                      `➕ تضيف امتحان: /exam رياضيات 10/12 9 الصبح\n` +
                      `🔕 توقف: /remind off`
                    : 'ℹ️ الجروب ده مفعّل خلاص ✅'
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: added ? 'on' : 'already-on' }
        }

        /* ---------- فعّل بالاسم ---------- */
        const cached = await loadGroups()
        const knownJids = reminders.listGroups()
        const names = reminders.db?.groupNames || {}
        const { matches } = findGroupsByName(body, { knownJids, names, cached })

        if (!matches.length) {
            const hint = cached.length
                ? `\n\n💡 اكتب /groups تشوف ${cached.length} جروبات.`
                : '\n\n💡 لو البوت لسه مش عضو في الجروب، ضيفه الأول.'
            await sock.sendMessage(jid, {
                text: `❓ مش لاقي جروب اسمه «${body}».${hint}`
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'not-found' }
        }

        /* ⚠️ لو أكتر من جروب بنفس الاسم تقريبًا → نسأل المستخدم
         * يختار برقم. منفعّلش الكل عشان ميبعتش في جروب مش قصده. */
        const activeNow = matches.filter((m) => reminders.isGroupAllowed(m.jid))
        const toActivate = matches.filter((m) => !reminders.isGroupAllowed(m.jid))

        if (!toActivate.length) {
            await sock.sendMessage(jid, {
                text: `ℹ️ *${matches[0].name}* مفعّل خلاص ✅` +
                    (matches.length > 1
                        ? '\n\n' + matches.map((m) => `• ${m.name}`).join('\n')
                        : '')
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'already-on' }
        }

        if (matches.length > 1 && matches[0].score === matches[1].score) {
            const rows = matches.slice(0, 10).map((m, i) =>
                `${i + 1}. ${m.name}${reminders.isGroupAllowed(m.jid) ? ' 🔔' : ''}`)
            await sock.sendMessage(jid, {
                text: `🤔 في ${matches.length} جروب بالاسم ده:\n\n${rows.join('\n')}\n\n` +
                      `اكتب الاسم أوضح شوية (مثلًا أول ٣ كلمات).`
            }, { quoted: msg }).catch(() => { })
            return { handled: true, command: 'remind', reason: 'ambiguous' }
        }

        // الحالة العادية: تطابق واحد واضح
        const target = toActivate[0]
        reminders.addGroup(target.jid, senderId, target.name)

        await sock.sendMessage(jid, {
            text: `✅ *اتفعّل*\n\n` +
                  `📢 *${target.name}*\n\n` +
                  `هبعت هناك:\n` +
                  `  • تذكير قبل كل امتحان بـ${REMIND_BEFORE_MINUTES} دقيقة\n` +
                  `  • تذكير في الميعاد نفسه\n\n` +
                  `➕ تضيف امتحان للجروب ده: /exam اسم المادة التاريخ الوقت\n` +
                  `⏹️ توقف: /remind stop ${target.name}`
        }, { quoted: msg }).catch(() => { })
        return {
            handled: true, command: 'remind', reason: 'on-by-name',
            group: target.name
        }
    }

    /* ---------------- /groups — كل الجروبات ---------------- */
    if (cmd === 'groups') {
        if (!reminders) {
            return { handled: true, command: 'groups', reason: 'no-reminder-store' }
        }
        let cached = []
        if (typeof getGroups === 'function') {
            try {
                const live = await getGroups()
                for (const g of live || []) {
                    const id = g?.id || g?.jid
                    const name = g?.name || g?.subject
                    if (id && name) cached.push({ id, name })
                }
            } catch (err) {
                log(`⚠️ مش قادر أجيب الجروبات: ${err?.message || err}`)
            }
        }

        // نضم الأسماء المحفوظة لو مش في الكاش
        const names = reminders.db?.groupNames || {}
        const seen = new Set(cached.map((c) => c.id))
        for (const [gid, name] of Object.entries(names)) {
            if (!seen.has(gid)) cached.push({ id: gid, name })
        }

        cached.sort((a, b) => a.name.localeCompare(b.name, 'ar'))

        await sock.sendMessage(jid, {
            text: buildGroupList(cached, { activeJids: reminders.listGroups() })
        }, { quoted: msg }).catch(() => { })
        return { handled: true, command: 'groups', count: cached.length }
    }

    /* ---------------- /ping ---------------- */
    if (cmd === 'ping') {
        const up = Math.floor(process.uptime())
        const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60), s = up % 60
        await sock.sendMessage(jid, {
            text: `🏓 *pong!*\n\n✅ البوت شغال\n⏱️ مدة التشغيل: ${h}س ${m}د ${s}ث\n🔖 البريفكس: ${prefix}`
        }, { quoted: msg })
        return { handled: true, command: 'ping' }
    }

    /* ---------------- /hello ---------------- */
    if (cmd === 'hello') {
        seenUsers?.add(senderId); persistSeen?.()
        const res = await sendHello(sock, jid, msg, prefix)
        return { handled: true, command: 'hello', userName: res?.userName }
    }

    /* ---------------- /menu ---------------- */
    if (cmd === 'menu') {
        seenUsers?.add(senderId); persistSeen?.()
        await sock.sendMessage(jid, { text: render(MENU_TEXT, prefix) }, { quoted: msg })
        return { handled: true, command: 'menu' }
    }

    /* ---------------- /make (و /ahmed) ---------------- */
    if (cmd === 'sticker') {
        seenUsers?.add(senderId); persistSeen?.()

        /* ══════════════════════════════════════════════════════════
         * 🎨 ستيكر + 🎵 صوت = ستيكر صوتي  (أول أولوية)
         *
         * المستخدم: «عاوز أضيف اني ابعت استيكر واضيف عليه الصوت».
         *
         * لازم يتفحص **قبل** الفيديو، وإلا الستيكر مايتشافش خالص.
         *
         * إزاي يشتغل؟ الستيكر بيتبعت مع أمر، ومحتاج صوت كمان:
         *   1) ردّ على ستيكر واكتب /make → الصوت لازم يكون في
         *      رسالة تانية (أو نفس الرسالة صوت)
         *   2) ابعت صوت وردّ عليه بستيكر (أو العكس)
         *   3) اقتبس ستيكر والصوت في الرسالة نفسها
         *
         * ملاحظة: واتساب بيسمح برسالة واحدة بس في المرة، فالحالة
         * العملية هي: ردّ على ستيكر + صوت في الرسالة الحالية، أو
         * العكس.
         * ══════════════════════════════════════════════════════════ */
        {
            const foundSticker = findStickerMessage(msg)
            const foundAudio = findAudioSource(msg)

            if (foundSticker && foundAudio) {
                await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })
                try {
                    await stickerPlusAudioToSoundSticker({
                        sock, jid,
                        stickerMessage: foundSticker.message,
                        audioSource: foundAudio,
                        quotedMessage: msg,
                        logger: console
                    })
                    await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => { })
                    return { handled: true, command: 'make', sticker: true, combo: true }
                } catch (err) {
                    if (isQueueError(err)) {
                        await sock.sendMessage(jid, { text: String(err.message) }, { quoted: msg }).catch(() => { })
                        return { handled: true, command: 'make', sticker: false, reason: err.code, queued: true }
                    }
                    const reason = String(err?.message || err).slice(0, 220)
                    /* ⚠️ المستخدم رفض رسالة «مقدرتش» — لازم نقول إيه
                     * المشكلة بالظبط وإيه البديل، مش نرفض الطلب.
                     * لو السبب تقني (مش مشكلة في الفيديو)، منكشفوش
                     * للمستخدم — بنقول إيه اللي يعمله. */
                    const friendly = explainStickerFailure(reason)
                    await sock.sendMessage(jid, { text: friendly }, { quoted: msg }).catch(() => { })
                    await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => { })
                    return { handled: true, command: 'make', sticker: false, reason }
                }
            }
        }

        const found = findVideoMessage(msg)
        if (!found) {
            await sock.sendMessage(jid, { text: render(HELP_TEXT, prefix) }, { quoted: msg })
            return { handled: true, command: 'make', sticker: false, reason: 'no-video' }
        }

        await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })

        try {

            /* ⚠️ الحزمة لازم تتبعت **بعد** ما نعمل أول ستيكر،
             * لأن الـZIP محتاج ملفات الملصقات الفعلية.
             * بنطلب من videoToSoundSticker يرجّع البافرز كمان.
             */
            const result = await videoToSoundSticker(sock, jid, found.message, msg, console)

            /* 🎨 أول مرة بس: نبعت حزمة الملصقات (اسمها بيظهر تحت الملصقات).
             * واتساب مش بيعرض accessibilityLabel — بس اسم الحزمة.
             */
            let packSent = false
            const packEnabled = process.env.STICKER_PACK_ENABLED === 'true'
            if (packEnabled && !hasPack() && result?.stickerBuffer) {
                try {
                    const tray = result.trayBuffer || await makeTrayIcon(result.stickerBuffer)
                    if (!tray) throw new Error('مفيش أيقونة للحزمة')
                    await sendStickerPack(sock, jid, {
                        trayBuffer: tray,
                        stickers: [{
                            name: 'sticker_0.webp',
                            buffer: result.stickerBuffer,
                            isAnimated: true,
                            emojis: [process.env.STICKER_EMOJI || '🔥'],
                            label: process.env.STICKER_NAME || 'by ahmed'
                        }],
                        quoted: msg
                    })
                    await sock.sendMessage(jid, { text: buildPackCaption() }).catch(() => { })
                    packSent = true
                } catch (e) {
                    console.warn(`[pack] تعذر إرسال الحزمة: ${e?.message || e}`)
                }
            }

            await sock.sendMessage(jid, { react: { text: '✅', key: msg.key } }).catch(() => { })
            return { handled: true, command: 'make', sticker: true, packSent }
        } catch (err) {
            // ⚖️ طابور: البوت مشغول أو الاستنى طول → رسالة ودّية مش خطأ تقني
            if (isQueueError(err)) {
                await sock.sendMessage(jid, { text: String(err.message) }, { quoted: msg }).catch(() => { })
                await sock.sendMessage(jid, { react: { text: '⏳', key: msg.key } }).catch(() => { })
                return { handled: true, command: 'make', sticker: false, reason: err.code, queued: true }
            }

            const reason = String(err?.message || err).slice(0, 220)
            const friendly = explainStickerFailure(reason)
            await sock.sendMessage(jid, { text: friendly }, { quoted: msg }).catch(() => { })
            await sock.sendMessage(jid, { react: { text: '❌', key: msg.key } }).catch(() => { })
            return { handled: true, command: 'make', sticker: false, reason }
        }
    }

    return { handled: false, reason: 'unknown-command' }
}
