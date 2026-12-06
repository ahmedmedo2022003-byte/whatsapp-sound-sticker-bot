/**
 * ============================================================================
 *  📅 reminders.js — مواعيد وتذكيرات (زي تطبيق مهام جوجل)
 *
 *  المستخدم طلب:
 *    «يشتغل كتذكير، أبعت مواعيد حاجات زي تطبيق مهام جوجل. أبعت ميعاد
 *     الامتحان ووقته، يفكرني قبل الامتحان بنص ساعه والوقت المحدد.»
 *    «وأني اختار إنه يشتغل في أنهي جروب يعجبني مش في كل حتة.»
 *    «ولو حد بعت "علينا امتحانات النهارده" أو "علينا امتحان النهارده"،
 *     يرد عليه لو في امتحان يومها، لو مفيش يقول أي أقرب مدة.»
 *
 *  الملف ده فيه ٣ أجزاء:
 *    ١) بارسر عربي — يفهم «رياضيات 10/12 9 الصبح» و«فيزيا بكرة 2 العصر»
 *    ٢) مخزن — بيحفظ في data/reminders.json (بيفضل بعد الريستارت)
 *    ٣) مجدول — بيبعت التذكيرات في وقتها بالظبط
 * ============================================================================
 */

import fs from 'node:fs/promises'
import path from 'node:path'

/* ------------------------------------------------------------------ */
/*  الإعدادات                                                          */
/* ------------------------------------------------------------------ */

export const DEFAULT_TZ = process.env.REMINDER_TZ || 'Africa/Cairo'

/** قبل الامتحان بكام دقيقة — المستخدم قال «نص ساعه» = ٣٠ */
export const REMIND_BEFORE_MINUTES = Math.max(
    0,
    Math.min(24 * 60, Number(process.env.REMIND_BEFORE_MINUTES ?? 30))
)

/** هل نبعت تذكير في الوقت المحدد نفسه؟ */
export const REMIND_AT_TIME = process.env.REMIND_AT_TIME !== 'false'

/** كل قد إيه نفحص (مللي ثانية). ٣٠ ثانية = دقة كافية ومش بتاكل CPU */
export const TICK_MS = Math.max(1000, Number(process.env.REMINDER_TICK_MS) || 30_000)

/**
 * لو البوت كان واقف ورجع، بنقبل التذكير لو اتأخر لحد المدة دي.
 * من غيرها التذكير اللي فاته بيضيع للأبد.
 */
export const GRACE_MS = Math.max(60_000, Number(process.env.REMINDER_GRACE_MINUTES || 30) * 60_000)

/* ------------------------------------------------------------------ */
/*  🔤 تنظيف الأرقام والحروف العربية                                   */
/* ------------------------------------------------------------------ */

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩'
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹'

/** بيحوّل ٠١٢ والهندية لفارسية → 012 */
export function normalizeDigits(text) {
    let out = String(text || '')
    for (let i = 0; i < 10; i++) {
        out = out.split(AR_DIGITS[i]).join(String(i))
        out = out.split(FA_DIGITS[i]).join(String(i))
    }
    return out
}

/**
 * توحيد الأشكال العربية: أ/إ/آ → ا، ى → ي، ة → ه، وإزالة التشكيل.
 * من غيرها «امتحان» != «إمتحان» و«النهاردة» != «النهارده».
 */
export function normalizeArabic(text) {
    return String(text || '')
        .replace(/[\u064B-\u0652\u0670\u0640]/g, '') // تشكيل + تطويل
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[ؤئ]/g, 'ء')
        .replace(/\s+/g, ' ')
        .trim()
}

/** الاثنين مع بعض — اللي البارسر بيشتغل عليه */
export function normalizeInput(text) {
    return normalizeArabic(normalizeDigits(text)).toLowerCase()
}

/* ------------------------------------------------------------------ */
/*  🕐 المناطق الزمنية — من غير مكتبات خارجية                          */
/* ------------------------------------------------------------------ */

const fmtCache = new Map()

function dtf(timeZone) {
    let f = fmtCache.get(timeZone)
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hour12: false,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        })
        fmtCache.set(timeZone, f)
    }
    return f
}

/** فرق التوقيت (مللي) بين المنطقة والـUTC في اللحظة دي */
export function tzOffsetMs(date, timeZone = DEFAULT_TZ) {
    const parts = dtf(timeZone).formatToParts(date)
    const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0)
    const asUTC = Date.UTC(
        get('year'), get('month') - 1, get('day'),
        get('hour') % 24, get('minute'), get('second')
    )
    return asUTC - date.getTime()
}

/**
 * بيحوّل وقت محلي (القاهرة) → Date حقيقي UTC.
 * فيه تصحيح مرتين عشان التحويل الصيفي (DST).
 */
export function localToUTC(year, month, day, hour, minute, timeZone = DEFAULT_TZ) {
    const base = Date.UTC(year, month - 1, day, hour, minute, 0)
    let guess = base
    for (let i = 0; i < 3; i++) {
        const off = tzOffsetMs(new Date(guess), timeZone)
        const next = base - off
        if (next === guess) break
        guess = next
    }
    return new Date(guess)
}

/** أجزاء التاريخ المحلي في منطقة زمنية */
export function localParts(date, timeZone = DEFAULT_TZ) {
    const parts = dtf(timeZone).formatToParts(date)
    const g = (t) => Number(parts.find((p) => p.type === t)?.value || 0)
    return {
        year: g('year'),
        month: g('month'),
        day: g('day'),
        hour: g('hour') % 24,
        minute: g('minute'),
        second: g('second')
    }
}

/** بداية اليوم (منتصف الليل المحلي) */
export function startOfLocalDay(date, timeZone = DEFAULT_TZ) {
    const p = localParts(date, timeZone)
    return localToUTC(p.year, p.month, p.day, 0, 0, timeZone)
}

/** عدد الأيام بين تاريخين (باليوم المحلي) */
export function daysBetween(a, b, timeZone = DEFAULT_TZ) {
    const da = startOfLocalDay(a, timeZone).getTime()
    const db = startOfLocalDay(b, timeZone).getTime()
    return Math.round((db - da) / 86_400_000)
}

const AR_DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت']
const AR_MONTHS = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
]

/** «السبت 13 ديسمبر 2026» */
export function formatDateAr(date, timeZone = DEFAULT_TZ) {
    const p = localParts(date, timeZone)
    const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
    return `${AR_DAYS[dow]} ${p.day} ${AR_MONTHS[p.month - 1]} ${p.year}`
}

