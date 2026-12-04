FROM node:20-slim

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# مجلد الجلسة (الأفضل تعمله volume عشان متفقدش الـsession)
VOLUME ["/app/session"]

ENV NODE_ENV=production
CMD ["npm", "start"]
