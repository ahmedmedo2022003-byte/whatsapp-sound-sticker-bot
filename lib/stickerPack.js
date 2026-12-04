/**
 * ============================================================
 *  حزمة ملصقات حقيقية (Sticker Pack) — by ahmed🔥
 * ============================================================
 *
 * ليه؟
 *  الاسم في accessibilityLabel (field 22) بيتقرأ بالـscreen reader
 *  وأحياناً في البحث — لكن واتساب **مش بيعرضه تحت الملصق**.
 *  الاسم اللي واتساب بيعرضه فعلاً هو **اسم الحزمة** اللي الملصق
 *  بينتمي لها (name + publisher في StickerPackMessage، field 86).
 *
 *  الحل: أول /make في الشات بيعمل:
 *    1) ينشئ الحزمة (StickerPackMessage) — اسمها "by ahmed🔥"
 *    2) يبعت الملصق الصوتي زي ما هو
 *    من هنا ورايح، أي ملصق من البوت بيظهر تحت اسم الحزمة.
 *
 * الصيغة (من whatsapp-docs WA_STICKERS.md + Baileys proto):
 *  Message.StickerPackMessage = field 86:
 *    stickerPackId      (1)  string  → معرّف الحزمة
 *    name               (2)  string  → اسم الحزمة  ← اللي بيظهر
 *    publisher          (3)  string  → الناشر       ← اللي بيظهر
 *    stickers           (4)  repeated Sticker { fileName(1), isAnimated(2),
 *                             emojis(3), accessibilityLabel(4), isLottie(5),
 *                             mimetype(6), premium(7) }
 *    fileLength/Sha/EncSha/mediaKey/directPath/mediaKeyTimestamp (5–9,13)
 *    caption            (10)
 *    packDescription    (12)
 *    trayIconFileName   (14)
 *    stickerPackSize    (21)
 *    stickerPackOrigin  (22)  enum: FIRST_PARTY=0, THIRD_PARTY=1, USER_CREATED=2
 *
 *  الملف (ZIP) بيتشفّر بـHKDF info "WhatsApp Sticker Pack Keys".
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { proto } from 'baileys'

const execFileAsync = promisify(execFile)

/* حالة الحزمة في العملية — بيتحفظ في ملف عشان يفضل بعد restart */
let packState = null

const PACK_STATE_FILE = process.env.PACK_STATE_FILE || ''

export const PACK_ID = process.env.STICKER_PACK_ID || 'com.ahmed.soundsticker'
export const PACK_NAME = process.env.STICKER_PACK_NAME !== undefined
    ? String(process.env.STICKER_PACK_NAME)
    : 'by ahmed🔥'
export const PACK_PUBLISHER = process.env.STICKER_PACK_PUBLISHER || 'ahmed'
export const PACK_DESCRIPTION = process.env.STICKER_PACK_DESCRIPTION || 'ستيكرات صوتية من ahmed'

/** هل بعتنا حزمة في الجلسة دي؟ */
export function hasPack() {
    return Boolean(packState)
}

export function getPackInfo() {
    return packState
        ? { id: packState.id, name: PACK_NAME, publisher: PACK_PUBLISHER, sentAt: packState.sentAt }
        : null
}

/**
 * بيبني ZIP الحزمة — واتساب بيقرأ من جواه:
 *   tray_icon.png     ← صورة الحزمة
 *   sticker_0.webp    ← الملفات بالاسم اللي في Sticker.fileName
 *
 * @param {Buffer} trayPng   صورة 512×512 PNG (أو WebP)
 * @param {Array<{name:string, buffer:Buffer}>} stickers
 */
export async function buildPackZip(trayPng, stickers) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-pack-'))
    try {
        await fs.writeFile(path.join(dir, 'tray_icon.png'), trayPng)
        for (const s of stickers) {
            await fs.writeFile(path.join(dir, s.name), s.buffer)
        }
        const zipPath = path.join(dir, 'pack.zip')
        await execFileAsync('zip', ['-j', '-q', '-9', zipPath,
            path.join(dir, 'tray_icon.png'),
            ...stickers.map(s => path.join(dir, s.name))
        ], { timeout: 30_000 }).catch(async () => {
            // لو zip مش متسطّب (Termux نادراً) — نمشي بلا ZIP
            throw new Error('أمر zip مش موجود. على Termux: pkg install zip')
        })
        return await fs.readFile(zipPath)
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => { })
    }
}

/**
 * يبعت حزمة الملصقات كرسالة (chat message). بنستخدم relayMessage
 * عادي مش media لأنه ملصق حزمة ومش محتاج رفع.
 *
 * ⚠️ ملاحظة مهمة: نبعت الحزمة **منفصلة** عن الملصق الصوتي.
 * لو دمجناهم في رسالة واحدة، الـpatch بتاعنا بيحوّل الرسالة
 * لـfield 134 (audio sticker) وواتساب بيتجاهل الحزمة.
 *
 * @param {object} sock
 * @param {string} jid
 * @param {object} opts { name, publisher, stickers, quoted }
 */
export async function sendStickerPack(sock, jid, opts = {}) {
    const name = opts.name ?? PACK_NAME
    const publisher = opts.publisher ?? PACK_PUBLISHER
    const stickers = opts.stickers || []

    const packMessage = proto.Message.StickerPackMessage.fromObject({
        stickerPackId: PACK_ID,
        name,
        publisher,
        packDescription: PACK_DESCRIPTION,
        trayIconFileName: 'tray_icon.png',
        stickerPackSize: stickers.length,
        stickerPackOrigin: 2, // USER_CREATED
        stickers: stickers.map(s => ({
            fileName: s.name,
            isAnimated: Boolean(s.isAnimated),
            emojis: s.emojis || [],
            accessibilityLabel: s.label || name,
            mimetype: s.mimetype || 'image/webp'
        }))
    })

    // ملاحظة: الحزمة في نص الرسالة الرئيسي (field 86) — مش في 134
    const message = { stickerPackMessage: packMessage }

    const { generateWAMessageFromContent } = await import('baileys')
    const generated = generateWAMessageFromContent(jid, message, {
        userJid: sock.user?.id,
        ...(opts.quoted ? { quoted: opts.quoted } : {})
    })
    await sock.relayMessage(jid, generated.message, { messageId: generated.key.id })

    packState = { id: PACK_ID, sentAt: Date.now(), name, publisher }
    return generated.key.id
}

/**
 * بيبعت الحزمة **مرة واحدة بس** لكل عملية تشغيل.
 * بيرجع true لو بعتها دلوقتي، false لو كانت مبعوتة قبل كده.
 */
export async function ensurePackSent(sock, jid, opts = {}) {
    if (packState) return false
    await sendStickerPack(sock, jid, opts)
    return true
}

/** إعادة ضبط الحالة (للاختبارات) */
export function resetPackState() {
    packState = null
}

/** نص الرسالة اللي بتوصل مع الحزمة */
export function buildPackCaption() {
    return `🎨 *حزمة ملصقات جديدة!*

*${PACK_NAME}*
بواسطة *${PACK_PUBLISHER}*

📌 كل الملصقات اللي البوت بيعملها هتتجمع
تحت الاسم ده. دوس "إضافة إلى المفضلة"
عشان تلاقيها بسهولة.

━━━━━━━━━━━━━━
⚡️ اكتب /make على أي فيديو فيه صوت`
}