/** «🕐 9:00 ص» */
export function formatTimeAr(date, timeZone = DEFAULT_TZ) {
    const p = localParts(date, timeZone)
    const suffix = p.hour < 12 ? 'ص' : 'م'
    const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
    return `${h12}:${String(p.minute).padStart(2, '0')} ${suffix}`
}

/** «بعد ٣ أيام» / «بكرة» / «النهارده» */
export function relativeDayAr(from, to, timeZone = DEFAULT_TZ) {
    const d = daysBetween(from, to, timeZone)
    if (d < 0) return 'فات'
    if (d === 0) return 'النهارده'
    if (d === 1) return 'بكرة'
    if (d === 2) return 'بعد بكرة'
    if (d < 7) return `بعد ${d} أيام`
    if (d < 14) return `بعد أسبوع`
    if (d < 30) return `بعد ${Math.round(d / 7)} أسابيع`
    return `بعد ${Math.round(d / 30)} شهر`
}

/** «بعد ٢ ساعة و١٥ دقيقة» */
export function relativeDurationAr(ms) {
    if (ms <= 0) return 'دلوقتي'
    const totalMin = Math.round(ms / 60_000)
    const d = Math.floor(totalMin / 1440)
    const h = Math.floor((totalMin % 1440) / 60)
    const m = totalMin % 60
    /* جمع عربي صح:
     *   1 يوم · 2 يومين · ٣-١٠ أيام · 11+ يوم
     */
    const pluralAr = (n, one, two, few, many) => {
        if (n === 1) return one
        if (n === 2) return two
        if (n >= 3 && n <= 10) return `${n} ${few}`
        return `${n} ${many}`
    }

    const bits = []
    if (d) bits.push(pluralAr(d, 'يوم', 'يومين', 'أيام', 'يوم'))
    if (h) bits.push(pluralAr(h, 'ساعة', 'ساعتين', 'ساعات', 'ساعة'))
    if (m) bits.push(pluralAr(m, 'دقيقة', 'دقيقتين', 'دقايق', 'دقيقة'))
    return 'بعد ' + (bits.join(' و') || 'أقل من دقيقة')
}

/* ------------------------------------------------------------------ */
/*  📖 قاموس الكلمات                                                   */
/* ------------------------------------------------------------------ */

const TODAY_WORDS = ['النهارده', 'النهارده', 'اليوم', 'دلوقتي', 'الان']
const TOMORROW_WORDS = ['بكره', 'غدا', 'غد', 'بكرا']
const AFTER_TOMORROW_WORDS = ['بعد بكره', 'بعد بكرا', 'بعد غد']

const DAY_NAME_MAP = {
    'الاحد': 0, 'حد': 0,
    'الاتنين': 1, 'الاثنين': 1, 'اتنين': 1,
    'التلات': 2, 'الثلاث': 2, 'الثلاثاء': 2, 'تلات': 2,
    'الاربع': 3, 'الاربعاء': 3, 'اربع': 3,
    'الخميس': 4, 'خميس': 4,
    'الجمعه': 5, 'جمعه': 5,
    'السبت': 6, 'سبت': 6
}

/** علامات الصباح/المساء */
const AM_WORDS = ['الصبح', 'صباحا', 'صباح', 'الفجر', 'بدري']
const PM_WORDS = ['العصر', 'بعد الضهر', 'بعد الظهر', 'بالليل', 'مساء', 'مساءا', 'الليل', 'المغرب', 'الضهر', 'الظهر']

/** كسور الساعة */
const FRACTION_WORDS = [
    { re: /^ونص$|^ونصف$/, add: 30 },
    { re: /^وربع$|^وربع ساعه$/, add: 15 },
    { re: /^وتلت$|^وثلث$/, add: 20 },
    { re: /^الا ربع$|^الا ربع ساعه$/, add: -15 },
    { re: /^الا تلت$|^الا ثلث$/, add: -20 },
    { re: /^الا[$]?/, add: 0 } // «إلا» لوحدها — بيتعامل معاها بره
]

/** جمع عربي: 1 جروب · 2 جروبين · ٣-١٠ جروبات · 11+ جروب */
export function countAr(n, one, two, few, many = one) {
    if (n === 1) return one
    if (n === 2) return two
    if (n >= 3 && n <= 10) return `${n} ${few}`
    return `${n} ${many}`
}

/* ------------------------------------------------------------------ */
/*  🧠 بارسر المواعيد                                                  */
/* ------------------------------------------------------------------ */

function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n))
}

/**
 * بيحاول يفهم التاريخ من النص.
 * بيرجع { y, m, d } أو null.
 */
function parseDatePart(tokens, now, tz) {
    const nowP = localParts(now, tz)
    const today = new Date(Date.UTC(nowP.year, nowP.month - 1, nowP.day))
    const addDays = (n) => {
        const d = new Date(today.getTime() + n * 86_400_000)
        return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }
    }

    const joined = tokens.join(' ')

    // ═══ ١) بكرة / النهارده / بعد بكرة ═══
    if (AFTER_TOMORROW_WORDS.some((w) => joined.includes(w))) return addDays(2)
    if (TOMORROW_WORDS.some((w) => joined.includes(w))) return addDays(1)
    if (TODAY_WORDS.some((w) => joined.includes(w))) return addDays(0)

    // ═══ ٢) تاريخ صريح: 2026-12-25 / 25/12/2026 / 25-12 / 25/12 ═══
    for (const tok of tokens) {
        // ISO
        let m = tok.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/)
        if (m) {
            const y = +m[1], mo = clamp(+m[2], 1, 12), d = clamp(+m[3], 1, 31)
            return { y, m: mo, d }
        }
        // يوم/شهر/(سنة)
        m = tok.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?$/)
        if (m) {
            const d = +m[1]
            const mo = +m[2]
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
                let y = m[3] ? +m[3] : nowP.year
                if (y < 100) y += 2000
                // لو التاريخ اللي فات في نفس السنة → السنة الجاية
                if (!m[3]) {
                    const cand = Date.UTC(y, mo - 1, d)
                    if (cand < Date.UTC(nowP.year, nowP.month - 1, nowP.day)) {
                        y += 1
                    }
                }
                return { y, m: mo, d }
            }
        }
    }

    // ═══ ٣) اسم اليوم: «السبت» ═══
    for (const tok of tokens) {
        const key = normalizeArabic(tok)
        if (key in DAY_NAME_MAP) {
            const target = DAY_NAME_MAP[key]
            const cur = today.getUTCDay()
            let diff = (target - cur + 7) % 7
            if (diff === 0) diff = 7 // نفس اليوم = الأسبوع الجاي
            return addDays(diff)
        }
    }

    // ═══ ٤) رقم اليوم لوحده زي «٢٥» (مع شهر مش معروف) → استخدمنا الشهر الحالي ═══
    // (بيتعامل معاه بره لأن محتاج نعرف إنه مش وقت)

    return null
}

