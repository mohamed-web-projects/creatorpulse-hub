# النشر على Render (المسار المستحسن للنشر الحقيقي)

Render هو المسار الافتراضي لأن النشر عبر Content Posting API بيرفع الفيديو على أجزاء
(أصغر جزء **5 ميجا**)، وVercel بيحدد جسم الطلب في الـ Serverless Function بـ **4.5 ميجا** —
يعني السيرفر على Vercel مش هيعرف يستلم الجزء. على Render السيرفر بيستلم الجزء ويرحّله
لتيك توك من غير أي حد للحجم ومن غير أي اعتماد على CORS.

---

## 1) قبل ما تبدأ

- الريبو على GitHub (نفس الريبو ده).
- حساب Render.
- Client Key وClient Secret من بوابة تيك توك (Production → Credentials).
- قرار واحد لازم تاخده الأول: **عنوان الموقع**. تيك توك بيعتمد `redirect_uri` بالحرف،
  ولازم يطابق اللي في التطبيق. عندك اختيارين:
  - **أ)** تسيب الموقع على Vercel زي ما هو، وتستخدم Render للنشر بس — في الحالة دي لازم
    تضيف دومين مخصص لـ Render (Custom Domain) عشان يبقى نفس الدومين، أو تقبل إن
    الدومين هيختلف (وده بيأثر على مراجعة التدقيق لأن فيديو الديمو لازم يبان فيه نفس
    الدومين اللي مسجّل في التطبيق).
  - **ب)** تنقل الموقع نفسه لـ Render على `https://<service>.onrender.com` وتضيف
    `https://<service>.onrender.com/auth/tiktok/callback` في Redirect URIs في البوابة.
    أسرع طريق، وأبسط حاجة للتجربة.

---

## 2) النشر

### الطريقة الأولى: Blueprint (بيقرأ `render.yaml`)

1. Render Dashboard → **New +** → **Blueprint**.
2. اختار الريبو. Render هيقرأ `render.yaml` ويطلب منك قيم المتغيرات اللي `sync: false`.
3. املا القيم (تحت) واضغط **Deploy**.

### الطريقة التانية: Web Service يدوي

| الإعداد | القيمة |
|---|---|
| Runtime | Node |
| Build Command | `npm install` |
| Start Command | `node local-server.js` |
| Health Check Path | `/healthz` |
| Region | Frankfurt (أقرب لمصر) |

---

## 3) متغيرات البيئة

| المتغير | القيمة |
|---|---|
| `TIKTOK_CLIENT_KEY` | Client Key بتاع التطبيق (Production) |
| `TIKTOK_CLIENT_SECRET` | Client Secret — سيرفر بس |
| `TIKTOK_REDIRECT_URI` | `https://<service>.onrender.com/auth/tiktok/callback` |
| `SITE_URL` | `https://<service>.onrender.com` |
| `TIKTOK_SCOPES` | `user.info.basic,user.info.profile,video.publish` |
| `PUBLISH_UPLOAD_MODE` | `server` |
| `SESSION_SECRET` | Render بيولّده لوحده (`generateValue: true`) — لو بتعملها يدوي، سلسلة عشوائية طويلة وثابتة |
| `NODE_VERSION` | `22` |

`ENABLE_DEBUG_ROUTES` تسيبها فاضية (يعني `/api/debug` مقفول).

---

## 4) بعد أول Deploy

1. افتح `https://<service>.onrender.com/healthz` — لازم يرجّع `{"ok":true,...}`.
2. افتح `https://<service>.onrender.com/api/config` — لازم تشوف `"configured":true`،
   و`redirectUri` مساوي للرابط اللي في Render، و`scopes` تلاتة.
3. في بوابة تيك توك: **Production → Login Kit → Redirect URI → Add a URI** وحط
   `https://<service>.onrender.com/auth/tiktok/callback` بالحرف (من غير `/` في الآخر).
   لو الرابط مش مضاف، تسجيل الدخول هيرجع `redirect_uri` mismatch.
4. لو حابب، غيّر **Web/Desktop URL** في App details لنفس الدومين — التدقيق بيتأكد إن
   الدومين اللي في فيديو الديمو هو نفسه اللي في التطبيق.

> ملاحظة عن الخطة المجانية: الخدمة بتنام بعد فترة خمول، وأول طلب بعد النوم بياخد
> ~50 ثانية. مفيش تخزين دائم ومش محتاجينه (مفيش ملفات بتتحفظ).

---

## 5) أول منشور تجريبي

1. سجّل دخول بـ TikTok من صفحة `/upload.html`.
2. اختار فيديو **صغير** أول مرة (أقل من 4 ميجا، ومدة أقل من أقصى مدة في creator_info).
   الفيديو الصغير = جرعة واحدة، وده بيشيل أي احتمال في حساب الأجزاء أو الرفع.
3. اتأكد إن كارت صاحب الحساب ظاهر باسمك، وإن قائمة الخصوصية فيها الاختيارات اللي
   رجّعها تيك توك. لو التطبيق لسه مش متدقّق، الاختيار الوحيد هيكون `SELF_ONLY`.
4. **الحساب لازم يكون خاص وقت النشر**: التطبيق غير المدقّق مسموح له ينشر `SELF_ONLY`
   على حسابات خاصة بس، وبحد أقصى 5 حسابات في اليوم. لو الحساب عام، تيك توك هيرفض.
5. اختار الخصوصية، سيب التعليقات/الدويتو/الستيتش مقفولين، سيب الإفصاح مقفول، اقبل الإقرار،
   واضغط **نشر الآن**.
6. شوف التقدّم: تحضير → رفع (أجزاء) → معالجة → منشور. لو فشل، الرسالة تحت الزرار فيها
   كود الخطأ بتاع تيك توك، وأسرع حاجة تبعتها هي رد `/api/tiktok/publish` أو
   `/api/tiktok/publish/upload` أو `/api/tiktok/publish/status` من تبويب Network.

---

## 6) لو حصل خطأ

| الأعراض | السبب المحتمل | الحل |
|---|---|---|
| `redirect_uri` mismatch عند الدخول | الرابط مش مضاف في البوابة أو فيه `/` زيادة | أضف نفس الرابط بالحرف في Login Kit |
| `ticket_invalid` | جلسة الرفع عدّت 55 دقيقة | ابدأ النشر من جديد |
| `chunk_rejected` | تيك توك رفض جزء (شبكة/حجم) | جرّب تاني؛ لو اتكرر جرّب فيديو أصغر |
| `body_too_large` / 413 | السيرفر استلم جزء أكبر من المسموح (Vercel) | اتأكد إنك على Render وإن `PUBLISH_UPLOAD_MODE=server` |
| `scope_not_authorized` | الصلاحيات المطلوبة مش في التطبيق | طابق `TIKTOK_SCOPES` مع صلاحيات التطبيق في البوابة |
| `spam_risk_too_many_posts` / `reached_active_user_cap` | حدود يومية | استنى أو قلّل عدد الحسابات |
