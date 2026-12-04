FROM node:20-slim

# ── ffmpeg النظامي ───────────────────────────────────────────────────
#
# مهم جدًا: ffmpeg-static (76MB) بيتحمّل من GitHub Releases وقت
# npm install. على Termux/لينكس عادي — لكن على سيرفرات البناء
# (Railway/Render/Fly) الـdownload بياخد 2-3 دقايق أو بيفشل.
#
# ffmpeg من apt = ~15MB في الصورة، وبيتسطّب في 10 ثواني.
# الكود بيدوّر على ffmpeg-static الأول، فبنقول له يطنّشه بـ
# FFMPEG_STATIC_SKIP=1 عشان يستخدم اللي على الـPATH مباشرة.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./

ENV NODE_ENV=production
# ⚠️ سيب ffmpeg-static فاضي — هنستخدم النظامي
ENV FFMPEG_STATIC_SKIP=1

RUN npm install --omit=dev --no-audit --no-fund

COPY . .

# الجلسة (واتساب) محتاجة volume عشان تفضل بعد أي redeploy
VOLUME ["/app/session"]

CMD ["npm", "start"]
