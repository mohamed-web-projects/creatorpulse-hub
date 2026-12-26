# CreatorPulse Hub

> النشر المستحسن: **Render** — اتبع [RENDER.md](RENDER.md).
> على **Vercel**: اتبع [VERCEL.md](VERCEL.md)، بس اعرف إن Vercel مش بيقدر يستلم جزء أكبر من 4.5 ميجا (شرح تحت).

مساحة عمل لصنّاع المحتوى على تيك توك: تختار الفيديو، تضبط التفاصيل والغلاف، تراجع المنشور، ثم تنشره على حسابك عبر واجهات تيك توك الرسمية.

> ✅ **حالة النشر:** ربط الحساب (Login Kit) والنشر (Content Posting API — Direct Post) حقيقيين بالكامل.
> السيرفر بيقرأ بيانات صاحب الحساب، يبدأ المنشور، يرفع الفيديو، ويتابع المعالجة لحد ما ينشر.
> اللي لسه مطلوب: التطبيق يعدّي **مراجعة Content Posting API** عند تيك توك (التفاصيل في آخر الملف).

---

## التشغيل محليًا

```bash
cd creatorpulse-hub
cp .env.example .env      # اختياري: املأ TIKTOK_CLIENT_KEY و TIKTOK_CLIENT_SECRET
npm start                 # أو npm run dev — بيقرأ .env تلقائيًا
```

بعدها افتح `http://localhost:8899`. مفيش `npm install` مطلوب (مفيش اعتماديات).

على Windows ممكن تستخدم PowerShell بدل `cp`:
```powershell
Copy-Item .env.example .env
npm start
```

بدون مفاتيح، الموقع بيشتغل عادي في **الوضع التجريبي** — كل شاشة فيها شارة صفراء واضحة، ومفيش أي حالة ربط وهمية.

> **مهم:** تيك توك مش بيقبل `localhost` كـ Redirect URI في معظم الحالات. للتجربة الحقيقية استخدم استضافة بعنوان HTTPS (Vercel / Render / نفق بـ HTTPS).

---

## متغيرات البيئة

| المتغير | مطلوب | إيه هو |
|---|---|---|
| `TIKTOK_CLIENT_KEY` | ✅ | Client Key من لوحة تيك توك |
| `TIKTOK_CLIENT_SECRET` | ✅ | Client Secret — سيرفر بس، عمره ما بيوصل للمتصفح |
| `TIKTOK_REDIRECT_URI` | ✅ | لازم يطابق اللي في Login Kit بالحرف |
| `SESSION_SECRET` | ✅ | مفتاح تشفير الجلسة (AES-GCM). نفس القيمة في كل النسخ |
| `TIKTOK_SCOPES` | اختياري | افتراضيًا: `user.info.basic,user.info.profile,video.publish` |
| `PUBLISH_UPLOAD_MODE` | اختياري | `server` (افتراضي) أو `browser` أو `auto` — شرح تحت |
| `ENABLE_DEBUG_ROUTES` | اختياري | `1` بيفتح `/api/debug` (بيطبع مسارات السيرفر — سيبها مقفولة في الإنتاج) |
| `TIKTOK_API_BASE` | للاختبار بس | بيوجّه نداءات تيك توك لموك سيرفر محلي. **متتحطش في الإنتاج** |

---

## الصفحات

| المسار | إيه فيه |
|---|---|
| `/` | الهيرو + الجولة التفاعلية 4 خطوات + أقسام الشرح |
| `/upload.html` | مساحة الرفع: الحساب → الفيديو → التفاصيل → المراجعة والنشر |
| `/faq.html` | 12 سؤال |
| `/privacy.html` · `/terms.html` | الخصوصية والشروط (عربي + ملخص إنجليزي) |

## الـ API

| المسار | الوظيفة |
|---|---|
| `GET /auth/tiktok` | يبدأ OAuth (PKCE + state) ويحوّل على tiktok.com |
| `GET /auth/tiktok/callback` | يبادل الكود بتوكن، يجيب الحساب، يفتح جلسة |
| `GET /api/tiktok/status` | حالة الربط + بيانات الحساب (بدون أي توكن) |
| `GET /api/tiktok/creator-info` | `creator_info/query` — الاسم المستعار، مستويات الخصوصية المتاحة، التفاعل المقفول، أقصى مدة فيديو |
| `POST /api/tiktok/publish` | يتحقق من الاختيارات، ينادي `video/init`، ويرجّع `publish_id` + تذكرة رفع |
| `POST /api/tiktok/publish/upload` | يستلم جزء من الفيديو من المتصفح ويرحّله لتيك توك (`Content-Range`) |
| `POST /api/tiktok/publish/status` | `status/fetch` — حالة المنشور لحد `PUBLISH_COMPLETE` أو `FAILED` |
| `POST /api/tiktok/disconnect` | فصل الحساب |
| `GET /api/config` | Site URL + Redirect URI + الصلاحيات |
| `GET /healthz` | فحص صحة للاستضافة |

---

## إزاي النشر بيشتغل فعليًا

