/**
 * ============================================================
 *  حزمة ملصقات حقيقية (Sticker Pack) — by ahmed🔥
 * ============================================================
 *
 * ليه؟
 *   واتساب **مش بيعرض** accessibilityLabel (field 22) تحت الملصق —
 *   ده للـscreen reader بس. اللي بيظهر فعلًا هو **اسم الحزمة**
 *   (StickerPackMessage.name + publisher، field 86).
 *
 * إزاي بتشتغل؟
 *   1) نبني ZIP فيه الأيقونة + الملصقات  →  pack.zip
 *   2) نشفّره AES-256-CBC + HMAC-SHA256
 *      HKDF info: "WhatsApp Sticker Pack Keys"
 *      (مش 'Image' زي الملصق العادي — نوع مختلف تمامًا)
 *   3) نرفعه بـsock.waUploadToServer مع mediaType 'sticker-pack'
 *   4) نبني StickerPackMessage بالمراجع المشفرة + الاسم + الناشر
 *
 * المراجع:
 *   whatsapp-docs/WA_STICKERS.md §5 (fields + HKDF info)
 *   whatsapp-docs/WA_MEDIA_UPLOAD.md (pipeline)
 */

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { proto, generateWAMessageFromContent } from 'baileys'

const execFileAsync = promisify(execFile)

/* ------------------------------------------------------------------ */
/*  الإعدادات                                                          */
/* ------------------------------------------------------------------ */

export const PACK_ID = process.env.STICKER_PACK_ID || 'com.ahmed.soundsticker'
export const PACK_NAME = process.env.STICKER_PACK_NAME !== undefined
    ? String(process.env.STICKER_PACK_NAME)
    : 'by ahmed🔥'
export const PACK_PUBLISHER = process.env.STICKER_PACK_PUBLISHER || 'ahmed'
export const PACK_DESCRIPTION = process.env.STICKER_PACK_DESCRIPTION || 'ستيكرات صوتية من ahmed'

/** حالة الحزمة في العملية (بتتبعت مرة واحدة) */
let packState = null

export function hasPack() { return Boolean(packState) }
export function getPackInfo() {
    return packState ? { id: PACK_ID, name: PACK_NAME, publisher: PACK_PUBLISHER, sentAt: packState.sentAt } : null
}
export function resetPackState() { packState = null }

/* ------------------------------------------------------------------ */
/*  التشفير                                                            */
/* ------------------------------------------------------------------ */

const HKDF_STICKER_PACK = 'WhatsApp Sticker Pack Keys'
const HKDF_STICKER_PACK_THUMB = 'WhatsApp Sticker Pack Thumbnail Keys'

/**
 * تشفير نفس اللي Baileys بيعمله في encryptedStream، بس بـinfo مختلف.
 * الناتج: ciphertext + 10 بايت MAC (نفس صيغة واتساب).
 */
function encryptWithInfo(plain, hkdfInfo) {
    const mediaKey = crypto.randomBytes(32)
    const expanded = Buffer.from(
        crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), Buffer.from(hkdfInfo), 112)
    )
    const iv = expanded.subarray(0, 16)
    const cipherKey = expanded.subarray(16, 48)
    const macKey = expanded.subarray(48, 80)

    const cipher = crypto.createCipheriv('aes-256-cbc', cipherKey, iv)
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])

    // HMAC-SHA256(iv + ciphertext) → أول 10 بايت
    const mac = crypto.createHmac('sha256', macKey)
        .update(iv).update(ciphertext).digest().subarray(0, 10)

    const encFile = Buffer.concat([ciphertext, mac])
    return {
        mediaKey,
        ciphertext,
        mac,
        encFile,
        fileSha256: crypto.createHash('sha256').update(plain).digest(),
        fileEncSha256: crypto.createHash('sha256').update(encFile).digest(),
        fileLength: encFile.length,
        plainLength: plain.length
    }
}

/* ------------------------------------------------------------------ */
/*  بناء ZIP الحزمة                                                    */
/* ------------------------------------------------------------------ */

/**
 * ZIP بسيط (store, بدون ضغط) — مش محتاجين zip command،
 * وبيقصر الوقت لأن الملصقات مضغوطة أصلاً (WebP).
 */
