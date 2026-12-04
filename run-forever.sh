#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════
#  run-forever.sh — يخلي البوت يشتغل من غير توقف
#
#  بيشتغل في أي مكان: Termux · Cloud Shell · VPS · أي لينكس
#
#  بيعمل حاجتين:
#    1. لو node وقع لأي سبب → يرجّعه تلقائيًا
#    2. بيسجّل كل حاجة في bot.log عشان تعرف حصل إيه
#
#  الاستخدام:
#     ./run-forever.sh
#
#  الإيقاف:
#     Ctrl+C   أو   ./run-forever.sh stop
# ════════════════════════════════════════════════════════════════════
set -u

cd "$(dirname "$0")" || exit 1

PID_FILE=".forever.pid"
LOG_FILE="bot.log"
MAX_LOG_BYTES=$((5 * 1024 * 1024))   # 5MB — نلفّه لو كبر

# ── إيقاف ──
if [ "${1:-}" = "stop" ]; then
    if [ -f "$PID_FILE" ]; then
        PID=$(cat "$PID_FILE" 2>/dev/null)
        if [ -n "${PID:-}" ] && kill -0 "$PID" 2>/dev/null; then
            echo "🛑 إيقاف البوت (PID $PID)..."
            kill -TERM "$PID" 2>/dev/null || true
            sleep 2
            kill -KILL "$PID" 2>/dev/null || true
        fi
        rm -f "$PID_FILE"
    fi
    echo "✅ متوقف"
    exit 0
fi

# ── نظافة عند الخروج ──
cleanup() {
    if [ -f "$PID_FILE" ]; then
        CHILD=$(cat "$PID_FILE" 2>/dev/null)
        [ -n "${CHILD:-}" ] && kill -TERM "$CHILD" 2>/dev/null || true
        rm -f "$PID_FILE"
    fi
    echo ""
    echo "[forever] 🛑 اتقفل — البوت هيتوقف"
    exit 0
}
trap cleanup INT TERM

# ── ⚠️ المنصات اللي بتعمل restart بنفسها ──
# Bot-Hosting · Render · Railway · Fly · Koyeb بيعيدوا تشغيل البوت
# تلقائيًا لو وقع. لو شغّلنا run-forever فوقيهم، هيبقى فيه طبقتين
# إعادة تشغيل وهنستهلك الموارد على الفاضي.
if [ "${SERVER_PORT:-}" != "" ] || [ "${RENDER:-}" != "" ] || [ "${RAILWAY_ENVIRONMENT:-}" != "" ] || [ "${FLY_APP_NAME:-}" != "" ]; then
    echo "[forever] ☁️  المنصة بتعمل restart تلقائي — تشغيل مباشر"
    exec node index.js
fi

# ── Termux: منع النوم ──
if command -v termux-wake-lock > /dev/null 2>&1; then
    termux-wake-lock 2>/dev/null || true
    echo "[forever] 📱 Termux: شاشة مش هتنام"
fi

# ── نظّف القفل القديم لو العملية مش شغالة ──
if [ -f ".bot.lock" ]; then
    OLD=$(cat ".bot.lock" 2>/dev/null)
    if [ -n "${OLD:-}" ] && ! kill -0 "$OLD" 2>/dev/null; then
        rm -f ".bot.lock"
        echo "[forever] 🧹 نظفت قفل قديم (PID $OLD)"
    fi
fi

echo "[forever] ♾️  التشغيل المستمر بدأ"
echo "[forever] 📄 السجل: $LOG_FILE"
echo ""

ATTEMPT=0

while true; do
    ATTEMPT=$((ATTEMPT + 1))

    # لف السجل لو كبر
    if [ -f "$LOG_FILE" ]; then
        SIZE=$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)
        if [ "$SIZE" -gt "$MAX_LOG_BYTES" ]; then
            mv "$LOG_FILE" "$LOG_FILE.old" 2>/dev/null || true
        fi
    fi

    echo "[forever] ── محاولة $ATTEMPT · $(date '+%Y-%m-%d %H:%M:%S') ──" | tee -a "$LOG_FILE"

    # ⚠️ باچ مهم: لازم node يتشغل لوحده عشان $! يبقى PID البوت
    # مش PID الـtee. قبل كده كان "node index.js | tee -a log &"
    # فـ$! كان بيدّي PID الـtee، و wait يرجّع كود الـtee (دايمًا 0)
    # مش كود node. النتيجة: البوت يموت والـrun-forever يفتكره خروج
    # متعمد (كود 0) ومش يرجّعه — بالظبط «البوت وقف ومش راجع».
    PHONE_NUMBER="${PHONE_NUMBER:-201279113055}" \
    HEALTH_PORT="${HEALTH_PORT:-8080}" \
    KEEP_ALIVE_SEC="${KEEP_ALIVE_SEC:-300}" \
    WEBP_LEVEL="${WEBP_LEVEL:-2}" \
    SIGNATURE="${SIGNATURE:-false}" \
    STICKER_PACK_ENABLED="${STICKER_PACK_ENABLED:-false}" \
    node index.js >> "$LOG_FILE" 2>&1 &
    BOT_PID=$!
    echo "$BOT_PID" > "$PID_FILE"

    # عرض حي للإخراج الجديد بس (من نهاية السجل، مش من أوله)
    LOG_START=$(wc -l < "$LOG_FILE" 2>/dev/null || echo 0)
    tail -n +$((LOG_START + 1)) -f "$LOG_FILE" 2>/dev/null &
    TAIL_PID=$!

    wait "$BOT_PID"
    CODE=$?

    kill "$TAIL_PID" 2>/dev/null || true
    wait "$TAIL_PID" 2>/dev/null || true

    rm -f "$PID_FILE"

    echo "" | tee -a "$LOG_FILE"
    echo "[forever] ⚠️  البوت وقف (كود $CODE) · $(date '+%H:%M:%S')" | tee -a "$LOG_FILE"

    # كود 0 = خروج متعمد (زي Ctrl+C) → منعملش restart
    if [ "$CODE" -eq 0 ]; then
        echo "[forever] خروج متعمد — مش هرجع أشغّله" | tee -a "$LOG_FILE"
        break
    fi

    # زيادة تدريجية: 5s → 10s → 20s → 30s (بحد أقصى)
    WAIT=$((5 * (ATTEMPT < 4 ? ATTEMPT : 4)))
    [ "$WAIT" -gt 30 ] && WAIT=30

    echo "[forever] 🔄 رجوع بعد ${WAIT}s..." | tee -a "$LOG_FILE"
    sleep "$WAIT"

    # نظف القفل قبل إعادة التشغيل
    rm -f ".bot.lock" 2>/dev/null || true
done