/**
 * بيحاول يفهم الوقت من النص.
 * بيرجع { h, m } أو null.
 */
function parseTimePart(tokens) {
    const joined = ' ' + tokens.join(' ') + ' '
    const hasAM = AM_WORDS.some((w) => joined.includes(' ' + w) || joined.includes(w + ' '))
    const hasPM = PM_WORDS.some((w) => joined.includes(w))

    // ═══ ١) H:MM أو H.MM ═══
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i]
        const m = tok.match(/^(\d{1,2})[:.](\d{2})$/)
        if (m) {
            let h = +m[1]
            const mi = +m[2]
            if (h > 23 || mi > 59) continue
            if (h < 12 && hasPM) h += 12
            if (h === 12 && hasAM) h = 0
            return { h, m: mi, usedIndexes: [i] }
        }
    }

    // ═══ ٢) H + كسر: «9 ونص» / «9 إلا ربع» ═══
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i]
        if (!/^\d{1,2}$/.test(tok)) continue
        let h = +tok
        if (h > 23) continue

        let addMin = 0
        let consumed = 1

        // «إلا» بتقلل مش بتزود
        const next1 = tokens[i + 1] || ''
        const next2 = tokens[i + 2] || ''
        const pair = normalizeArabic(`${next1} ${next2}`).trim()

        if (/^(الا|إلا)/.test(normalizeArabic(next1)) && /ربع/.test(normalizeArabic(pair))) {
            addMin = -15; consumed = 3
        } else if (/^(الا|إلا)/.test(normalizeArabic(next1)) && /تلت|ثلث/.test(normalizeArabic(pair))) {
            addMin = -20; consumed = 3
        } else if (/^ونص|^ونصف/.test(normalizeArabic(next1))) {
            addMin = 30; consumed = 2
        } else if (/^وربع/.test(normalizeArabic(next1))) {
            addMin = 15; consumed = 2
        } else if (/^وتلت|^وثلث/.test(normalizeArabic(next1))) {
            addMin = 20; consumed = 2
        }

        if (addMin !== 0) {
            const total = h * 60 + addMin
            let hh = Math.floor(total / 60)
            const mm = ((total % 60) + 60) % 60
            if (hh < 0) hh += 24
            const idxs = []
            for (let k = 0; k < consumed; k++) idxs.push(i + k)
            return {
                h: applyMeridiem(hh, hasAM, hasPM), m: mm,
                usedIndexes: idxs, bare: false
            }
        }

        // رقم لوحده — لازم يبقى وقت معقول وبعيد عن اليوم
        // (بنتحقق بره إن الرقم ده مش جزء من تاريخ)
        return {
            h: applyMeridiem(h, hasAM, hasPM), m: 0,
            usedIndexes: [i], bare: true
        }
    }

    return null
}

/**
 * تعديل الساعة حسب الصبح/العصر.
 * من غير علامة: 1-6 → مساءً (العصر)، 7-12 → صباحًا.
 * ده اللي منطقي لمواعيد الدراسة في مصر.
 */
function applyMeridiem(h, hasAM, hasPM) {
    if (hasAM) {
        if (h === 12) return 0
        return h
    }
    if (hasPM) {
        if (h === 12) return 12
        if (h < 12) return h + 12
        return h
    }
    if (h >= 1 && h <= 6) return h + 12
    if (h === 12) return 12
    return h
}

/**
 * ══════════════════════════════════════════════════════════════════
 *  الدالة الرئيسية: بيحوّل رسالة المستخدم لميعاد
 * ══════════════════════════════════════════════════════════════════
 *
 *  أمثلة:
 *    «رياضيات 10/12 9 الصبح»
 *    «فيزيا بكرة 2 العصر»
 *    «كيميا 25-12 9:30»
 *    «عربي السبت 9 ونص»
 *    «انجليزي النهارده 14:00»
 *    «ماث 9/1 8»
 *
 *  @returns {{ok:true, exam:{title, at:Date}, warnings:string[]} | {ok:false, error:string}}
 */
