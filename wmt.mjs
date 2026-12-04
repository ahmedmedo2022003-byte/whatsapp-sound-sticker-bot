import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import { inspectWebp } from './lib/soundSticker.js'
const run = promisify(execFile)
const FF = 'node_modules/ffmpeg-static/ffmpeg'

// فيديو 8 ثواني 720x1280 مع صوت (نفس ظروف فيديو المستخدم)
await run(FF,['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=720x1280:rate=30:duration=8',
  '-f','lavfi','-i','sine=frequency=440:duration=8','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest','/tmp/wm-in.mp4'])

const TARGET = 8.0
const frames = Math.round(TARGET*12)
const dim = 512
const base = ['setpts=PTS-STARTPTS','fps=fps=12:round=down',
  `scale=${dim}:${dim}:force_original_aspect_ratio=decrease`,
  `pad=${dim}:${dim}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,'setsar=1',
  `tpad=stop_mode=clone:stop_duration=${TARGET.toFixed(3)}`].join(',')

const t0 = Date.now()
await run(FF,['-hide_banner','-loglevel','error','-y','-i','/tmp/wm-in.mp4','-i','assets/watermark.png',
  '-t',TARGET.toFixed(3),'-an',
  '-filter_complex',`${base}[base];[1:v]scale=198:-1[wm];[base][wm]overlay=W-w-12:H-h-12:format=auto:eof_action=repeat`,
  '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v','55','-compression_level','6','-loop','0','-fps_mode','cfr','/tmp/wm-out.webp'])
const t1 = Date.now()

const st = await fs.stat('/tmp/wm-out.webp')
const buf = await fs.readFile('/tmp/wm-out.webp')
const info = inspectWebp(buf)

// احسب عدد الإطارات من ANMF
let n = 0, idx = 0
while ((idx = buf.indexOf(Buffer.from('ANMF'), idx)) !== -1) { n++; idx += 4 }
let total = 0
idx = 0
while ((idx = buf.indexOf(Buffer.from('ANMF'), idx)) !== -1) {
  total += buf.readUIntLE(idx+20,3); idx += 4
}

console.log('⏱️  وقت الترميز:', (t1-t0),'ms')
console.log('📦 الحجم:', (st.size/1024).toFixed(1)+'KB')
console.log('🔍 inspectWebp:', JSON.stringify(info))
console.log('🎞️  عدد الإطارات:', n, '(متوقع', frames+')')
console.log('⏳ المدة:', (total/1000).toFixed(3)+'s (متوقع', TARGET.toFixed(3)+')')
console.log(n === frames ? '✅ عدد الإطارات صح' : '❌ عدد الإطارات غلط')
console.log(Math.abs(total/1000 - TARGET) < 0.05 ? '✅ المدة صح' : '❌ المدة غلط')

// استخرج أول إطار للمعاينة
await run(FF,['-hide_banner','-loglevel','error','-y','-i','/tmp/wm-out.webp','-vframes','1','/tmp/wm-frame.png'])
