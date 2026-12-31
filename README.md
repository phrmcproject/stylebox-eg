# ستايل بوكس — StyleBox EG

واجهة طلب من SHEIN لمصر (Arabic, RTL, mobile-first). موقع ثابت على GitHub Pages.

- Live: https://phrmcproject.github.io/stylebox-eg/
- Orders: Supabase project `stylebox-eg` (eu-west-1), table `public.orders` (insert-only for the public key).
- Bot: Supabase Edge Function `telegram-bot` (same project), table `bot_sessions`.

## تعديل الأرقام
كل حاجة في أول `app.js` داخل `CONFIG`:
- `fxEgpPerUsd` سعر الدولار (افتراضي 53)
- `shippingUsd` تقدير الشحن الدولي للأوردر (افتراضي 10)
- `marginPct` نسبتكم (10)
- `depositPct` العربون (25)
- `vatPct` الضريبة (14) + `categories[].dutyPct` الرسم لكل فئة
- `instapay` / `vodafoneCash` أرقام التحويل

الحساب: (سعر المنتج + الشحن) + جمرك (رسم + ضريبة على البضاعة والرسم) + الهامش = الإجمالي.
مثال: منتج بـ 20 دولار (ملابس) = 2,791 ج.م، العربون 698 ج.م.

## النشر
أي تعديل: `git add -A && git commit -m "..." && git push` — GitHub Pages بيبني لوحده في دقيقة.
