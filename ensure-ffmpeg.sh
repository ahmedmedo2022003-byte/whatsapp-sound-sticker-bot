#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════
#  ensure-ffmpeg.sh — بيتأكد إن ffmpeg موجود قبل تشغيل البوت
#
#  ليه ده مهم؟
#    ffmpeg-static حزمة اختيارية، وممكن ما تتسطبّش على منصات
#    الاستضافة (زي npm install --omit=optional). لو ffmpeg مش
#    موجود في النظام كمان، البوت بيقلع عادي بس كل ستيكر بيفشل
#    بـ"sand spawn ffmpeg ENOENT" — أخطاء غامضة للمستخدم.
#
#  اللي بيعمله:
#    1. لو ffmpeg موجود (PATH أو ffmpeg-static أو FFMPEG_PATH) → تمام
#    2. لو مش موجود → ينزّل نسخة ثابتة من johnvansickle.com
#    3. لو فشل التنزيل → يطبع سبب واضح بدل ما يفشل بصمت
#
#  الحجم: ~78MB. على Bot-Hosting عندك 512MB، فده مقبول.
#
#  الاستخدام في start command:
#     node ensure-ffmpeg.mjs && node index.js
# ════════════════════════════════════════════════════════════════════
set -u

echo "[ffmpeg] 🔍 بدور على ffmpeg..."

# ── 1) PATH ──
if command -v ffmpeg > /dev/null 2>&1; then
    echo "[ffmpeg] ✅ موجود في النظام: $(command -v ffmpeg)"
    echo "[ffmpeg]    $(ffmpeg -version 2>/dev/null | head -1)"
    exit 0
fi

# ── 2) ffmpeg-static ──
if [ -f "node_modules/ffmpeg-static/ffmpeg" ]; then
    echo "[ffmpeg] ✅ موجود في ffmpeg-static"
    chmod +x node_modules/ffmpeg-static/ffmpeg 2>/dev/null || true
    exit 0
fi

# ── 3) FFMPEG_PATH ──
if [ -n "${FFMPEG_PATH:-}" ] && [ -x "${FFMPEG_PATH}" ]; then
    echo "[ffmpeg] ✅ من FFMPEG_PATH: $FFMPEG_PATH"
    exit 0
fi

# ── 4) ننزّل نسخة ثابتة ──
echo "[ffmpeg] ⬇️  مش موجود — بنزّل نسخة ثابتة..."

ARCH=$(uname -m)
case "$ARCH" in
    x86_64|amd64) ARCH_TAG="amd64" ;;
    aarch64|arm64) ARCH_TAG="arm64" ;;
    armv7l|armv7) ARCH_TAG="armhf" ;;
    *)
        echo "[ffmpeg] ❌ معمارية مش مدعومة: $ARCH"
        echo "[ffmpeg]    نزّل ffmpeg يدويًا وحط المسار في FFMPEG_PATH"
        exit 1
        ;;
esac

URL="https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${ARCH_TAG}-static.tar.xz"
TMP="$(pwd)/.ffmpeg-dl-$$"   # جوه المشروع مش /tmp — /tmp بيتمسح بين المحاولات
mkdir -p "$TMP"

echo "[ffmpeg]    $URL"

if command -v curl > /dev/null 2>&1; then
    curl -fsSL --retry 3 --connect-timeout 20 -o "$TMP/ff.tar.xz" "$URL" || DOWNLOAD_FAIL=1
elif command -v wget > /dev/null 2>&1; then
    wget -q --tries=3 -O "$TMP/ff.tar.xz" "$URL" || DOWNLOAD_FAIL=1
else
    DOWNLOAD_FAIL=1
fi

if [ "${DOWNLOAD_FAIL:-0}" = "1" ] || [ ! -s "$TMP/ff.tar.xz" ]; then
    echo "[ffmpeg] ❌ التنزيل فشل"
    rm -rf "$TMP"
    echo ""
    echo "  الحلول:"
    echo "    1. أعد تثبيت الحزم كاملة:  npm install --include=optional"
    echo "    2. أو نزّل ffmpeg وحط المسار:  FFMPEG_PATH=/path/to/ffmpeg"
    exit 1
fi

echo "[ffmpeg] 📦 بنفك الضغط..."
tar -xJf "$TMP/ff.tar.xz" -C "$TMP" 2>/dev/null || {
    echo "[ffmpeg] ❌ فك الضغط فشل (محتاج xz-utils)"
    rm -rf "$TMP"
    exit 1
}

FF_DIR=$(find "$TMP" -maxdepth 1 -type d -name "ffmpeg-*" | head -1)
if [ -z "$FF_DIR" ] || [ ! -f "$FF_DIR/ffmpeg" ]; then
    echo "[ffmpeg] ❌ الملف مش موجود بعد فك الضغط"
    rm -rf "$TMP"
    exit 1
fi

mkdir -p bin
cp "$FF_DIR/ffmpeg" bin/ffmpeg
chmod +x bin/ffmpeg
rm -rf "$TMP"

if ./bin/ffmpeg -version > /dev/null 2>&1; then
    echo "[ffmpeg] ✅ اتسطّب: $(./bin/ffmpeg -version | head -1 | cut -d' ' -f3)"
    echo "[ffmpeg]    المسار: $(pwd)/bin/ffmpeg"
    echo ""
    # ✅ البوت بيلاقي ./bin/ffmpeg لوحده — مش محتاج أي إعداد.
    # (كانت الرسالة هنا بتقول «حط FFMPEG_PATH» وده كان بيضلّل المستخدم
    #  ويخليه يعدّل متغيرات من غير داعي.)
    echo "[ffmpeg]    ✅ البوت بيلاقيه تلقائيًا — مش محتاج أي إعداد."
    exit 0
else
    echo "[ffmpeg] ❌ الملف مش بيشتغل على النظام ده"
    exit 1
fi
