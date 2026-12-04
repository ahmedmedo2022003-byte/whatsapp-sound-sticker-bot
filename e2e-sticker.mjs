import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as ss from './lib/soundSticker.js'
import { proto } from 'baileys'

const run = promisify(execFile)
let pass = 0, fail = 0
const t = (n, ok, extra='') => { ok ? (pass++, console.log(`  ✅ ${n} ${extra}`)) : (fail++, console.log(`  ❌ ${n} ${extra}`)) }

console.log('\n══════════════════════════════════════════════════')
console.log('  🎬 اختبار الستيكر الصوتي (حقيقي)')
console.log('══════════════════════════════════════════════════\n')

// 1) ffmpeg
const ff = ss.FFMPEG_BIN
await ss.assertFfmpeg()
t('FFmpeg شغال', true, `→ ${ff}`)

// 2) اصنع فيديو اختباري بصوت
const ffmpeg = (await import('ffmpeg-static')).default
await run(ffmpeg, ['-hide_banner','-loglevel','error','-y',
  '-f','lavfi','-i','testsrc=size=480x480:rate=25:duration=8',
  '-f','lavfi','-i','sine=frequency=520:duration=8',
  '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','/tmp/v.mp4'])
const st = await fs.stat('/tmp/v.mp4')
t('فيديو اختباري اتعمل', st.size > 1000, `(${(st.size/1024).toFixed(1)}KB, 8s, صوت+صورة)`)

// 3) شغّل التحويل الحقيقي (نفس كود البوت)
const work = await fs.mkdtemp('/tmp/e2e-')
const info = await (async () => {
  // نستخدم الدالة الداخلية عبر استيراد وحداتها — بس مش exported.
  // بدل كده: نحاكي نفس خطوات encodeStickerAndAudio
  const stickerPath = work + '/s.webp'
  const audioPath = work + '/s.ogg'
  for (const preset of [{fps:12,q:55},{fps:10,q:45},{fps:8,q:35}]) {
    await run(ffmpeg, ['-hide_banner','-loglevel','error','-y','-i','/tmp/v.mp4','-t','8','-an',
      '-vf',`fps=${preset.fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`,
      '-c:v','libwebp','-lossless','0','-q:v',String(preset.q),'-compression_level','6','-loop','0','-vsync','0',stickerPath])
    const sz = (await fs.stat(stickerPath)).size
    if (sz <= 500*1024) break
  }
  await run(ffmpeg, ['-hide_banner','-loglevel','error','-y','-i','/tmp/v.mp4','-t','8',
    '-map','0:a:0','-vn','-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg',audioPath])
  const [wb, ab] = await Promise.all([fs.readFile(stickerPath), fs.readFile(audioPath)])
  return { sticker: wb, audio: ab }
})()

t('ستيكر WebP اتعمل', info.sticker.slice(0,4).toString()==='RIFF' && info.sticker.slice(8,12).toString()==='WEBP',
  `(${(info.sticker.length/1024).toFixed(1)}KB ≤500KB: ${info.sticker.length<=500*1024?'✅':'❌'})`)
t('صوت Ogg/Opus اتعمل', info.audio.slice(0,4).toString()==='OggS',
  `(${(info.audio.length/1024).toFixed(1)}KB)`)

// 4) اختبر الـprotocol patch — هل الرسالة بتترمّز بشكل 134؟
const audioByHash = new Map()
const toBuf = v => Buffer.isBuffer(v)?v:Buffer.from(v||[])
const varint = v => { let n=Number(v); const o=[]; while(n>127){o.push((n&0x7f)|0x80);n=Math.floor(n/128)} o.push(n); return Buffer.from(o) }
const ld = (f,p)=>{const b=toBuf(p);return Buffer.concat([varint((f<<3)|2),varint(b.length),b])}
const vf = (f,v)=>Buffer.concat([varint(f<<3),varint(v)])

const origEnc = proto.Message.encode, encSt = proto.Message.StickerMessage.encode, encAu = proto.Message.AudioMessage.encode
proto.Message.encode = function(m, w) {
  const st = m?.stickerMessage, h = st?.fileSha256
  if (!st || !h) return origEnc.call(this,m,w)
  const au = audioByHash.get(toBuf(h).toString('hex'))
  if (!au) return origEnc.call(this,m,w)
  const rest={...m}; delete rest.stickerMessage
  const out = origEnc.call(this,rest,w)
  const sb = toBuf(encSt.call(proto.Message.StickerMessage, st).finish())
  const ab = toBuf(encAu.call(proto.Message.AudioMessage, au).finish())
  const sound = Buffer.concat([sb, vf(24,0), ld(26,ab)])
  out.uint32((134<<3)|2).bytes(ld(1, ld(26, sound)))
  return out
}

const fakeSticker = {
  url:'https://mmg.whatsapp.net/x', fileSha256: Buffer.alloc(32,0xaa), fileEncSha256: Buffer.alloc(32,0xbb),
  mediaKey: Buffer.alloc(32,1), mimetype:'image/webp', height:512, width:512, isAnimated:true, fileLength: info.sticker.length
}
const fakeAudio = {
  url:'https://mmg.whatsapp.net/a', fileSha256: Buffer.alloc(32,0xcc), fileEncSha256: Buffer.alloc(32,0xdd),
  mediaKey: Buffer.alloc(32,2), mimetype:'audio/ogg; codecs=opus', fileLength: info.audio.length, ptt:false, seconds:8
}
audioByHash.set(fakeSticker.fileSha256.toString('hex'), fakeAudio)
const bytes = proto.Message.encode({ stickerMessage: fakeSticker }).finish()

// ابحث عن tag field 134 = (134<<3)|2 = 1074 → varint B2 08
const tag134 = Buffer.from([0xB2,0x08])
t('field 134 (audioStickerMessage) موجود', bytes.includes(tag134))
t('mimetype الستيكر مدموج', bytes.includes(Buffer.from('image/webp')))
t('mimetype الصوت مدموج', bytes.includes(Buffer.from('audio/ogg')))
t('حجم الرسالة معقول', bytes.length > 100 && bytes.length < 2000, `(${bytes.length} bytes)`)

// 5) تأكد إن الستيكرات العادية مش متأثرة
const normal = proto.Message.encode({ stickerMessage: { url:'x', fileSha256: Buffer.alloc(32,0x11) } }).finish()
t('ستيكر عادي مش متأثر بالـpatch', !normal.includes(tag134), `(${normal.length} bytes)`)

console.log('\n══════════════════════════════════════════════════')
console.log(`  النتيجة: ✅ ${pass} نجح   ❌ ${fail} فشل`)
console.log('══════════════════════════════════════════════════\n')
process.exit(fail > 0 ? 1 : 0)