1. **بيانات صاحب الحساب** — أول ما صفحة النشر تتفتح، السيرفر بينادي `POST /v2/post/publish/creator_info/query/`.
   الاسم المستعار، واختيارات الخصوصية، والتفاعل المقفول، وأقصى مدة — كلهم بييجوا من الرد ده، ومفيش حاجة مكتوبة بالثابت في الواجهة.
   لو تيك توك قال إن الحساب مش قادر ينشر دلوقتي (حد يومي، حظر، ...) النشر بيقف وبيظهر السبب.
2. **الاختيارات** — مستوى الخصوصية من قائمة منسدلة من غير أي اختيار افتراضي، والتعليقات/الدويتو/الستيتش مقفولين افتراضيًا ومقفولين أكتر لو الحساب مانعهم،
   والإفصاح عن المحتوى التجاري مقفول افتراضيًا (علامتك التجارية / محتوى مدفوع)، والمحتوى المدفوع مستحيل يكون «خاص».
3. **الإقرار** — لازم توافق على `By posting, you agree to TikTok's Music Usage Confirmation` (وبيتحول لإقرار البراندد كونتينت لو اخترت محتوى مدفوع) قبل ما زرار النشر يشتغل.
4. **البدء** — `POST /v2/post/publish/video/init/` بـ `FILE_UPLOAD`، والأجزاء بتتحسب من حجم الملف (5MB لحد 64MB للجزء، والجزء الأخير بيتضم للي قبله لو أصغر من 5MB).
5. **الرفع** — كل جزء بيتبعت بـ `PUT` مع `Content-Range` على `upload_url` اللي تيك توك رجّعه.
6. **المتابعة** — `POST /v2/post/publish/status/fetch/` كل شوية لحد `PUBLISH_COMPLETE`، مع رسالة إن المعالجة بتاخد دقايق.

### وضع الرفع: `server` ولا `browser`؟

- `server` — **الافتراضي**، وهو المطلوب على Render / Docker / VPS: المتصفح بيبعت الجزء للسيرفر بتاعنا والسيرفر بيرحّله لتيك توك. الفيديو مش بيتخزن على السيرفر — بيعدّي في الذاكرة وخلاص. مفيش أي اعتماد على CORS.
- `browser` — المتصفح بيبعت الجزء على طول لتيك توك. ده المسار الوحيد الممكن على Vercel، لأن Vercel بيحدد حجم جسم الطلب في الـ function بـ **4.5 ميجا** وتيك توك أصغر جزء بيقبله **5 ميجا**.
- `auto` — يختار لوحده: `browser` على Vercel، و`server` غير كده.
- مهما كان الوضع، السيرفر بيرجّع `upload_url` مع الـ `publish_id`، فلو جزء فشل على مستوى الشبكة الكود بيجرّب المسار التاني مرة واحدة.
- على Vercel بغض النظر عن الوضع: فيديو أقل من ~4.4 ميجا بيتحول لجرعة واحدة، والجرعة دي بتدخل في حد Vercel — يعني أول تجربة على Vercel ممكنة بفيديو صغير، لكن أي فيديو أكبر لازم Render.

> ⚠️ **قبل ما تعتمد على `browser` على Vercel:** تيك توك لازم يسمح بطلب `OPTIONS` (CORS preflight) على `open-upload.tiktokapis.com`.
> وقت كتابة الملف، طلب `OPTIONS` على السيرفر ده بيرجع `405` من غير `Access-Control-Allow-Origin`، وده معناه إن المتصفح هيمنع الـ `PUT` المباشر.
> لو ظهرلك الخطأ ده، الحل الأضمن: انشر نفس الريبو على Render (الملفات موجودة: `render.yaml` و `Dockerfile`) وخلي `PUBLISH_UPLOAD_MODE=server`.

---

## إعداد تطبيق تيك توك