export function parseExamInput(rawText, now = new Date(), tz = DEFAULT_TZ) {
    const norm = normalizeInput(rawText)
    if (!norm) return { ok: false, error: 'اكتب حاجة أعرف أفهمها.' }

    const tokens = norm.split(' ').filter(Boolean)
    const warnings = []

    // بنشيل كلمات الوصل اللي مش بتأثر
    const NOISE = new Set(['في', 'علي', 'على', 'الساعه', 'الساعة', 'بتاع', 'امتحان', 'الامتحان', 'من', 'يوم', 'عندنا', 'علينا'])
    const kept = []
    const droppedIdx = new Set()
    tokens.forEach((t, i) => {
        if (NOISE.has(t)) {
            droppedIdx.add(i)
            return
        }
        kept.push({ tok: t, idx: i })
    })

    const keptTokens = kept.map((k) => k.tok)

    // ═══ الوقت ═══
    const timeRes = parseTimePart(keptTokens)

    // ═══ التاريخ ═══
    const dateRes = parseDatePart(keptTokens, now, tz)

    // ═══ لو مفيش تاريخ ولا وقت → خطأ واضح ═══
    if (!dateRes && !timeRes) {
        return {
            ok: false,
            error:
                'محتاج التاريخ والوقت.\n' +
                'أمثلة:\n' +
                '• /exam رياضيات 10/12 9 الصبح\n' +
                '• /exam فيزيا بكرة 2 العصر\n' +
                '• /exam كيميا السبت 9 ونص'
        }
    }

    let dateParts
    if (dateRes) {
        dateParts = dateRes
    } else {
        // مفيش تاريخ → النهارده لو الوقت لسه جاي، وإلا بكرة
        const nowP = localParts(now, tz)
        const cand = localToUTC(nowP.year, nowP.month, nowP.day, timeRes.h, timeRes.m, tz)
        if (cand.getTime() <= now.getTime()) {
            const t = new Date(startOfLocalDay(now, tz).getTime() + 86_400_000)
            const p = localParts(t, tz)
            dateParts = { y: p.year, m: p.month, d: p.day }
            warnings.push('مفيش تاريخ، والوقت ده عدّى النهارده — حسبته بكرة.')
        } else {
            dateParts = { y: nowP.year, m: nowP.month, d: nowP.day }
            warnings.push('مفيش تاريخ — حسبته النهارده.')
        }
    }

    let hh = timeRes ? timeRes.h : 9
    const mm = timeRes ? timeRes.m : 0
    if (!timeRes) warnings.push('مفيش وقت — حسبته 9 الصبح.')

    let at = localToUTC(dateParts.y, dateParts.m, dateParts.d, hh, mm, tz)

    // ═══ لازم يكون في المستقبل ═══
    if (at.getTime() <= now.getTime()) {
        // لو التاريخ اتحدد صريح وفات → خطأ (مش نخمّن)
        const explicitDate = Boolean(dateRes)
        if (explicitDate) {
            return {
                ok: false,
                error: `الميعاد ده فات (${formatDateAr(at, tz)} — ${formatTimeAr(at, tz)}).\nاكتب تاريخ جاي.`
            }
        }
        return { ok: false, error: 'الميعاد ده فات — اكتب وقت جاي.' }
    }

    // ═══ العنوان ═══
    const usedIdx = new Set()
    // نشيل توكنز التاريخ
    keptTokens.forEach((t) => {
        if (/^(\d{1,4})[-/.](\d{1,2})([-/.]\d{2,4})?$/.test(t)) usedIdx.add(t)
        if (TOMORROW_WORDS.includes(t) || TODAY_WORDS.includes(t)) usedIdx.add(t)
        if (AFTER_TOMORROW_WORDS.some((w) => t.includes(w.split(' ')[0]))) usedIdx.add(t)
        if (normalizeArabic(t) in DAY_NAME_MAP) usedIdx.add(t)
    })
    /* نشيل توكنز الوقت بالظبط — البارسر بيرجّع فهارسها.
     * قبل كده كنا بنشيل أي رقم <= 23، وده كان بيسيب «14:00» في
     * العنوان لما الوقت يبقى 2 م (14 % 12 = 2 ≠ 14). */
    if (timeRes?.usedIndexes) {
        for (const i of timeRes.usedIndexes) {
            const t = keptTokens[i]
            if (t !== undefined) usedIdx.add(t)
        }
    }
    // نشيل كلمات الكسور والصباح/المساء
    keptTokens.forEach((t) => {
        if (/^(ونص|ونصف|وربع|وتلت|وثلث|الا|ربع|تلت|ثلث)$/.test(t)) usedIdx.add(t)
        if (AM_WORDS.includes(t) || PM_WORDS.includes(t)) usedIdx.add(t)
    })

    const titleParts = keptTokens.filter((t) => !usedIdx.has(t))
    let title = titleParts.join(' ').trim()

    if (!title) {
        title = 'امتحان'
        warnings.push('مفيش اسم — سميته «امتحان».')
    }

    // عربي شكله حلو
    title = title.replace(/\b\w/g, (c) => c.toUpperCase() === c ? c : c)

    return {
        ok: true,
        exam: {
            title,
            at,
            atISO: at.toISOString()
        },
        warnings
    }
}

/* ------------------------------------------------------------------ */
/*  🔎 كشف سؤال الامتحان                                               */
/* ------------------------------------------------------------------ */

const EXAM_WORDS = ['امتحان', 'امتحانات', 'اختبار', 'اختبارات', 'exam', 'exams', 'تست']

/**
 * هل الرسالة دي سؤال عن امتحان؟
 * بيرجع { ask:true, scope:'today'|'tomorrow'|'next' } أو { ask:false }
 *
 * أمثلة اللي لازم تتقري:
 *   «علينا امتحان النهارده»   → today
 *   «علينا امتحانات النهارده» → today
 *   «في امتحان النهارده؟»    → today
 *   «عندنا امتحان بكرة»       → tomorrow
 *   «امتى الامتحان؟»          → next
 */
export function detectExamQuestion(rawText) {
    const norm = normalizeInput(rawText)
    if (!norm) return { ask: false }

    const hasExamWord = EXAM_WORDS.some((w) => norm.includes(w))
    if (!hasExamWord) return { ask: false }

    // لو ده أمر (بيبدأ بسلاش) → مش سؤال
    if (/^[/\\／]/.test(String(rawText).trim())) return { ask: false }

    const hasToday = TODAY_WORDS.some((w) => norm.includes(w))
    const hasTomorrow = TOMORROW_WORDS.some((w) => norm.includes(w))

    /* ⚠️ لازم نفرّق بين السؤال والكلام العادي:
     *   «علينا امتحان النهارده فيه؟»  → سؤال
     *   «امتحان النهارده صعب»         → كلام مش سؤال
     *
     * فبندوّر على علامة استفهام أو كلمة استفهام صريحة.
     * «عندنا/علينا» لوحدها مش كفاية — بتستخدم في الكلام العادي كتير.
     */
    const hasQuestionMark = /[?؟]/.test(String(rawText))
    const questionWords = ['هل', 'امتي', 'ايمتي', 'ايه', 'إيه', 'كام', 'مين', 'فين', 'ازاي', 'إزاي']
    const existenceWords = ['عندنا', 'علينا', 'فيه', 'في يوم', 'لسه', 'باقي', 'فاضل', 'موعد']
    const hasQuestionWord = questionWords.some((w) => norm.includes(w))
    const hasExistence = existenceWords.some((w) => norm.includes(w))

    // سؤال حقيقي = علامة استفهام أو كلمة سؤال صريحة
    const isRealQuestion = hasQuestionMark || hasQuestionWord

    if (isRealQuestion) {
        if (hasToday) return { ask: true, scope: 'today' }
        if (hasTomorrow) return { ask: true, scope: 'tomorrow' }
        return { ask: true, scope: 'next' }
    }

    /* «علينا امتحان النهارده» من غير علامة استفهام — المستخدم طلب
     * صراحةً إن ده يتعامل كسؤال: «ولو حد بعت علينا امتحانات النهارده
     * أو علينا امتحان النهارده كده يرد عليه».
     * بس بشرط يكون في يوم محدد (النهارده/بكرة) — عشان الكلام
     * العام «الامتحانات صعبة» ميتقريش سؤال. */
    if (hasExistence && (hasToday || hasTomorrow)) {
        return { ask: true, scope: hasToday ? 'today' : 'tomorrow' }
    }

    return { ask: false }
}

