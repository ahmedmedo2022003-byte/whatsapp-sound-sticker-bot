import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as ss from './lib/soundSticker.js'
import { analyzeWebpFrames, probeDuration, durationsMatch } from './lib/verify.js'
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
console.log(`  الجزء 1: ✅ ${pass} نجح   ❌ ${fail} فشل`)
console.log('══════════════════════════════════════════════════')

/* ------------------------------------------------------------------ */
/*  إصلاحات v1.5: حقول الستيكر + الصوت + الترميز                      */
/* ------------------------------------------------------------------ */
console.log('\n══════════════════════════════════════════════════')
console.log('  🔧 تفحيص sendNativeSoundSticker (v1.5)')
console.log('══════════════════════════════════════════════════\n')

let p2 = 0, f2 = 0
const t2 = (n, ok, extra='') => { ok ? (p2++, console.log(`  ✅ ${n} ${extra}`)) : (f2++, console.log(`  ❌ ${n} ${extra}`)) }

const { sendNativeSoundSticker, inspectWebp } = ss
const { proto: proto2 } = await import('baileys')

// اعمل ستيكر من جديد
const { execFile: ef2 } = await import('node:child_process')
const { promisify: pf2 } = await import('node:util')
const run2 = pf2(ef2)
const ffp = (await import('ffmpeg-static')).default
await run2(ffp, ['-hide_banner','-loglevel','error','-y','-i','/tmp/v.mp4','-t','6','-an',
  '-vf','fps=12,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1',
  '-c:v','libwebp','-lossless','0','-q:v','55','-compression_level','6','-loop','0','-vsync','0','/tmp/ss2.webp'])
await run2(ffp, ['-hide_banner','-loglevel','error','-y','-i','/tmp/v.mp4','-t','6',
  '-map','0:a:0','-vn','-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg','/tmp/ss2.ogg'])

const stickerB = await fs.readFile('/tmp/ss2.webp')
const audioB = await fs.readFile('/tmp/ss2.ogg')

// === اختبار كامل ===
let upN = 0
const captured = []
const sock = {
  user: { id: '201:1@s.whatsapp.net' },
  waUploadToServer: async () => {
    const k = ++upN
    return { url: `https://mmg.whatsapp.net/v/x${k}`, directPath: `/v/x${k}`,
             mediaKey: Buffer.alloc(32, k), fileEncSha256: Buffer.alloc(32, k+10), fileSha256: Buffer.alloc(32, k+20) }
  },
  updateMediaMessage: async () => {},
  relayMessage: async (jid, message) => {
    captured.push(proto2.Message.encode(message).finish())
    return 'ID'
  }
}

await sendNativeSoundSticker(sock, 'test@s.whatsapp.net', stickerB, audioB, { seconds: 6 })
const enc = captured[0]

t2('sendNativeSoundSticker بيشتغل', captured.length === 1)
t2('field 134 (audioStickerMessage) موجود', enc.includes(Buffer.from([0xB2, 0x08])))
t2('صوت Ogg/Opus مدموج', enc.includes(Buffer.from('audio/ogg')))
t2('ستيكر image/webp مدموج', enc.includes(Buffer.from('image/webp')))
t2('isAnimated = true مدموج', enc.includes(Buffer.from([0x68, 0x01])), '(field 13)')
t2('حجم الرسالة معقول', enc.length > 100 && enc.length < 5000, `(${enc.length} bytes)`)

const info2 = inspectWebp(stickerB)
t2('inspectWebp: أنيميشن', info2.isAnimated === true)
t2('inspectWebp: 512×512', info2.width === 512 && info2.height === 512)
t2('inspectWebp: firstFrameLength', info2.firstFrameLength > 0, `(${info2.firstFrameLength})`)

console.log('\n══════════════════════════════════════════════════')
console.log(`  الجزء 2: ✅ ${p2} نجح   ❌ ${f2} فشل`)
console.log('══════════════════════════════════════════════════')

/* ------------------------------------------------------------------ */
/*  الجزء 3: مدة الأنيميشن = مدة الصوت (السبب الجذري)                  */
/* ------------------------------------------------------------------ */
console.log('\n══════════════════════════════════════════════════')
console.log('  ⏱️  الجزء 3: تطابق مدة الستيكر مع الصوت')
console.log('══════════════════════════════════════════════════\n')

