#!/data/data/com.termux/files/usr/bin/bash
# ════════════════════════════════════════════════════════════════
#  setup-termux.sh — يخلي البوت يشتغل 24 ساعة على موبايلك
#
#  الاستخدام:
#    bash setup-termux.sh
#
#  بيعمل إيه:
#    1. يثبت ffmpeg
#    2. يجهز إعادة تشغيل تلقائي لو البوت وقع
#    3. يجهز تشغيل تلقائي لما الموبايل يرجع يشتغل
#    4. يشغّل البوت في الخلفية
# ════════════════════════════════════════════════════════════════
set -e

BOT_DIR="$HOME/whatsapp-sound-sticker-bot"
PHONE="${PHONE_NUMBER:-201279113055}"

echo ""
echo "════════════════════════════════════════"
echo "  📱 Termux 24/7 Setup"
echo "════════════════════════════════════════"

# ── 1. ffmpeg ──
echo ""
echo "[1/5] 📦 ffmpeg..."
if ! command -v ffmpeg > /dev/null 2>&1; then
    yes | pkg install -y ffmpeg > /dev/null 2>&1 || pkg install -y ffmpeg
fi
ffmpeg -version | head -1
echo "       ✅"

# ── 2. صلاحية التخزين ──
echo ""
echo "[2/5] 📂 صلاحية التخزين..."
if [ ! -d "$HOME/storage" ]; then
    termux-setup-storage 2>/dev/null || true
    echo "       ⚠️  لوظهرلك طلب صلاحية — وافق عليه"
else
    echo "       ✅ موجودة"
fi

# ── 3. سكريبت التشغيل التلقائي ──
echo ""
echo "[3/5] 🔄 إعادة تشغيل تلقائي..."
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/whatsapp-bot" << 'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
# بيتشغل لما الموبايل يقلع (محتاج تطبيق Termux:Boot)
termux-wake-lock
exec $HOME/whatsapp-sound-sticker-bot/run-forever.sh >> $HOME/whatsapp-bot.log 2>&1
BOOT
chmod +x "$HOME/.termux/boot/whatsapp-bot"
echo "       ✅"

# ── 4. سكريبت التشغيل المستمر ──
echo ""
echo "[4/5] ♾️  سكريبت التشغيل المستمر..."
cat > "$BOT_DIR/run-forever.sh" << 'FOREVER'
#!/data/data/com.termux/files/usr/bin/bash
# لو البوت وقع، بيرجع يشتغل تلقائيًا
cd "$(dirname "$0")"
termux-wake-lock 2>/dev/null || true
while true; do
    echo "[forever] $(date '+%Y-%m-%d %H:%M:%S') بدء البوت..."
    PHONE_NUMBER="${PHONE_NUMBER:-201279113055}" \
    KEEP_ALIVE_SEC=300 \
    HEALTH_PORT=8080 \
    node index.js
    CODE=$?
    echo "[forever] البوت وقف (كود $CODE) — إعادة بعد 10 ثواني..."
    sleep 10
done
FOREVER
chmod +x "$BOT_DIR/run-forever.sh"
echo "       ✅"

# ── 5. تشغيل ──
echo ""
echo "[5/5] 🚀 تشغيل..."
cd "$BOT_DIR"

echo ""
echo "════════════════════════════════════════"
echo "  ✅ جاهز"
echo "════════════════════════════════════════"
echo ""
echo "  للتشغيل:"
echo "    cd ~/whatsapp-sound-sticker-bot && ./run-forever.sh"
echo ""
echo "  ⚠️  خطوات مهمة على الموبايل (مرة واحدة):"
echo ""
echo "  1) اسحب شريط الإشعارات → Termux → Acquire wakelock"
echo ""
echo "  2) الإعدادات → التطبيقات → Termux → البطارية"
echo "     → اختار 'غير مقيد' / Unrestricted"
echo ""
echo "  3) نزّل Termux:Boot من F-Droid (اختياري — تشغيل تلقائي)"
echo ""
echo "════════════════════════════════════════"