/* ------------------------------------------------------------------ */
/*  💬 بناء الرد                                                       */
/* ------------------------------------------------------------------ */

function examLine(exam, now, tz) {
    const at = new Date(exam.atISO || exam.at)
    const diff = at.getTime() - now.getTime()
    const lines = [
        `📖 *${exam.title}*`,
        `📆 ${formatDateAr(at, tz)} — ${relativeDayAr(now, at, tz)}`,
        `🕐 ${formatTimeAr(at, tz)}`
    ]
    if (diff > 0) lines.push(`⏳ ${relativeDurationAr(diff)}`)
    return lines.join('\n')
}

/**
 * الرد على سؤال «علينا امتحان النهارده؟»
 *
 * حالات:
 *  • في امتحان النهارده        → تفاصيله + كام ساعة فاضل
 *  • مفيش النهارده بس في جاي   → «مفيش النهارده» + أقرب واحد
 *  • مفيش أي امتحانات          → رسالة ودّية
 */
export function buildExamAnswer(exams, now = new Date(), tz = DEFAULT_TZ, scope = 'today') {
    const list = (exams || [])
        .map((e) => ({ ...e, date: new Date(e.atISO || e.at) }))
        .filter((e) => !Number.isNaN(e.date.getTime()))
        .sort((a, b) => a.date - b.date)

    const upcoming = list.filter((e) => e.date.getTime() >= now.getTime() - 60_000)

    // امتحانات اليوم
    const todayExams = upcoming.filter((e) => daysBetween(now, e.date, tz) === 0)
    const tomorrowExams = upcoming.filter((e) => daysBetween(now, e.date, tz) === 1)

    const target = scope === 'tomorrow' ? tomorrowExams : scope === 'today' ? todayExams : upcoming.slice(0, 1)

    if (target.length) {
        const head = scope === 'tomorrow'
            ? '📅 *أيوه، عندك امتحان بكرة*'
            : scope === 'next'
                ? '📅 *أقرب امتحان*'
                : '📅 *أيوه، عندك امتحان النهارده*'
        const body = target.map((e) => examLine(e, now, tz)).join('\n\n')
        const tail = target.length > 1 ? `\n\n📊 عدد امتحانات ${scope === 'tomorrow' ? 'بكرة' : 'النهارده'}: *${target.length}*` : ''
        return `${head}\n\n${body}${tail}\n\n💪 بالتوفيق!`
    }

    // مفيش في النطاق المطلوب
    const nearest = upcoming[0]

    if (!nearest) {
        const last = list[list.length - 1]
        const tail = last ? `\n\n📌 آخر امتحان كان: *${last.title}* — ${formatDateAr(last.date, tz)}` : ''
        return `📅 مفيش امتحانات مسجّلة دلوقتي.${tail}\n\n➕ تضيف واحد بـ:\n/exam رياضيات 10/12 9 الصبح`
    }

    const head = scope === 'tomorrow'
        ? '📅 *مفيش امتحان بكرة*'
        : '📅 *مفيش امتحان النهارده*'

    const more = upcoming.slice(1, 3)
    const moreTxt = more.length
        ? '\n\n🗓️ *اللي بعده:*\n' + more.map((e) => `• ${e.title} — ${formatDateAr(e.date, tz)} (${relativeDayAr(now, e.date, tz)})`).join('\n')
        : ''

    return `${head}\n\n🗓️ *أقرب امتحان:*\n${examLine(nearest, now, tz)}${moreTxt}\n\n💪 ذاكر براحتك، لسه في وقت.`
}

/** قائمة كل الامتحانات */
export function buildExamList(exams, now = new Date(), tz = DEFAULT_TZ) {
    const list = (exams || [])
        .map((e) => ({ ...e, date: new Date(e.atISO || e.at) }))
        .filter((e) => !Number.isNaN(e.date.getTime()))
        .sort((a, b) => a.date - b.date)

    if (!list.length) {
        return '📭 مفيش مواعيد.\n\n➕ ضيف بـ:\n/exam رياضيات 10/12 9 الصبح'
    }

    const upcoming = list.filter((e) => e.date.getTime() >= now.getTime() - 60_000)
    const past = list.filter((e) => e.date.getTime() < now.getTime() - 60_000)

    const rows = upcoming.map((e, i) => {
        const d = daysBetween(now, e.date, tz)
        const badge = d === 0 ? '🔴' : d === 1 ? '🟠' : d <= 3 ? '🟡' : '🟢'
        const grp = e.groupName ? `\n     📢 ${e.groupName}` : '\n     ⚠️ مفيش جروب'
        return `${badge} *${i + 1}.* ${e.title}\n     ${formatDateAr(e.date, tz)}\n     🕐 ${formatTimeAr(e.date, tz)} — ${relativeDayAr(now, e.date, tz)}${grp}`
    })

    let out = `📅 *مواعيدك* (${upcoming.length})\n\n` + rows.join('\n\n')

    if (past.length) {
        out += `\n\n━━━━━━━━━━━━━━━\n✅ *فات* (${past.length}): ` +
            past.slice(-3).map((e) => e.title).join(' · ')
    }

    out += `\n\n🗑️ تحذف واحد: /exam del 1`
    return out
}

/* ------------------------------------------------------------------ */
/*  ⏰ خطة التذكيرات                                                   */
/* ------------------------------------------------------------------ */

/**
 * بيرجع قائمة أوقات التذكير لميعاد واحد.
 * المستخدم طلب: «يفكرني قبل الامتحان بنص ساعه والوقت المحدد»
 *
 * @returns {Array<{key:string, at:Date, kind:'before'|'at', minutesBefore:number}>}
 */
