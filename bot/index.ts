// Telegram bot for ستايل بوكس — SHEIN → Egypt concierge
// Runs as a Supabase Edge Function (Deno). No imports: plain fetch.
// Env: TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY, OWNER_CHAT_ID (optional)

const CFG = {
  fx: 53,            // EGP per USD
  shipUsd: 10,       // estimated international shipping per order
  marginPct: 10,     // our margin on landed cost
  depositPct: 25,    // deposit share
  vatPct: 14,        // VAT on (goods + duty)
  instapay: "name@instapay",
  vodafoneCash: "01000000000",
};

const CATS = [
  { id: "clothing", label: "ملابس", duty: 40 },
  { id: "shoes", label: "أحذية وشنط", duty: 60 },
  { id: "acc", label: "إكسسوارات", duty: 40 },
  { id: "beauty", label: "مستحضرات تجميل", duty: 45 },
  { id: "home", label: "مستلزمات منزلية", duty: 40 },
  { id: "kids", label: "أطفال ولعب", duty: 40 },
];

const ENV = (k) => Deno.env.get(k) ?? "";

function quote(priceUsd, cat) {
  const goods = priceUsd * CFG.fx;
  const ship = CFG.shipUsd * CFG.fx;
  const cif = goods + ship;
  const duty = cif * (cat.duty / 100);
  const vat = (cif + duty) * (CFG.vatPct / 100);
  const customs = duty + vat;
  const landed = cif + customs;
  const margin = landed * (CFG.marginPct / 100);
  const total = landed + margin;
  const deposit = total * (CFG.depositPct / 100);
  return { goods, ship, customs, landed, margin, total, deposit, balance: total - deposit };
}

const egp = (n) => Math.round(n).toLocaleString("en-US") + " ج.م";

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${ENV("TELEGRAM_BOT_TOKEN")}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

const send = (chat_id, text, extra = {}) =>
  tg("sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

// ---- session store (Supabase REST) ----
const REST = () => `${ENV("SUPABASE_URL")}/rest/v1`;
const H = () => ({
  apikey: ENV("SUPABASE_SERVICE_ROLE_KEY"),
  Authorization: `Bearer ${ENV("SUPABASE_SERVICE_ROLE_KEY")}`,
  "Content-Type": "application/json",
});

async function getSession(chatId) {
  const r = await fetch(`${REST()}/bot_sessions?chat_id=eq.${chatId}&select=*`, { headers: H() });
  const rows = await r.json();
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

async function setSession(chatId, step, data) {
  await fetch(`${REST()}/bot_sessions?on_conflict=chat_id`, {
    method: "POST",
    headers: { ...H(), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ chat_id: chatId, step, data, updated_at: new Date().toISOString() }),
  });
}

const clearSession = (chatId) =>
  fetch(`${REST()}/bot_sessions?chat_id=eq.${chatId}`, { method: "DELETE", headers: H() });

async function saveOrder(o) {
  const r = await fetch(`${REST()}/orders`, {
    method: "POST",
    headers: { ...H(), Prefer: "return=representation" },
    body: JSON.stringify(o),
  });
  if (!r.ok) throw new Error("order insert failed: " + (await r.text()));
  return (await r.json())[0];
}

// ---- helpers ----
const WELCOME = `أهلاً بيك في <b>ستايل بوكس</b> 👋
بنطلب لك أي حاجة من SHEIN وتستلمها في مصر بسعر نهائي بالجنيه، شامل الشحن والجمارك.

ابعتلنا لينك المنتج من SHEIN (انسخه من التطبيق أو الموقع) وهنحسب لك السعر.
أو /help لو محتاج تعرف إزاي بنشتغل.`;

const HELP = `<b>إزاي بنشتغل</b>
١. تبعت لينك المنتج وسعره بالدولار زي ما هو ظاهر على SHEIN.
٢. البوت يحسب لك الإجمالي بالجنيه شامل الشحن والجمارك وخدمتنا.
٣. تبعت بياناتك (الاسم، الموبايل، المدينة، العنوان).
٤. تدفع عربون ٢٥٪ إنستاباي أو فودافون كاش، والباقي عند الاستلام.
٥. التوصيل ٣–٤ أسابيع.

/start للبدء من جديد · /cancel للإلغاء`;

function catKeyboard() {
  const rows = [];
  for (let i = 0; i < CATS.length; i += 2) {
    rows.push(CATS.slice(i, i + 2).map((c) => ({ text: c.label, callback_data: "cat:" + c.id })));
  }
  return { inline_keyboard: rows };
}

function confirmKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "✅ تأكيد الطلب", callback_data: "ok" }, { text: "❌ إلغاء", callback_data: "no" }],
    ],
  };
}