1. [developers.tiktok.com](https://developers.tiktok.com) → **Manage apps → Connect an app** → **Web** → الاسم `CreatorPulse Hub`.
2. **Add product → Login Kit** → حط **Redirect URI** بالحرف من `/api/config`.
3. **Add product → Content Posting API** → فعّل **Direct Post**.
4. **Scopes:** `user.info.basic` · `user.info.profile` · `video.publish` بس.
   (`video.upload` للنشر كمسودة، و`video.manage` لتعديل/حذف منشورات، و`user.info.stats` لإحصائيات الحساب — الموقع مش بيستخدمهم، والصلاحية الزايدة بتتحسب ضدك في المراجعة.)
5. **Sandbox → Add testers** → ضيف حسابك للتجربة.
6. انسخ **Client Key** + **Client Secret** → متغيرات البيئة → Redeploy.

### أصول المراجعة (Review assets)

| الحقل | القيمة |
|---|---|
| Terms of Service | `https://<domain>/terms.html` |
| Privacy Policy | `https://<domain>/privacy.html` |
| App icon | أي صورة 1024×1024 مربعة |

### خريطة المتطلبات للمراجعة

| متطلب تيك توك | مكانه في الموقع |
|---|---|
| قراءة `creator_info` عند فتح صفحة النشر | `GET /api/tiktok/creator-info` + كارت الحساب في خطوة «التفاصيل» |
| عرض الاسم المستعار (nickname) | نفس الكارت |
| الوقوف لو الحساب مش قادر ينشر | رسالة «مش هينفع تنشر دلوقتي» + تعطيل النشر |
| فرض `max_video_post_duration_sec` | تحذير عند اختيار الفيديو + رفض من السيرفر |
| الخصوصية من `privacy_level_options` بدون افتراضي | `#privacySelect` |
| التعليقات/الدويتو/الستيتش مقفولين افتراضيًا + معطّلين حسب `creator_info` | مفاتيح التفاعل |
| الإفصاح التجاري مقفول افتراضيًا + علامتك/مدفوع + منع «خاص» للمدفوع | قسم «الإفصاح عن محتوى تجاري» |
| إقرار Music Usage Confirmation | صندوق الإقرار قبل زرار النشر |
| معاينة المنشور | معاينة 9:16 على الجنب |
| إشعار إن المعالجة بتاخد دقايق | رسالة أثناء الانتظار + نص النجاح |
| متابعة حالة النشر | `POST /api/tiktok/publish/status` |

---

## بنية المشروع

```
creatorpulse-hub/
├── local-server.js    # نقطة التشغيل المحلية / Render
├── core/app.js        # السيرفر + OAuth + الجلسات + Content Posting API (بدون اعتماديات)
├── api/index.js       # نقطة دخول Vercel (Serverless Function)
├── vercel.json        # إعادة توجيه كل المسارات للـ function
├── VERCEL.md          # خطوات النشر على Vercel
├── package.json
├── views/             # الصفحات (HTML)
│   ├── index.html
│   ├── upload.html
│   ├── faq.html
│   ├── privacy.html
│   └── terms.html
├── public/
│   ├── styles.css     # نظام التصميم
│   ├── app.js         # خلفية Canvas + الجولة التفاعلية + حالة الحساب
│   ├── upload.js      # منطق مساحة الرفع + النشر الحقيقي
│   └── favicon.svg
├── render.yaml        # Blueprint لـ Render
├── RENDER.md          # خطوات النشر على Render (المسار المستحسن)
├── test/direct-post.js # اختبار end-to-end للنشر من غير أي نداء حقيقي لتيك توك
├── Dockerfile · Procfile
└── .env.example
```

مفيش `npm install` محتاج أي باكدج — السيرفر بيستخدم `node:http` و`fetch` المدمجين في Node 18+.

## الاختبارات

```
npm test          # أو: node test/direct-post.js
```

بيشغّل موك لتيك توك (creator_info / video/init / رفع الأجزاء / status) والسيرفر الحقيقي على بورت 8899،
وبيتأكد من: بيانات صاحب الحساب، قواعد الخصوصية والإفصاح، حساب الأجزاء، رفع 25 ميجا على 3 أجزاء متصلة،
والمتابعة لحد `PUBLISH_COMPLETE`. مفيش أي نداء حقيقي لتيك توك ومفيش أي منشور.

---

## اللي لسه محتاج شغل

| الجزء | الحالة |
|---|---|
| تسجيل الدخول / ربط الحساب | ✅ حقيقي (TikTok Login Kit + PKCE) |
| قراءة الفيديو واستخراج الأغلفة | ✅ حقيقي، محليًا في المتصفح |
| المعاينة 9:16 | ✅ حقيقية |
| النشر المباشر (Direct Post) | ✅ حقيقي — التطبيق Live، والنشر العام محتاج تدقيق (audit) من تيك توك |
| النشر كمسودة (inbox) | ❌ مش موجود — بيحتاج `video.upload` |

### تفعيل النشر الحقيقي

1. التطبيق نفسه Live في بوابة تيك توك (اتوافق عليه 23 ديسمبر 2026). اللي لسه ناقص هو **تدقيق Direct Post** (زر Apply في قسم Content Posting API).
2. قبل التدقيق: النشر بـ `SELF_ONLY` بس، والحساب لازم يكون **خاص** وقت النشر، وبحد أقصى 5 حسابات في اليوم.
3. بعد التدقيق: نفس الكود بينشر عادي على أي حساب، من غير أي تغيير.

---

## ملاحظات أمان

- الـ `Client Secret` بيقعد على السيرفر بس — مش بيوصل للمتصفح أبدًا.
- التوكنات في كوكي مشفّر (AES-GCM) على السيرفر: `HttpOnly` + `SameSite=Lax` + `Secure` على HTTPS.
- المتصفح بيشوف: بيانات الحساب العامة، `publish_id`، و(في وضع `browser`) رابط الرفع المؤقت اللي تيك توك نفسه رجّعه.
- `/api/debug` مقفول إلا لو `ENABLE_DEBUG_ROUTES=1`.
- مفيش أي تخزين لملفات الفيديو: البايتات بتعدّي للسيرفر في الذاكرة (وضع `server`) أو من المتصفح لتيك توك مباشرة (وضع `browser`).