export function planReminders(exam, {
    beforeMinutes = REMIND_BEFORE_MINUTES,
    atTime = REMIND_AT_TIME
} = {}) {
    const at = new Date(exam.atISO || exam.at)
    if (Number.isNaN(at.getTime())) return []

    const out = []
    const before = new Date(at.getTime() - beforeMinutes * 60_000)

    if (beforeMinutes > 0) {
        out.push({
            key: `${exam.id}:before`,
            at: before,
            kind: 'before',
            minutesBefore: beforeMinutes
        })
    }
    if (atTime) {
        out.push({
            key: `${exam.id}:at`,
            at,
            kind: 'at',
            minutesBefore: 0
        })
    }
    return out
}

/** نص التذكير */
export function buildReminderText(exam, kind, { tz = DEFAULT_TZ, now = new Date() } = {}) {
    const at = new Date(exam.atISO || exam.at)
    const left = at.getTime() - now.getTime()

    if (kind === 'before') {
        /* ⚠️ لو التذكير اتأخر شوية (الفحص كل ٣٠ ثانية مثلًا) ممكن
         * يبقى فاضل ثواني. «فاضل 0 دقيقة» مش مفهوم — نقول
         * «أقل من دقيقة» أو «دلوقتي». */
        const mins = Math.round(left / 60_000)
        let leftTxt
        if (left <= 0) {
            leftTxt = 'دلوقتي'
        } else if (left < 60_000) {
            leftTxt = 'أقل من دقيقة'
        } else if (mins >= 60) {
            leftTxt = `${Math.floor(mins / 60)} ساعة${mins % 60 ? ` و${mins % 60} دقيقة` : ''}`
        } else {
            leftTxt = `${mins} دقيقة`
        }
        return [
            `⏰ *تذكير — فاضل ${leftTxt}*`,
            '',
            `📖 *${exam.title}*`,
            `🕐 ${formatTimeAr(at, tz)}`,
            `📆 ${formatDateAr(at, tz)}`,
            '',
            '🎒 راجع اللي فاضل ويلا بينا 💪'
        ].join('\n')
    }

    return [
        `🔔 *دلوقتي ميعاد ${exam.title}*`,
        '',
        `🕐 ${formatTimeAr(at, tz)}`,
        `📆 ${formatDateAr(at, tz)}`,
        '',
        '📝 بالتوفيق — ذاكر منيح وارتاح 🍀'
    ].join('\n')
}

/* ══════════════════════════════════════════════════════════════════
 * 🔍 البحث عن جروب بالاسم
 *
 * المستخدم: «أنا عاوز الميزة أعملها مع نفسي، مثلاً أبعت اسم الجروب
 *            اللي عاوز التذكير يشتغل فيه».
 *
 * فبدل ما تروح للجروب وتكتب /remind، بتكتب في الشات مع نفسك:
 *     /remind رياضيات تانية
 *
 * والمشكلة إن جروبات واتساب مش بتعرف أسماءها غير من الـsocket
 * نفسه (groupMetadata / groupFetchAllParticipating)، ومش دايماً
 * متاحة. فبندوّر بترتيب:
 *   ١) البحث في الأسماء المحفوظة (أسرع، وبيلاقي المفعّل)
 *   ٢) البحث في كاش الـsocket اللي اتمرر
 * ══════════════════════════════════════════════════════════════════ */

