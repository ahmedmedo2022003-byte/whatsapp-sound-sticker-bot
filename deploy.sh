#!/usr/bin/env bash
# سكريبت رفع البوت على GitHub
# الاستخدام:  GH_TOKEN=ghp_xxx REPO_NAME=whatsapp-sound-sticker-bot ./deploy.sh
set -e

: "${GH_TOKEN:?لازم تحدد GH_TOKEN}"
REPO_NAME="${REPO_NAME:-whatsapp-sound-sticker-bot}"
GH_USER=$(curl -s -H "Authorization: token $GH_TOKEN" https://api.github.com/user | python3 -c "import json,sys;print(json.load(sys.stdin)['login'])")
echo "👤 الحساب: $GH_USER"

# 1) إنشاء المستودع (لو مش موجود)
CODE=$(curl -s -o /tmp/repo.json -w "%{http_code}" -X POST \
  -H "Authorization: token $GH_TOKEN" -H "Accept: application/vnd.github+json" \
  https://api.github.com/user/repos \
  -d "{\"name\":\"$REPO_NAME\",\"description\":\"🎬 WhatsApp bot that turns videos into native sound stickers — /ahmed\",\"private\":false,\"auto_init\":false}")

if [ "$CODE" = "201" ]; then
  echo "✅ اتعمل مستودع جديد: $REPO_NAME"
elif [ "$CODE" = "422" ]; then
  echo "ℹ️  المستودع موجود بالفعل — هرفع عليه"
else
  echo "❌ فشل إنشاء المستودع (HTTP $CODE):"; cat /tmp/repo.json; exit 1
fi

# 2) الرفع
cd "$(dirname "$0")"
git remote remove origin 2>/dev/null || true
git remote add origin "https://x-access-token:${GH_TOKEN}@github.com/${GH_USER}/${REPO_NAME}.git"
git push -u origin main --force

# 3) تنضيف الـremote (عشان التوكن ميتسجلش)
git remote set-url origin "https://github.com/${GH_USER}/${REPO_NAME}.git"

echo ""
echo "🎉 تم الرفع: https://github.com/${GH_USER}/${REPO_NAME}"