const orderRef = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return "SB-" + String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    String(Math.floor(1000 + Math.random() * 9000));
};

// ---- handlers ----
async function handleUpdate(u) {
  if (u.callback_query) return handleCallback(u.callback_query);
  const msg = u.message;
  if (!msg || !msg.text) return;
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const s = await getSession(chatId);
  const data = s?.data ?? {};

  if (text === "/start") {
    await clearSession(chatId);
    await setSession(chatId, "link", {});
    return send(chatId, WELCOME);
  }
  if (text === "/help") return send(chatId, HELP);
  if (text === "/cancel") {
    await clearSession(chatId);
    return send(chatId, "تم الإلغاء. ابعت /start لو عايز تبدأ من جديد.");
  }
  if (!s) {
    await setSession(chatId, "link", {});
    return send(chatId, "ابعتلنا لينك المنتج من SHEIN وهنحسب لك السعر، أو /help.");
  }

  switch (s.step) {
    case "link": {
      if (!/shein\./i.test(text) || !/^https?:\/\//i.test(text)) {
        return send(chatId, "اللينك لازم يكون من SHEIN ويبدأ بـ https. جرّب تاني.");
      }
      await setSession(chatId, "price", { ...data, link: text });
      return send(chatId, "تمام ✅\nدلوقتي اكتب <b>سعر المنتج بالدولار</b> زي ما هو ظاهر على SHEIN (مثال: 20.50).");
    }
    case "price": {
      const p = parseFloat(text.replace(/[^0-9.]/g, ""));
      if (!p || p <= 0 || p > 2000) {
        return send(chatId, "اكتب سعر صحيح بالدولار، مثال: 20 أو 34.90");
      }
      await setSession(chatId, "category", { ...data, price: p });
      return send(chatId, "اختار نوع المنتج:", { reply_markup: catKeyboard() });
    }
    case "name": {
      if (text.length < 3) return send(chatId, "اكتب الاسم بالكامل.");
      await setSession(chatId, "phone", { ...data, name: text });
      return send(chatId, "اكتب رقم موبايلك المصري (١١ رقم يبدأ بـ 01).");
    }
    case "phone": {
      const phone = text.replace(/[\s-]/g, "");
      if (!/^01[0125][0-9]{8}$/.test(phone)) {
        return send(chatId, "الرقم مش صحيح. اكتبه بالشكل ده: 01xxxxxxxxx");
      }
      await setSession(chatId, "city", { ...data, phone });
      return send(chatId, "اكتب اسم المحافظة.");
    }
    case "city": {
      await setSession(chatId, "address", { ...data, city: text });
      return send(chatId, "اكتب العنوان بالتفصيل: الشارع، رقم العمارة، الدور، الشقة، وأقرب علامة مميزة.");
    }
    case "address": {
      if (text.length < 10) return send(chatId, "اكتب العنوان بالتفصيل أكتر.");
      const d2 = { ...data, address: text };
      await setSession(chatId, "confirm", d2);
      const cat = CATS.find((c) => c.id === d2.cat) ?? CATS[0];
      const q = quote(d2.price, cat);
      return send(
        chatId,
        `<b>ملخص الطلب</b>
المنتج: ${cat.label} — $${d2.price}
الاسم: ${d2.name}
الموبايل: ${d2.phone}
المحافظة: ${d2.city}
العنوان: ${d2.address}

الإجمالي التقديري: <b>${egp(q.total)}</b>
العربون (٢٥٪): <b>${egp(q.deposit)}</b>
الباقي عند الاستلام: ${egp(q.balance)}`,
        { reply_markup: confirmKeyboard() },
      );
    }
    default:
      return send(chatId, "ابعت /start لو عايز تبدأ من جديد.");
  }
}