/** توحيد اسم الجروب للمقارنة: تشكيل + أ/ا + ى/ي + ة/ه + مسافات */
export function normalizeGroupName(name) {
    return normalizeArabic(String(name || ''))
        .replace(/[\u0640]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
}

/**
 * ترتيب نتائج البحث حسب جودة التطابق:
 *   100 = تطابق تام
 *    80 = اسم الجروب يبدأ بالكلمة
 *    60 = الكلمة موجودة ككلمة كاملة جوه الاسم
 *    40 = الكلمة موجودة كجزء من الاسم
 */
export function scoreGroupMatch(query, name) {
    const q = normalizeGroupName(query)
    const n = normalizeGroupName(name)
    if (!q || !n) return 0
    if (q === n) return 100

    // كل كلمات الاستعلام لازم تبقى موجودة
    const qWords = q.split(' ').filter(Boolean)
    const nWords = n.split(' ').filter(Boolean)
    if (!qWords.length) return 0

    const allPresent = qWords.every((w) => n.includes(w))
    if (!allPresent) return 0

    if (n.startsWith(q)) return 80
    if (qWords.every((w) => nWords.includes(w))) return 60
    return 40
}

/**
 * بيدوّر عن جروب بالاسم.
 *
 * @param {string} query       الاسم اللي المستخدم كتبه
 * @param {object} opts
 * @param {string[]} [opts.known Jids]   الجروبات المحفوظة (المفعّلة)
 * @param {object} [opts.names]          { jid: name } للأسماء المحفوظة
 * @param {Array<{id:string,name:string}>} [opts.cached]  كاش الـsocket
 * @param {number} [opts.minScore=40]
 * @returns {{ matches: Array<{jid:string,name:string,score:number,source:string}>, query:string }}
 */
export function findGroupsByName(query, {
    knownJids = [],
    names = {},
    cached = [],
    minScore = 40
} = {}) {
    const byJid = new Map()

    const push = (jid, name, source) => {
        if (!jid || !name) return
        const score = scoreGroupMatch(query, name)
        if (score < minScore) return
        const prev = byJid.get(jid)
        // نحتفظ بأعلى نتيجة، وبنفضّل الاسم اللي جاي من واتساب لو متساوي
        if (!prev || score > prev.score) {
            byJid.set(jid, { jid, name: String(name), score, source })
        }
    }

    // ١) الأسماء المحفوظة (المفعّلة أو اللي اتشافت قبل كده)
    for (const jid of knownJids) {
        const name = names?.[jid]
        if (name) push(jid, name, 'saved')
    }
    // كمان أي اسم محفوظ حتى لو الجروب مش مفعّل
    for (const [jid, name] of Object.entries(names || {})) {
        push(jid, name, 'saved')
    }

    // ٢) كاش الـsocket (كل الجروبات اللي البوت عضو فيها)
    for (const g of cached || []) {
        const id = g?.id || g?.jid
        const name = g?.name || g?.subject
        if (id && name) push(id, name, 'live')
    }

    const matches = [...byJid.values()]
        .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ar'))

    return { matches, query: String(query || '') }
}

/** نص قائمة الجروبات المتاحة */
export function buildGroupList(groups, { activeJids = [] } = {}) {
    if (!groups || !groups.length) {
        return '📭 مش لاقي جروبات.\n\n' +
            '💡 اتأكد إن البوت عضو في الجروب، وبعدين اكتب /groups تاني.'
    }
    const rows = groups.map((g, i) => {
        const on = activeJids.includes(g.jid) ? '🔔' : '🔕'
        return `${on} *${i + 1}.* ${g.name}`
    })
    const activeCount = groups.filter((g) => activeJids.includes(g.jid)).length
    return `📋 *الجروبات* (${groups.length}) — المفعّل ${activeCount}\n\n` +
        rows.join('\n') +
        '\n\n🔔 = التذكيرات شغالة · 🔕 = مقفولة' +
        '\n\n▶️ تفعّل: /remind اسم الجروب' +
        '\n⏹️ توقف: /remind stop اسم الجروب'
}

/* ------------------------------------------------------------------ */
/*  💾 المخزن                                                          */
/* ------------------------------------------------------------------ */

export function makeExamId(now = new Date()) {
    return (
        now.getTime().toString(36) +
        Math.random().toString(36).slice(2, 6)
    )
}

const EMPTY_DB = () => ({
    version: 1,
    /** [{ id, title, atISO, groupJid, createdBy, createdAt }] */
    exams: [],
    /** مفاتيح التذكيرات اللي اتبعتت — عشان الريستارت ميبعتش تاني */
    fired: [],
    /** الجروبات المفعّلة */
    groups: [],
    /** أسماء الجروبات المفعّلة: { jid: "اسم الجروب" } */
    groupNames: {},
    /** إعدادات لكل جروب */
    settings: {}
})

/**
 * مخزن بسيط على JSON.
 * بيكتب بشكل ذرّي (tmp + rename) عشان انقطاع الكهرباء ميبوّظش الملف.
 */
export class ReminderStore {
    constructor(filePath, logger = console) {
        this.filePath = filePath
        this.logger = logger
        this.db = EMPTY_DB()
        this._writing = Promise.resolve()
        this._dirty = false
    }

    async load() {
        /* ⚠️ لازم نعمل المجلد **قبل** أي حفظ. كان بيحصل ENOENT لأن
         * save() بتشتغل من addGroup/addExam قبل ما حد ينادي load(). */
        await fs.mkdir(path.dirname(this.filePath), { recursive: true }).catch(() => { })
        try {
            const raw = await fs.readFile(this.filePath, 'utf8')
            const parsed = JSON.parse(raw)
            this.db = { ...EMPTY_DB(), ...parsed }
            if (!Array.isArray(this.db.exams)) this.db.exams = []
            if (!Array.isArray(this.db.fired)) this.db.fired = []
            if (!Array.isArray(this.db.groups)) this.db.groups = []
            if (!this.db.settings || typeof this.db.settings !== 'object') this.db.settings = {}
            if (!this.db.groupNames || typeof this.db.groupNames !== 'object') this.db.groupNames = {}
        } catch (err) {
            if (err.code !== 'ENOENT') {
                this.logger.warn?.(`[reminders] تعذّر قراءة ${this.filePath}: ${err.message}`)
                // بنعمل نسخة احتياطية قبل ما نبدأ من جديد
                try {
                    await fs.copyFile(this.filePath, `${this.filePath}.broken-${Date.now()}`)
                } catch { /* متجاهل */ }
            }
            this.db = EMPTY_DB()
        }
        return this
    }

    async save() {
        const payload = JSON.stringify(this.db, null, 2)
        this._dirty = false
        this._writing = this._writing.then(async () => {
            const dir = path.dirname(this.filePath)
            await fs.mkdir(dir, { recursive: true })
            const tmp = `${this.filePath}.tmp`
            await fs.writeFile(tmp, payload, 'utf8')
            await fs.rename(tmp, this.filePath)
        }).catch((err) => {
            this._dirty = true
            this.logger.error?.(`[reminders] فشل الحفظ: ${err.message}`)
        })
        return this._writing
    }

    /** بيستنى لحد ما كل الكتابات تخلص — للاختبارات وللإغلاق الآمن */
    async flush() {
        await this._writing
        return this
    }

    /* ---------- الجروبات ---------- */

    isGroupAllowed(jid) {
        return this.db.groups.includes(jid)
    }

    addGroup(jid, by = null, name = null) {
        /* بنحفظ الاسم كمان — عشان تقدر تفعّل بالاسم من الشات مع نفسك
         * بعد الريستارت من غير ما تحتاج تعرف الـjid. */
        if (!this.db.groupNames || typeof this.db.groupNames !== 'object') {
            this.db.groupNames = {}
        }
        if (name) this.db.groupNames[jid] = String(name).slice(0, 120)
        if (this.db.groups.includes(jid)) return false
        this.db.groups.push(jid)
        this.save()
        return true
    }

    /** بيحدّث اسم جروب محفوظ (لو الاسم اتغير في واتساب) */
    setGroupName(jid, name) {
        if (!jid || !name) return false
        if (!this.db.groupNames || typeof this.db.groupNames !== 'object') {
            this.db.groupNames = {}
        }
        const clean = String(name).slice(0, 120)
        if (this.db.groupNames[jid] === clean) return false
        this.db.groupNames[jid] = clean
        this.save()
        return true
    }

    /** اسم جروب محفوظ (أو null) */
    getGroupName(jid) {
        return this.db.groupNames?.[jid] || null
    }

    removeGroup(jid) {
        const i = this.db.groups.indexOf(jid)
        const hadName = Boolean(this.db.groupNames?.[jid])
        if (i < 0 && !hadName) return false
        if (i >= 0) this.db.groups.splice(i, 1)
        if (this.db.groupNames) delete this.db.groupNames[jid]
        // نمسح امتحانات الجروب ده كمان
        this.db.exams = this.db.exams.filter((e) => e.groupJid !== jid)
        this.save()
        return i >= 0
    }

    listGroups() {
        return [...this.db.groups]
    }

    /* ---------- الامتحانات ---------- */

    addExam({ title, at, groupJid = null, createdBy = null, groupName = null }) {
        const date = at instanceof Date ? at : new Date(at)
        if (Number.isNaN(date.getTime())) throw new Error('ميعاد غير صالح')

        const exam = {
            id: makeExamId(),
            title: String(title || 'امتحان').slice(0, 80),
            atISO: date.toISOString(),
            groupJid,
            /* 📢 اسم الجروب وقت الإضافة — ثابت حتى لو الاسم اتغير،
             * عشان تقدر تعرف الامتحان ده بيتبعت فين. */
            groupName: groupName ? String(groupName).slice(0, 120) : null,
            createdBy,
            createdAt: new Date().toISOString()
        }
        this.db.exams.push(exam)
        this.db.exams.sort((a, b) => new Date(a.atISO) - new Date(b.atISO))
        this.save()
        return exam
    }

    /** يحذف بالـid أو برقمه في القائمة (1-based) */
    removeExam(idOrIndex) {
        const idx = Number(idOrIndex)
        let exam = null
        let pos = -1

        if (Number.isInteger(idx) && idx > 0 && idx <= this.db.exams.length) {
            pos = idx - 1
            exam = this.db.exams[pos]
        } else {
            pos = this.db.exams.findIndex((e) => e.id === String(idOrIndex))
            if (pos >= 0) exam = this.db.exams[pos]
        }

        if (!exam) return null
        this.db.exams.splice(pos, 1)
        // نمسح مفاتيح التذكير بتاعته
        this.db.fired = this.db.fired.filter((k) => !k.startsWith(exam.id + ':'))
        this.save()
        return exam
    }

    listExams({ groupJid } = {}) {
        const all = [...this.db.exams]
        if (!groupJid) return all.sort((a, b) => new Date(a.atISO) - new Date(b.atISO))
        return all
            .filter((e) => !e.groupJid || e.groupJid === groupJid)
            .sort((a, b) => new Date(a.atISO) - new Date(b.atISO))
    }

    /* ---------- التذكيرات ---------- */

    wasFired(key) {
        return this.db.fired.includes(key)
    }

    markFired(key) {
        if (this.db.fired.includes(key)) return
        this.db.fired.push(key)
        // ننضف القديم: نحتفظ بآخر ٥٠٠ بس
        if (this.db.fired.length > 500) {
            this.db.fired = this.db.fired.slice(-500)
        }
        this.save()
    }

    /**
     * التذكيرات المستحقة دلوقتي.
     * التذكير مستحق لو وقته عدّى (أو وصل) ولسه في نطاق السماح.
     */
    dueReminders(now = new Date(), { graceMs = GRACE_MS } = {}) {
        const out = []
        for (const exam of this.db.exams) {
            for (const r of planReminders(exam)) {
                if (this.wasFired(r.key)) continue
                const t = r.at.getTime()
                if (t > now.getTime()) continue // لسه
                if (now.getTime() - t > graceMs) {
                    // فات أكتر من نطاق السماح — نسجّله كأنه اتبعت
                    // عشان ميفضلش يستحق للأبد
                    out.push({ ...r, exam, stale: true })
                    continue
                }
                out.push({ ...r, exam, stale: false })
            }
        }
        return out
    }

    /** يحذف الامتحانات اللي فاتت من أكتر من X يوم */
    pruneOld({ days = 7, now = new Date() } = {}) {
        const cutoff = now.getTime() - days * 86_400_000
        const before = this.db.exams.length
        this.db.exams = this.db.exams.filter((e) => new Date(e.atISO).getTime() > cutoff)
        const removed = before - this.db.exams.length
        if (removed) this.save()
        return removed
    }
}

/* ------------------------------------------------------------------ */
/*  ⚙️ المجدول                                                         */
/* ------------------------------------------------------------------ */

/**
 * بيبدأ فحص دوري وبعت التذكيرات.
 *
 * @param {object} opts
 * @param {ReminderStore} opts.store
 * @param {(jid:string, text:string, meta:object)=>Promise<any>} opts.send
 * @param {object} [opts.logger]
 * @param {number} [opts.tickMs]
 * @param {() => Date} [opts.now]   للحقن في الاختبارات
 * @returns {{stop:()=>void, tick:(now?:Date)=>Promise<number>}}
 */
export function startReminderScheduler({
    store,
    send,
    logger = console,
    tickMs = TICK_MS,
    now = () => new Date()
}) {
    let timer = null
    let running = false
    let stopped = false

    async function tick(nowDate = now()) {
        if (running) return 0
        running = true
        let sentCount = 0
        try {
            const due = store.dueReminders(nowDate)
            for (const item of due) {
                // الفايت من زمان → نسجّله بس، مش نبعته
                if (item.stale) {
                    store.markFired(item.key)
                    continue
                }

                const targetJid = item.exam.groupJid || store.listGroups()[0]
                if (!targetJid) {
                    logger.warn?.(`[reminders] امتحان «${item.exam.title}» ملوش جروب — اتخطى`)
                    store.markFired(item.key)
                    continue
                }

                /* ⚠️ لو التذكير «قبل الميعاد» اتأخر لحد ما الامتحان
                 * بدأ (أو البوت كان واقف)، مش منطقي نبعت «فاضل ٠
                 * دقيقة» — تذكير الميعاد نفسه هيغطي الحالة دي.
                 * فبنسجّله ومش بنبعته. */
                if (item.kind === 'before') {
                    const examAt = new Date(item.exam.atISO).getTime()
                    if (nowDate.getTime() >= examAt) {
                        store.markFired(item.key)
                        logger.log?.(
                            `[reminders] ⏭️ اتخطى تذكير «قبل» لـ«${item.exam.title}» — الامتحان بدأ`
                        )
                        continue
                    }
                }

                const text = buildReminderText(item.exam, item.kind, { now: nowDate })
                try {
                    await send(targetJid, text, { exam: item.exam, kind: item.kind })
                    store.markFired(item.key)
                    sentCount++
                    logger.log?.(`[reminders] ✅ تذكير ${item.kind} → ${item.exam.title}`)
                } catch (err) {
                    logger.error?.(`[reminders] ❌ فشل إرسال ${item.exam.title}: ${err?.message || err}`)
                    // مش بنسجّله كأنه اتبعت — بنحاول تاني في الدورة الجاية
                }
            }
        } catch (err) {
            logger.error?.(`[reminders] خطأ في الدورة: ${err?.message || err}`)
        } finally {
            running = false
        }
        return sentCount
    }

    function loop() {
        if (stopped) return
        tick()
            .catch(() => { })
            .finally(() => {
                if (!stopped) {
                    timer = setTimeout(loop, tickMs)
                    timer.unref?.()
                }
            })
    }

    // أول فحص بعد ثانيتين (نخلي البوت يستقر)
    timer = setTimeout(loop, 2000)
    timer.unref?.()

    return {
        stop() {
            stopped = true
            if (timer) clearTimeout(timer)
        },
        tick
    }
}