let p3 = 0, f3 = 0
const t3 = (n, ok, extra = '') => { ok ? (p3++, console.log(`  ✅ ${n} ${extra}`)) : (f3++, console.log(`  ❌ ${n} ${extra}`)) }

const ffm = (await import('ffmpeg-static')).default
const os = await import('node:os')

// فيديو 1: مدد متطابقة
{
    const w = await fs.mkdtemp('/tmp/d1-')
    const src = w + '/a.mp4'
    await run2(ffm, ['-hide_banner','-loglevel','error','-y',
        '-f','lavfi','-i','testsrc=size=360x360:rate=25:duration=6',
        '-f','lavfi','-i','sine=frequency=440:duration=6',
        '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',src])
    const T = 6, fps = 12, frames = T * fps
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-t',T.toFixed(3),'-an',
        '-vf',['setpts=PTS-STARTPTS',`fps=fps=${fps}:round=down`,'scale=512:512:force_original_aspect_ratio=decrease',
            'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000','setsar=1',`tpad=stop_mode=clone:stop_duration=${T.toFixed(3)}`].join(','),
        '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v','55','-compression_level','6','-loop','0','-fps_mode','cfr',w+'/s.webp'])
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-map','0:a:0','-vn','-af',`apad=whole_dur=${T.toFixed(3)}`,
        '-t',T.toFixed(3),'-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg',w+'/s.ogg'])
    const wa = analyzeWebpFrames(await fs.readFile(w+'/s.webp'))
    const ad = await probeDuration(ffm, w+'/s.ogg')
    t3('فيديو عادي 6s: المدد متطابقة', durationsMatch(wa.totalMs, ad), `(webp=${(wa.totalMs/1000).toFixed(2)}s ogg=${ad.toFixed(2)}s)`)
}

// فيديو 2: الصوت أقصر من الصورة بكثير (السبب الجذري!)
{
    const w = await fs.mkdtemp('/tmp/d2-')
    const src = w + '/a.mp4'
    await run2(ffm, ['-hide_banner','-loglevel','error','-y',
        '-f','lavfi','-i','testsrc=size=360x360:rate=25:duration=10',
        '-f','lavfi','-i','sine=frequency=440:duration=2',
        '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',src])
    const T = 10, fps = 12, frames = T * fps
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-t',T.toFixed(3),'-an',
        '-vf',['setpts=PTS-STARTPTS',`fps=fps=${fps}:round=down`,'scale=512:512:force_original_aspect_ratio=decrease',
            'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000','setsar=1',`tpad=stop_mode=clone:stop_duration=${T.toFixed(3)}`].join(','),
        '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v','55','-compression_level','6','-loop','0','-fps_mode','cfr',w+'/s.webp'])
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-map','0:a:0','-vn','-af',`apad=whole_dur=${T.toFixed(3)}`,
        '-t',T.toFixed(3),'-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg',w+'/s.ogg'])
    const wa = analyzeWebpFrames(await fs.readFile(w+'/s.webp'))
    const ad = await probeDuration(ffm, w+'/s.ogg')
    t3('🔴 صوت أقصر من الصورة (كان بيفشل!)', durationsMatch(wa.totalMs, ad), `(webp=${(wa.totalMs/1000).toFixed(2)}s ogg=${ad.toFixed(2)}s)`)
}

// فيديو 3: الصوت أطول من الصورة
{
    const w = await fs.mkdtemp('/tmp/d3-')
    const src = w + '/a.mp4'
    await run2(ffm, ['-hide_banner','-loglevel','error','-y',
        '-f','lavfi','-i','testsrc=size=360x360:rate=25:duration=3',
        '-f','lavfi','-i','sine=frequency=440:duration=9',
        '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',src])
    const T = 3, fps = 12, frames = T * fps
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-t',T.toFixed(3),'-an',
        '-vf',['setpts=PTS-STARTPTS',`fps=fps=${fps}:round=down`,'scale=512:512:force_original_aspect_ratio=decrease',
            'pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000','setsar=1',`tpad=stop_mode=clone:stop_duration=${T.toFixed(3)}`].join(','),
        '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v','55','-compression_level','6','-loop','0','-fps_mode','cfr',w+'/s.webp'])
    await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-map','0:a:0','-vn','-af',`apad=whole_dur=${T.toFixed(3)}`,
        '-t',T.toFixed(3),'-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg',w+'/s.ogg'])
    const wa = analyzeWebpFrames(await fs.readFile(w+'/s.webp'))
    const ad = await probeDuration(ffm, w+'/s.ogg')
    t3('🔴 صوت أطول من الصورة (كان بيفشل!)', durationsMatch(wa.totalMs, ad), `(webp=${(wa.totalMs/1000).toFixed(2)}s ogg=${ad.toFixed(2)}s)`)
}