function buildZip(entries) {
    const localParts = []
    const centralParts = []
    let offset = 0

    const crcTable = (() => {
        const t = new Int32Array(256)
        for (let n = 0; n < 256; n++) {
            let c = n
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
            t[n] = c
        }
        return t
    })()

    const crc32 = (buf) => {
        let c = -1
        for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
        return (c ^ -1) >>> 0
    }

    for (const e of entries) {
        const name = Buffer.from(e.name, 'utf8')
        const data = e.buffer
        const crc = crc32(data)

        const local = Buffer.alloc(30)
        local.writeUInt32LE(0x04034b50, 0)   // signature
        local.writeUInt16LE(20, 4)           // version needed
        local.writeUInt16LE(0, 6)            // flags
        local.writeUInt16LE(0, 8)            // method: store
        local.writeUInt16LE(0, 10)           // mod time
        local.writeUInt16LE(0, 12)           // mod date
        local.writeUInt32LE(crc, 14)
        local.writeUInt32LE(data.length, 18)
        local.writeUInt32LE(data.length, 22)
        local.writeUInt16LE(name.length, 26)
        local.writeUInt16LE(0, 28)

        localParts.push(local, name, data)

        const central = Buffer.alloc(46)
        central.writeUInt32LE(0x02014b50, 0) // signature
        central.writeUInt16LE(20, 4)          // version made by
        central.writeUInt16LE(20, 6)          // version needed
        central.writeUInt16LE(0, 8)           // flags
        central.writeUInt16LE(0, 10)          // method
        central.writeUInt16LE(0, 12)
        central.writeUInt16LE(0, 14)
        central.writeUInt32LE(crc, 16)
        central.writeUInt32LE(data.length, 20)
        central.writeUInt32LE(data.length, 24)
        central.writeUInt16LE(name.length, 28)
        central.writeUInt16LE(0, 30)          // extra
        central.writeUInt16LE(0, 32)          // comment
        central.writeUInt16LE(0, 34)          // disk
        central.writeUInt16LE(0, 36)          // internal attrs
        central.writeUInt32LE(0, 38)          // external attrs
        central.writeUInt32LE(offset, 42)     // local header offset

        centralParts.push(central, name)
        offset += local.length + name.length + data.length
    }

    const centralDir = Buffer.concat(centralParts)
    const localAll = Buffer.concat(localParts)

    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(0, 4)
    end.writeUInt16LE(0, 6)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(centralDir.length, 12)
    end.writeUInt32LE(localAll.length, 16)
    end.writeUInt16LE(0, 20)

    return Buffer.concat([localAll, centralDir, end])
}

/* ------------------------------------------------------------------ */
/*  الإرسال                                                            */
/* ------------------------------------------------------------------ */

/**
 * بيبعت حزمة ملصقات حقيقية.
 *
 * @param {object} sock
 * @param {string} jid
 * @param {object} opts
 *   trayBuffer  Buffer   صورة الأيقونة (PNG/WebP)
 *   stickers    Array<{ name, buffer, isAnimated, emojis, label }>
 *   name/publisher  override
 */
export async function sendStickerPack(sock, jid, opts = {}) {
    const name = opts.name ?? PACK_NAME
    const publisher = opts.publisher ?? PACK_PUBLISHER
    const stickers = opts.stickers || []
    const trayBuffer = opts.trayBuffer

    if (!trayBuffer) throw new Error('محتاج صورة أيقونة للحزمة (trayBuffer)')
    if (!stickers.length) throw new Error('الحزمة لازم يكون فيها ملصق واحد على الأقل')

    // 1) ZIP
    const zip = buildZip([
        { name: 'tray_icon.png', buffer: trayBuffer },
        ...stickers.map(s => ({ name: s.name, buffer: s.buffer }))
    ])

    // 2) تشفير
    const enc = encryptWithInfo(zip, HKDF_STICKER_PACK)

    // 3) رفع
    if (typeof sock.waUploadToServer !== 'function') {
        throw new Error('الـsocket مش بيوفّر waUploadToServer')
    }

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-pack-'))
    let uploadResult = null
    try {
        const encPath = path.join(dir, 'pack.enc')
        await fs.writeFile(encPath, enc.encFile)

        uploadResult = await sock.waUploadToServer(encPath, {
            fileEncSha256B64: enc.fileEncSha256.toString('base64'),
            mediaType: 'sticker-pack',
            timeoutMs: 60_000
        })
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => { })
    }

    const mediaUrl = uploadResult?.url
    const directPath = uploadResult?.directPath
    if (!directPath) throw new Error('الرفع مرجّعش directPath — الحزمة مش هتشتغل')

    // 4) الرسالة
    const packMessage = proto.Message.StickerPackMessage.fromObject({
        stickerPackId: PACK_ID,
        name,
        publisher,
        packDescription: PACK_DESCRIPTION,
        trayIconFileName: 'tray_icon.png',
        stickerPackSize: stickers.length,
        stickerPackOrigin: 2,           // USER_CREATED
        url: mediaUrl || undefined,
        directPath,
        mediaKey: enc.mediaKey,
        fileSha256: enc.fileSha256,
        fileEncSha256: enc.fileEncSha256,
        fileLength: enc.fileLength,
        mediaKeyTimestamp: Math.floor(Date.now() / 1000),
        stickers: stickers.map(s => ({
            fileName: s.name,
            isAnimated: Boolean(s.isAnimated),
            emojis: s.emojis || [],
            accessibilityLabel: s.label || name,
            mimetype: s.mimetype || 'image/webp'
        }))
    })

    const generated = generateWAMessageFromContent(
        jid,
        { stickerPackMessage: packMessage },
        { userJid: sock.user?.id, ...(opts.quoted ? { quoted: opts.quoted } : {}) }
    )
    await sock.relayMessage(jid, generated.message, { messageId: generated.key.id })

    packState = { id: PACK_ID, sentAt: Date.now(), name, publisher, size: zip.length }
    return { id: generated.key.id, packBytes: zip.length, encBytes: enc.fileLength }
}

/**
 * بيبعت الحزمة **مرة واحدة بس** لكل تشغيل.
 * @returns {boolean} true لو اتبعتت دلوقتي
 */
export async function ensurePackSent(sock, jid, opts = {}) {
    if (packState) return false
    await sendStickerPack(sock, jid, opts)
    return true
}

/** نص الرسالة التوضيحية */
export function buildPackCaption() {
    return `🎨 *حزمة ملصقات جديدة!*

*${PACK_NAME}*
بواسطة *${PACK_PUBLISHER}*

📌 كل الملصقات اللي البوت بيعملها بتتجمع
تحت الاسم ده.

━━━━━━━━━━━━━━
⚡️ اكتب /make على أي فيديو فيه صوت`
}
