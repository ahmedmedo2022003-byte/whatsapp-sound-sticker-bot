#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════
#  🚀 start.sh — التشغيل الكامل على Bot-Hosting
#
#  المشكلة اللي بيحلها:
#    في لوحة Bot-Hosting، لما تلزق عدة أوامر في سطر واحد:
#      cd ~ && rm -rf ... git clone ... && npm install && node index.js
#    البلوكر بيلخبطهم والـrm بيلع الباقي — زي اللي حصل في الكونسول:
#      "rm: unrecognized option '--omit=dev'"
#
#  الحل: أمر واحد بس تنفذه — وده اللي بيتولى الباقي كله لوحده.
#
#  الاستخدام:
#      ./start.sh          ← تثبيت كامل ثم تشغيل
#      ./start.sh install  ← التثبيت بس (من غير تشغيل)
#      ./start.sh run      ← التشغيل بس (بعد التثبيت مرة)
# ════════════════════════════════════════════════════════════════════

# ⚠️ set -e عشان أي خطأ يوقف فورًا بدل ما يكمل بحالة غلط
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

MODE="${1:-all}"

echo ""
echo "═══════════════════════════════════════════════════════"
echo "  🎬 WhatsApp Bot — التشغيل"
echo "  📂 المجلد: $ROOT"
echo "  🐍 Node:   $(node -v 2>/dev/null || echo 'مش موجود')"
echo "  📦 npm:    $(npm -v 2>/dev/null || echo 'مش موجود')"
echo "═══════════════════════════════════════════════════════"
echo ""

# ─── فحص Node ───
if ! command -v node > /dev/null 2>&1; then
    echo "❌ Node مش متسطّب. المنصة دي المفروض تكون عندها Node."
    exit 1
fi

NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
if [ "$NODE_MAJOR" -lt 20 ]; then
    echo "⚠️  Node $NODE_MAJOR قديم — البوت محتاج 20 أو أعلى."
    echo "   شوف إعدادات المنصة وغيّر نسخة Node."
fi

# ══════════════════════════════════════════════════════════
#  التثبيت
# ══════════════════════════════════════════════════════════
do_install() {
    echo "───── ١) تثبيت الحزم ─────"

    # لو node_modules موجود ومظبوط، منعيدش التثبيت (بيوفّر ٢-٣ دقايق)
    if [ -d node_modules ] && [ -f node_modules/baileys/package.json ]; then
        echo "✅ الحزم متسطّبة خلاص — منعيدش التثبيت"
    else
        echo "⏳ بنسطّب... (ممكن تاخد دقيقتين)"

        # بنجرّب التثبيت الكامل الأول — ffmpeg-static بيجي معاه
        if npm install --no-audit --no-fund 2>&1 | tail -5; then
            echo "✅ التثبيت تم"
        else
            echo "⚠️  التثبيت الكامل فشل — بنجرّب من غير الاختياري"
            npm install --omit=dev --no-audit --no-fund 2>&1 | tail -5 || {
                echo "❌ npm install فشل تمامًا"
                exit 1
            }
        fi
    fi

    echo ""
    echo "───── ٢) فحص ffmpeg ─────"
    chmod +x ./ensure-ffmpeg.sh 2>/dev/null || true
    if ! ./ensure-ffmpeg.sh; then
        echo ""
        echo "⚠️  ffmpeg مش موجود — الستيكرات مش هتشتغل."
        echo "   بس البوت هيفتح والتذكيرات هتشتغل عادي."
        echo "   نزّله بعدين بـ: ./ensure-ffmpeg.sh"
    fi
}

# ══════════════════════════════════════════════════════════
#  التشغيل
# ══════════════════════════════════════════════════════════
do_run() {
    echo ""
    echo "───── ٣) تشغيل البوت ─────"
    echo "   💡 الأوامر: /hello /menu /make /exam /exams /remind /groups"
    echo ""

    # نسخة .env لو مش موجودة
    if [ ! -f .env ] && [ -f .env.example ]; then
        echo "📄 مفيش .env — بنسخه من .env.example"
        cp .env.example .env
    fi

    exec node index.js
}

case "$MODE" in
    install)
        do_install
        echo ""
        echo "✅ التثبيت خلص. شغّل بـ: ./start.sh run"
        ;;
    run)
        do_run
        ;;
    all|*)
        do_install
        do_run
        ;;
esac