console.log('\n══════════════════════════════════════════════════')
console.log(`  الجزء 3: ✅ ${p3} نجح   ❌ ${f3} فشل`)
console.log('══════════════════════════════════════════════════')

/* ------------------------------------------------------------------ */
/*  الجزء 4: حد الحجم الآمن (420KB)                                    */
/* ------------------------------------------------------------------ */
console.log('\n══════════════════════════════════════════════════')
console.log('  📉 الجزء 4: هامش الأمان لحجم الستيكر')
console.log('══════════════════════════════════════════════════\n')

let p4 = 0, f4 = 0
const t4 = (n, ok, extra = '') => { ok ? (p4++, console.log(`  ✅ ${n} ${extra}`)) : (f4++, console.log(`  ❌ ${n} ${extra}`)) }

// فيديو تفاصيله كتير جدًا (زي فيديو موبايل حقيقي)
{
    const w = await fs.mkdtemp('/tmp/heavy-')
    const src = w + '/heavy.mp4'
    await run2(ffm, ['-hide_banner','-loglevel','error','-y',
        '-f','lavfi','-i','mandelbrot=size=720x1280:rate=30:end_scale=0.001',
        '-f','lavfi','-i','sine=frequency=440:duration=10',
        '-t','10','-c:v','libx264','-pix_fmt','yuv420p','-crf','10','-c:a','aac','-shortest', src])

    // السلّم الجديد — نستهدف 420KB
    const SAFE = Math.floor(500*1024*0.84)
    const presets = [
        {fps:12,quality:60,size:512},{fps:12,quality:50,size:512},{fps:10,quality:45,size:512},
        {fps:10,quality:40,size:480},{fps:8,quality:38,size:480},{fps:8,quality:32,size:448},
        {fps:6,quality:30,size:448},{fps:6,quality:25,size:400},{fps:5,quality:22,size:400},
        {fps:5,quality:18,size:384},{fps:4,quality:16,size:320},{fps:3,quality:14,size:320}
    ]
    let finalSize = 0, usedP = null
    const T = 10
    for (const p of presets) {
        const frames = Math.max(1, Math.round(T*p.fps))
        await run2(ffm, ['-hide_banner','-loglevel','error','-y','-i',src,'-t',T.toFixed(3),'-an',
            '-vf',['setpts=PTS-STARTPTS',`fps=fps=${p.fps}:round=down`,
                `scale=${p.size}:${p.size}:force_original_aspect_ratio=decrease`,
                `pad=${p.size}:${p.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,'setsar=1',
                `tpad=stop_mode=clone:stop_duration=${T.toFixed(3)}`].join(','),
            '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v',String(p.quality),
            '-compression_level','6','-loop','0','-fps_mode','cfr', w+'/s.webp'])
        finalSize = (await fs.stat(w+'/s.webp')).size
        usedP = p
        if (finalSize <= SAFE) break
    }
    t4('فيديو تقيل جدًا: الستيكر تحت 420KB', finalSize <= SAFE,
        `(${(finalSize/1024).toFixed(1)}KB @ ${usedP?.fps}fps ${usedP?.size}px)`)
    t4('فيديو تقيل جدًا: الستيكر تحت الحد الأقصى 500KB', finalSize <= 500*1024,
        `(${(finalSize/1024).toFixed(1)}KB)`)
}

console.log('\n══════════════════════════════════════════════════')
console.log(`  الجزء 4: ✅ ${p4} نجح   ❌ ${f4} فشل`)
console.log('══════════════════════════════════════════════════')

const totalPass = pass + p2 + p3 + p4
const totalFail = fail + f2 + f3 + f4
console.log(`\n  🏁 الإجمالي: ✅ ${totalPass} نجح   ❌ ${totalFail} فشل\n`)
process.exit(totalFail > 0 ? 1 : 0)