async function handleCallback(cq) {
  const chatId = cq.message.chat.id;
  const s = await getSession(chatId);
  const data = s?.data ?? {};

  if (cq.data.startsWith("cat:")) {
    const cat = CATS.find((c) => c.id === cq.data.slice(4)) ?? CATS[0];
    const q = quote(data.price, cat);
    await setSession(chatId, "name", { ...data, cat: cat.id });
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: cat.label });
    return send(
      chatId,
      `<b>${cat.label}</b> — $${data.price}

سعر المنتج: ${egp(q.goods)}
الشحن الدولي (تقديري): ${egp(q.ship)}
الجمارك والضريبة: ${egp(q.customs)}
خدمتنا (${CFG.marginPct}٪): ${egp(q.margin)}
<b>الإجمالي: ${egp(q.total)}</b>
العربون (٢٥٪): <b>${egp(q.deposit)}</b> — الباقي عند الاستلام

السعر تقديري وبنأكده قبل الشراء.
دلوقتي اكتب <b>اسمك بالكامل</b>.`,
    );
  }

  if (cq.data === "no") {
    await clearSession(chatId);
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اتلغى" });
    return send(chatId, "تم إلغاء الطلب. ابعت /start لو عايز تبدأ من جديد.");
  }

  if (cq.data === "ok") {
    const cat = CATS.find((c) => c.id === data.cat) ?? CATS[0];
    const q = quote(data.price, cat);
    const ref = orderRef();
    try {
      await saveOrder({
        ref,
        name: data.name,
        phone: data.phone,
        city: data.city,
        address: data.address,
        shein_link: data.link,
        price_usd: data.price,
        category: cat.label,
        total_egp: Math.round(q.total),
        deposit_egp: Math.round(q.deposit),
        notes: "telegram bot",
        source: "telegram",
      });
    } catch (e) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "حصلت مشكلة" });
      return send(chatId, "حصلت مشكلة في تسجيل الطلب. جرّب تاني بعد شوية.");
    }
    await clearSession(chatId);
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "تم" });

    await send(
      chatId,
      `✅ <b>تم تسجيل طلبك</b>
رقم الطلب: <code>${ref}</code>

ادفع العربون <b>${egp(q.deposit)}</b> على:
• إنستاباي: <code>${CFG.instapay}</code>
• فودافون كاش: <code>${CFG.vodafoneCash}</code>

بعد التحويل ابعت صورة التحويل هنا مع رقم الطلب، وهنأكد ونبدأ الشراء. التوصيل ٣–٤ أسابيع.`,
    );

    const owner = ENV("OWNER_CHAT_ID");
    if (owner) {
      await send(
        owner,
        `🛒 <b>طلب جديد</b> ${ref}
${data.name} — ${data.phone}
${data.city} — ${data.address}
${cat.label} $${data.price} → ${egp(q.total)} (عربون ${egp(q.deposit)})
${data.link}`,
      );
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

  // one-shot admin: register the Telegram webhook without exposing the token
  if (action === "setwebhook" || action === "webhookinfo") {
    if (!ENV("SETUP_KEY") || req.headers.get("x-setup-key") !== ENV("SETUP_KEY")) {
      return new Response("forbidden", { status: 403 });
    }
    if (action === "webhookinfo") {
      const info = await tg("getWebhookInfo", {});
      return Response.json(info);
    }
    const r = await tg("setWebhook", {
      url: `${ENV("SUPABASE_URL")}/functions/v1/telegram-bot`,
      secret_token: ENV("TELEGRAM_WEBHOOK_SECRET"),
      allowed_updates: ["message", "callback_query"],
    });
    return Response.json(r);
  }

  // Telegram secret token check
  const secret = ENV("TELEGRAM_WEBHOOK_SECRET");
  if (secret && req.headers.get("x-telegram-bot-api-secret-token") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  try {
    const update = await req.json();
    await handleUpdate(update);
  } catch (e) {
    console.error(e);
  }
  return new Response("ok");
});
