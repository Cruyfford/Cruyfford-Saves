# خادم مجتمع Cruyfford Saves (Cloudflare Worker)

خادم مجاني على Cloudflare: حسابات، ملفات حفظ مشتركة مع قائمة مراجعة للمشرف، ودردشة.
يستخدم **D1** (قاعدة بيانات) و**R2** (تخزين الملفات). الخطة المجانية تكفي للبداية.

## النشر (مرة واحدة)
```bash
cd worker
npm install
npx wrangler login                                  # يفتح المتصفح لحساب Cloudflare
npx wrangler d1 create cruyfford-saves              # انسخ database_id الظاهر
#   ضع database_id في wrangler.toml مكان REPLACE_WITH_YOUR_D1_ID
npx wrangler r2 bucket create cruyfford-saves-files # يحتاج تفعيل R2 في لوحة Cloudflare
npm run db:init                                     # إنشاء الجداول
npm run deploy                                      # يطبع رابطًا مثل https://cruyfford-saves-community.<you>.workers.dev
```
ضع الرابط في البرنامج: **الإعدادات ← خادم المجتمع**، ثم أنشئ حسابك باسم **CRUYFFORD** ليصبح مشرفًا
(أسماء المشرفين في `ADMIN_USERS` داخل wrangler.toml، مفصولة بفواصل).

## ما يقدّمه
- `POST /api/auth/register|login|logout`، `GET /api/me` — كلمات المرور PBKDF2-SHA256 (100k)، والجلسات رموز عشوائية تُخزَّن مُجزّأة وتنتهي بعد 30 يومًا.
- `GET /api/saves` (المنشور فقط)، `POST /api/saves` (ZIP حتى 50MB، يُراجَع قبل النشر؛ المشرف يُنشر مباشرة)، `GET /api/saves/:id/download` (مع SHA-256)، `DELETE /api/saves/:id`.
- `GET /api/review`، `POST /api/review/:id {action, reason}` — للمشرفين.
- `GET/POST /api/chat`، `DELETE /api/chat/:id`، `POST /api/mute` — دردشة بسيطة تتحدّث كل 4 ثوانٍ.

## التجربة محليًا
```bash
npx wrangler d1 execute cruyfford-saves --local --file=schema.sql
npm run dev      # http://localhost:8787
```
