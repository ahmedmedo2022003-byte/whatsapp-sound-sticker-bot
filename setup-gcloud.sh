#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════
#  setup-oracle.sh — تثبيت البوت على Oracle Cloud (Ubuntu) في أمر واحد
#
#  الاستخدام على السيرفر على VM بتاع Google Cloud:
#    curl -fsSL https://raw.githubusercontent.com/ahmedmedo2022003-byte/whatsapp-sound-sticker-bot/main/setup-oracle.sh | bash
#
#  أو بعد ما تنزّل الريبو:
#    bash setup-oracle.sh
# ════════════════════════════════════════════════════════════════
set -euo pipefail

REPO="https://github.com/ahmedmedo2022003-byte/whatsapp-sound-sticker-bot.git"
DIR="$HOME/whatsapp-sound-sticker-bot"
PHONE="${PHONE_NUMBER:-201279113055}"

echo ""
echo "════════════════════════════════════════"
echo "  🎬 WhatsApp Sound Sticker Bot"
echo "  Google Cloud / Ubuntu setup"
echo "════════════════════════════════════════"
echo ""
echo "  ⚠️  تنبيه: Google بيدي 1GB ترافيك/شهر بس"
echo "      ~190 تحويل ستيكر. راقب الفاتورة."
echo "════════════════════════════════════════"

# ── 1. الحزم الأساسية ──
echo ""
echo "[1/5] 📦 تثبيت الحزم..."
sudo apt-get update -qq
sudo apt-get install -y -qq ffmpeg git curl > /dev/null

# Node.js 20 (Oracle Ubuntu بيجي فيه 18 أو مفيش)
if ! command -v node > /dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
    echo "       تنزيل Node.js 20..."
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - > /dev/null 2>&1
    sudo apt-get install -y -qq nodejs > /dev/null
fi
echo "       node $(node -v) | ffmpeg $(ffmpeg -version | head -1 | cut -d' ' -f3)"

# ── 2. الكود ──
echo ""
echo "[2/5] 📥 تنزيل البوت..."
if [ -d "$DIR" ]; then
    cd "$DIR" && git pull -q origin main
else
    git clone -q "$REPO" "$DIR"
    cd "$DIR"
fi
npm install --omit=dev --no-audit --no-fund > /dev/null 2>&1
echo "       ✅ جاهز"

# ── 3. خدمة systemd (بتشتغل لوحدها + بترجع لو وقعت) ──
echo ""
echo "[3/5] ⚙️  تجهيز الخدمة..."
sudo tee /etc/systemd/system/whatsapp-sticker.service > /dev/null <<EOF
[Unit]
Description=WhatsApp Sound Sticker Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$DIR
Environment=NODE_ENV=production
Environment=PHONE_NUMBER=$PHONE
Environment=FFMPEG_STATIC_SKIP=1
Environment=HEALTH_PORT=8080
Environment=KEEP_ALIVE_SEC=300
Environment=WEBP_LEVEL=1
Environment=SIGNATURE=false
Environment=STICKER_PACK_ENABLED=false
ExecStart=/usr/bin/node index.js
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable whatsapp-sticker > /dev/null 2>&1
echo "       ✅ الخدمة اتسجلت"

# ── 4. فتح البورت للـhealth check ──
echo ""
echo "[4/5] 🔓 فتح البورت 8080..."
if command -v ufw > /dev/null; then
    sudo ufw allow 8080/tcp > /dev/null 2>&1 || true
fi
# Oracle بيستخدم iptables كمان
sudo iptables -I INPUT -p tcp --dport 8080 -j ACCEPT 2>/dev/null || true
echo "       ✅"

# ── 5. التشغيل ──
echo ""
echo "[5/5] 🚀 تشغيل البوت..."
sudo systemctl restart whatsapp-sticker
sleep 6

echo ""
echo "════════════════════════════════════════"
echo "  📋 كود الربط:"
echo "════════════════════════════════════════"
sudo journalctl -u whatsapp-sticker -n 40 --no-pager | grep -iE "PAIRING|CODE|█|#" | tail -12 || true

echo ""
echo "════════════════════════════════════════"
echo "  أوامر مفيدة:"
echo "════════════════════════════════════════"
echo "  اللوج:      sudo journalctl -u whatsapp-sticker -f"
echo "  إعادة:      sudo systemctl restart whatsapp-sticker"
echo "  إيقاف:      sudo systemctl stop whatsapp-sticker"
echo "  الحالة:     systemctl status whatsapp-sticker"
echo "  صحة البوت:  curl -s localhost:8080/health | head -20"
echo ""
echo "  ⚠️  لو الجهاز مفصول:"
echo "      cd $DIR && rm -rf session && sudo systemctl restart whatsapp-sticker"
echo ""
echo "  💰 راقب الترافيك:"
echo "      console.cloud.google.com → Billing → Reports"
echo "════════════════════════════════════════"
