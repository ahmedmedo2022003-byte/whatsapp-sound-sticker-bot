import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { analyzeWebpFrames, probeDuration, durationsMatch } from './lib/verify.js'
const run = promisify(execFile)
const FF = 'node_modules/ffmpeg-static/ffmpeg'

async function getMediaInfo(p) {
  let e=''
  try { await run(FF,['-hide_banner','-i',p],{timeout:30000}) } catch(x){ e=String(x?.stderr||'') }
  const dm = e.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  let duration=0
  if(dm){const[,h,m,s]=dm;duration=+h*3600+ +m*60+ +s}
  return { duration, hasAudio:/Stream #\d+:\d+.*: Audio:/.test(e), hasVideo:/Stream #\d+:\d+.*: Video:/.test(e), stderr:e }
}

async function encode(inputPath, workDir, duration) {
  const stickerPath = workDir+'/s.webp', audioPath = workDir+'/s.ogg'
  const TARGET = Math.max(0.5, Number(duration.toFixed(3)))
  const presets = [{fps:12,q:55},{fps:10,q:45},{fps:8,q:35},{fps:6,q:28},{fps:5,q:20}]
  let size=0, usedFps=0, errors=[]
  for (const p of presets) {
    const frames = Math.max(1, Math.round(TARGET * p.fps))
    try {
      await run(FF, ['-hide_banner','-loglevel','error','-y','-i',inputPath,'-t',TARGET.toFixed(3),'-an',
        '-vf',['setpts=PTS-STARTPTS',`fps=fps=${p.fps}:round=down`,
          'scale=512:512:force_original_aspect_ratio=decrease','pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000','setsar=1',
          `tpad=stop_mode=clone:stop_duration=${TARGET.toFixed(3)}`].join(','),
        '-frames:v',String(frames),'-c:v','libwebp','-lossless','0','-q:v',String(p.q),
        '-compression_level','6','-loop','0','-fps_mode','cfr', stickerPath])
      size = (await fs.stat(stickerPath)).size
      usedFps = p.fps
      if (size <= 500*1024) break
    } catch(e) { errors.push(`fps=${p.fps}: ${String(e.message).slice(0,80)}`) }
  }
  await run(FF, ['-hide_banner','-loglevel','error','-y','-i',inputPath,'-map','0:a:0','-vn',
    '-af',`apad=whole_dur=${TARGET.toFixed(3)}`,'-t',TARGET.toFixed(3),
    '-c:a','libopus','-b:a','32k','-ac','1','-ar','48000','-application','audio','-f','ogg', audioPath])
  return { stickerPath, audioPath, size, usedFps, TARGET, errors }
}

console.log('═══════════════════════════════════════════════════════')
console.log('  🔥 الحالات الصعبة (زي فيديو تليجرام)')
console.log('═══════════════════════════════════════════════════════\n')

const files = ['6-big-high','7-lowrate','8-slowfps','9-hevc']
let ok=0, bad=0

for (const f of files) {
  const src = `/tmp/tg/${f}.mp4`
  const info = await getMediaInfo(src)
  const dur = Math.min(info.duration, 10)
  const work = await fs.mkdtemp('/tmp/tg2-')
  const sz = (await fs.stat(src)).size
  console.log(`${f}:  ${(sz/1024/1024).toFixed(2)}MB | ${info.duration.toFixed(2)}s`)

  try {
    const r = await encode(src, work, dur)
    const w = analyzeWebpFrames(await fs.readFile(r.stickerPath))
    const ad = await probeDuration(FF, r.audioPath)
    const webpDur = w.totalMs/1000
    const match = durationsMatch(w.totalMs, ad)
    const sizeOk = r.size <= 500*1024

    console.log(`  ستيكر: ${(r.size/1024).toFixed(1)}KB @ ${r.usedFps}fps ${sizeOk?'✅':'❌ كبير'}`)
    console.log(`  WebP ${w.frames} إطار = ${webpDur.toFixed(2)}s | OGG ${ad.toFixed(2)}s`)
    console.log(`  متطابقة: ${match?'✅':'❌'}`)
    if (r.errors.length) console.log(`  أخطاء: ${r.errors.join(' | ')}`)

    if (match && sizeOk) { ok++; console.log('  ✅ شغال\n') }
    else { bad++; console.log('  ❌ مش شغال\n') }
  } catch (e) {
    bad++
    console.log(`  ❌ خطأ: ${e.message.slice(0,150)}\n`)
  }
}

console.log('═══════════════════════════════════════════════════════')
console.log(`  ✅ ${ok} شغال   ❌ ${bad} مش شغال`)
