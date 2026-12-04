#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════
#  test-cloudshell.sh — جرّب البوت فورًا على Google Cloud Shell
#
#  الاستخدام:
#     bash <(curl -fsSL https://raw.githubusercontent.com/ahmedmedo2022003-byte/whatsapp-sound-sticker-bot/main/test-cloudshell.sh)
#
#  ⚠️ Cloud Shell مش سيرفر دائم! بيقفل بعد 12 ساعة كحد أقصى
#     وبعد 20-40 دقيقة من عدم الاستخدام. للاختبار بس.
# ════════════════════════════════════════════════════════════
set -e

REPO="https://github.com/ahmedmedo2022003-byte/whatsapp-sound-sticker-bot.git"
DIR="$HOME/whatsapp-sound-sticker-bot"
PHONE="${PHONE_NUMBER:-201279113055}"

# ⚠️ مهم: قبل أي حاجة، اطلع من أي مجلد ممسوح.
# لو المستخدم عمل  rm -rf ~/whatsapp-sound-sticker-bot  وهو جواه،
# الـshell بيفضل معلّق في مجلد مش موجود و git/npm بيفشلوا بـ
# "getcwd: cannot access parent directories".
cd "$HOME" 2>/dev/null || cd / 2>/dev/null || true

echo ""
echo "════════════════════════════════════════"
echo "  🧪 اختبار البوت على Cloud Shell"
echo "════════════════════════════════════════"
echo ""
echo "  ⚠️  ده للاختبار — Cloud Shell مش سيرفر دائم"
echo "      (12 ساعة كحد أقصى)"
echo ""

# ── 1. ffmpeg ──
echo "[1/4] 📦 تثبيت ffmpeg..."
if ! command -v ffmpeg > /dev/null 2>&1; then
    sudo apt-get update -qq 2>/dev/null || true
    sudo apt-get install -y -qq ffmpeg 2>/dev/null || true
fi
if command -v ffmpeg > /dev/null 2>&1; then
    echo "       ✅ $(ffmpeg -version 2>/dev/null | head -1 | cut -d' ' -f3)"
else
    echo "       ❌ فشل التثبيت"
    exit 1
fi

# ── 2. Node ──
echo "[2/4] 🟢 Node..."
NEED_NODE=0
if ! command -v node > /dev/null 2>&1; then
    NEED_NODE=1
else
    NODE_MAJOR=$(node -v | cut -d. -f1 | tr -d 'v')
    if [ "$NODE_MAJOR" -lt 20 ]; then NEED_NODE=1; fi
fi
if [ "$NEED_NODE" = "1" ]; then
    echo "       تنزيل Node 20..."
    curl -fsSL https://deb.nodesource.com/setup_20.x 2>/dev/null | sudo -E bash - > /dev/null 2>&1 || true
    sudo apt-get install -y -qq nodejs > /dev/null 2>&1 || true
fi
echo "       ✅ node $(node -v)"

# ── 3. البوت ──
echo "[3/4] 📥 تنزيل البوت..."
if [ -d "$DIR/.git" ]; then
    if ! ( cd "$DIR" && git pull -q origin main 2>/dev/null ); then
        echo "       تحديث فشل — إعادة استنساخ نظيف"
        cd "$HOME"
        rm -rf "$DIR"
        git clone -q "$REPO" "$DIR"
    fi
else
    rm -rf "$DIR"
    git clone -q "$REPO" "$DIR"
fi
cd "$DIR" || { echo "❌ مش قادر أدخل $DIR"; exit 1; }
npm install --omit=dev --no-audit --no-fund > /dev/null 2>&1
echo "       ✅ جاهز"

# ── 4. تشغيل ──
echo "[4/4] 🚀 تشغيل..."
echo ""
echo "════════════════════════════════════════"
echo "  📋 هيطلعلك كود الربط بعد 5 ثواني"
echo "════════════════════════════════════════"
echo ""

cd "$DIR"
PHONE_NUMBER="$PHONE" \
FFMPEG_STATIC_SKIP=1 \
HEALTH_PORT=8080 \
KEEP_ALIVE_SEC=300 \
WEBP_LEVEL=1 \
SIGNATURE=false \
STICKER_PACK_ENABLED=false \
exec node index.js
