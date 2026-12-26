# النشر على Vercel

المشروع شغال كـ **Node Serverless Function** واحدة (`api/index.js`)، وكل المسارات
(الصفحات + الأصول + الـ API + OAuth) بتروح ليها عبر `vercel.json`.

## قبل ما تنشر

الجلسات والـ OAuth state متخزّنين في **كوكي مشفّر** (AES-GCM) مش في ملف أو في
ذاكرة السيرفر — عشان كده يشتغلوا على Vercel حتى لو كل طلب روح لنسخة مختلفة.
شرط أساسي: `SESSION_SECRET` لازم يكون **نفس القيمة** في كل النسخ.

## الطريقة الأولى: من dashboard فيرسال

1. ارفع المشروع على GitHub (المجلد كله، بما فيه `api/` و `views/` و `public/`).
2. في Vercel → **Add New → Project** → اختر الـ repo.
3. Framework Preset: **Other**. أضف Env Vars:

| المتغير | القيمة |
|---|---|
| `TIKTOK_CLIENT_KEY` | من لوحة تيك توك |
| `TIKTOK_CLIENT_SECRET` | من لوحة تيك توك |
| `TIKTOK_REDIRECT_URI` | `https://creatorpulse-hub.vercel.app/auth/tiktok/callback` |
| `SESSION_SECRET` | سلسلة عشوائية طويلة وثابتة (مثال: `openssl rand -hex 32`) |
| `TIKTOK_SCOPES` | `user.info.basic,user.info.profile,video.publish` |
| `PUBLISH_UPLOAD_MODE` | `auto` (على Vercel بيبقى `browser` — شرح تحت) |

4. اضغط **Deploy**. مفيش Build Command ولا Start Command مطلوبين (Vercel يكتشف
   الـ function تلقائياً).

> لو عندك دومين خاص، استخدمه في `TIKTOK_REDIRECT_URI` بدل `*.vercel.app`،
> وسجّل نفس القيمة حرفياً في TikTok Login Kit.

## الطريقة التانية: Vercel CLI

```bash
npm i -g vercel
vercel login
vercel            # preview
vercel --prod     # إنتاج
```

## بعد النشر

- `/healthz` لازم يرجّع `{"ok":true,...}`.
- لو حصل `state_mismatch`، أكّد إن `SESSION_SECRET` متحطّ في متغيرات البيئة.
- `/api/debug` مقفول افتراضيًا. لو محتاجه، حط `ENABLE_DEBUG_ROUTES=1` وبعد ما تخلص شيله.

## رفع الفيديو على Vercel

Vercel بيحدد حجم جسم الطلب في الـ Serverless Function بـ **4.5 ميجا**، وتيك توك أصغر جزء
بيقبله في الرفع **5 ميجا**. عشان كده على Vercel السيرفر مش بيستلم الفيديو:
المتصفح بيبعت الأجزاء على طول لرابط الرفع المؤقت اللي تيك توك رجّعه
(`PUBLISH_UPLOAD_MODE=auto` بيختار `browser` تلقائيًا هناك).

الرفع المباشر من المتصفح بيتطلب إن تيك توك يسمح بـ CORS preflight على `open-upload.tiktokapis.com`.
لو المتصفح منع الطلب، الحل الأضمن هو نشر نفس المشروع على Render (شوف `render.yaml`)
وخلي `PUBLISH_UPLOAD_MODE=server` — ساعتها الأجزاء بتعدّي من السيرفر لتيك توك من غير أي قيود حجم.

## لو الصفحات الفرعية بترجع 404
الإعداد النهائي بيستخدم `builds` + `routes` (بدل الوضع الافتراضي "root entrypoint")
عشان Vercel يبني `api/index.js` كـ **Serverless Function حقيقي** يستقبل كل المسارات:

```json
"builds": [{ "src": "api/index.js", "use": "@vercel/node",
             "config": { "includeFiles": "{views,public}/**/*" } }],
"routes": [{ "src": "/(.*)", "dest": "/api/index.js" }]
```

السبب: في وضع الـ root entrypoint كان Vercel بيخدم `/` وملفات `public/` بس،
وبيرمي `/upload.html` و`/api/*` بـ 404. كمان الـ `rewrites` العادية بـ `check: true`
بتتجاهل أي مسار (dest) مش موجود في مجلد `static/`، و`views/` مش هناك.

ولو لسه فيه 404، شغّل `/api/debug` بـ `ENABLE_DEBUG_ROUTES=1` — هيرجّع `root` و`viewsDir` و`publicDir`
وحالة `viewsFound` / `publicFound`. على الإنتاج المفروض يطلع:
`"root":"/var/task", "viewsFound":true, "publicFound":true`. وشيل المتغير بعد ما تخلص.

كمان `core/app.js` بيعمل فحص تلقائي للمسارات: بيجرّب `process.cwd()` و
`path.resolve(__dirname, '..')` و`__dirname` ويختار أول واحد فيه `views/` و`public/`.

## ملاحظات

- النشر على `*.vercel.app` بيشتغل في Sandbox بتاع تيك توك. قبل مراجعة التطبيق
  استخدم دومين خاص.
- `Dockerfile` و `render.yaml` و `Procfile` لسه موجودين للنشر على Render أو
  منصات تانية؛ Vercel بيتجاهلهم.
- للتشغيل المحلي العادي: `npm start` أو `node local-server.js` (المنفذ الافتراضي 8899).
  على Vercel المسؤول هو `api/index.js`؛ `local-server.js` للـ local/Render بس.
