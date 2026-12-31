// Telegram bot for ستايل بوكس / KOKO — SHEIN → Egypt concierge
// Supabase Edge Function (Deno). No imports: plain fetch.
// Env: TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OWNER_CHAT_ID, SETUP_KEY, TELEGRAM_WEBHOOK_SECRET
//
// Flow: customer sends a SHEIN link -> we park the session as "awaiting_price"
// and the operator (Instinct) looks up the real price on SHEIN, then calls
//   POST ?action=quote  {"chat_id": ..., "price_usd": 18.5}
// which resumes the flow (category buttons -> breakdown -> details -> order).

const CFG = {
  fx: 53,
  shipUsd: 10,
  marginPct: 10,
  depositPct: 25,
  vatPct: 14,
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

// ---- storage (Supabase REST) ----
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

async function saveSession(chatId, patch) {
  await fetch(`${REST()}/bot_sessions?on_conflict=chat_id`, {
    method: "POST",
    headers: { ...H(), Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ chat_id: chatId, updated_at: new Date().toISOString(), ...patch }),
  });
}

async function patchSession(chatId, patch) {
  await fetch(`${REST()}/bot_sessions?chat_id=eq.${chatId}`, {
    method: "PATCH",
    headers: { ...H(), Prefer: "return=minimal" },
    body: JSON.stringify({ updated_at: new Date().toISOString(), ...patch }),
  });
}

async function pendingAll() {
  const [tgRows, siteRows] = await Promise.all([
    fetch(`${REST()}/bot_sessions?status=eq.awaiting_price&select=chat_id,link,requested_at&order=requested_at.asc`, { headers: H() })
      .then((r) => r.json()).catch(() => []),
    fetch(`${REST()}/site_requests?status=eq.awaiting_price&select=ref,name,phone,city,address,link,category,note,created_at&order=created_at.asc`, { headers: H() })
      .then((r) => r.json()).catch(() => []),
  ]);
  const tg = (Array.isArray(tgRows) ? tgRows : []).map((r) => ({ source: "telegram", ...r }));
  const site = (Array.isArray(siteRows) ? siteRows : []).map((r) => ({ source: "site", ...r, requested_at: r.created_at }));
  return [...tg, ...site];
}

const waLink = (phone, text) => {
  const digits = String(phone).replace(/[^0-9]/g, "").replace(/^0/, "");
  return `https://wa.me/20${digits}?text=${encodeURIComponent(text)}`;
};

async function quoteSite(ref, priceUsd, category, colors, sizes) {
  const cat = CATS.find((c) => c.id === category || c.label === category) ?? CATS[0];
  const q = quote(priceUsd, cat);
  const r = await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(ref)}`, {
    method: "PATCH",
    headers: { ...H(), Prefer: "return=representation" },
    body: JSON.stringify({
      status: "priced",
      price_usd: priceUsd,
      priced_at: new Date().toISOString(),
      total_egp: Math.round(q.total),
      deposit_egp: Math.round(q.deposit),
    }),
  });
  const rows = await r.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return { ok: false, error: "request not found" };
  const msg = `أهلاً ${row.name}، بخصوص طلبك من SHEIN (${ref}):\nسعر المنتج $${priceUsd}\nالإجمالي التقديري شامل الشحن والجمارك: ${egp(q.total)}\nالعربون (٢٥٪): ${egp(q.deposit)} — الباقي عند الاستلام.\nتحب نكمل؟`;
  return {
    ok: true,
    source: "site",
    ref,
    name: row.name,
    phone: row.phone,
    total_egp: Math.round(q.total),
    deposit_egp: Math.round(q.deposit),
    whatsapp: waLink(row.phone, msg),
    message: msg,
  };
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

// ---- copy ----
const WELCOME = `أهلاً بيك في <b>SHEIN BY KOKO</b> 👋
بنطلب لك أي حاجة من SHEIN وتستلمها في مصر بسعر نهائي بالجنيه، شامل الشحن والجمارك.

ابعتلينك لينك المنتج من SHEIN، وهنراجع السعر الحقيقي عليه ونسعّرلك الطلب في دقائق.`;

const HELP = `<b>إزاي بنشتغل</b>
١. تبعت لينك المنتج من SHEIN.
٢. نراجع السعر الحقيقي على SHEIN ونسعّرلك الإجمالي بالجنيه شامل الشحن والجمارك وخدمتنا.
٣. تبعت بياناتك (الاسم، الموبايل، المحافظة، العنوان).
٤. تدفع عربون ٢٥٪ إنستاباي أو فودافون كاش، والباقي عند الاستلام.
٥. التوصيل ٣–٤ أسابيع.

/start للبدء من جديد · /cancel للإلغاء`;

const catKeyboard = () => {
  const rows = [];
  for (let i = 0; i < CATS.length; i += 2) {
    rows.push(CATS.slice(i, i + 2).map((c) => ({ text: c.label, callback_data: "cat:" + c.id })));
  }
  return { inline_keyboard: rows };
};

const optionKeyboard = (prefix, items) => {
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map((label, j) => ({ text: label, callback_data: prefix + (i + j) })));
  }
  return { inline_keyboard: rows };
};

const confirmKeyboard = () => ({
  inline_keyboard: [[{ text: "✅ تأكيد الطلب", callback_data: "ok" }, { text: "❌ إلغاء", callback_data: "no" }]],
});

function picksLine(data) {
  const bits = [];
  if (data?.color) bits.push("اللون: " + data.color);
  if (data?.size) bits.push("المقاس: " + data.size);
  return bits.length ? bits.join(" · ") + "\n" : "";
}

function breakdownText(cat, price, header, data) {
  const q = quote(price, cat);
  return `${header ? header + "\n\n" : ""}<b>${cat.label}</b> — $${price}
${picksLine(data)}
سعر المنتج: ${egp(q.goods)}
الشحن الدولي (تقديري): ${egp(q.ship)}
الجمارك والضريبة: ${egp(q.customs)}
خدمتنا (${CFG.marginPct}٪): ${egp(q.margin)}
<b>الإجمالي: ${egp(q.total)}</b>
العربون (٢٥٪): <b>${egp(q.deposit)}</b> — الباقي عند الاستلام

السعر تقديري وبنأكده قبل الشراء.`;
}

const orderRef = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return "SB-" + String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    String(Math.floor(1000 + Math.random() * 9000));
};

// ---- operator actions ----
async function adminQuote(chatId, priceUsd, categoryId, colors, sizes) {
  const s = await getSession(chatId);
  if (!s) return { ok: false, error: "no session" };
  const data = s.data ?? {};
  const cat = categoryId ? CATS.find((c) => c.id === categoryId || c.label === categoryId) : null;

  if (cat) {
    const col = Array.isArray(colors) && colors.length ? colors.map(String) : null;
    const siz = Array.isArray(sizes) && sizes.length ? sizes.map(String) : null;
    const nextStep = col ? "color" : siz ? "size" : "name";
    await patchSession(chatId, {
      step: nextStep,
      status: "active",
      price_usd: priceUsd,
      priced_at: new Date().toISOString(),
      data: { ...data, cat: cat.id, price: priceUsd, colors: col, sizes: siz },
    });
    const q = quote(priceUsd, cat);
    const head = "راجعنا المنتج ✅ السعر على SHEIN: $" + priceUsd;
    if (col) {
      await send(chatId, head + "\nاختار اللون:", { reply_markup: optionKeyboard("col:", col) });
    } else if (siz) {
      await send(chatId, head + "\nاختار المقاس:", { reply_markup: optionKeyboard("size:", siz) });
    } else {
      await send(chatId, breakdownText(cat, priceUsd, head, {}) + "\n\nدلوقتي اكتب <b>اسمك بالكامل</b>.");
    }
    return {
      ok: true, chat_id: chatId, price_usd: priceUsd, category: cat.id,
      colors: col, sizes: siz, next_step: nextStep,
      total_egp: Math.round(q.total), deposit_egp: Math.round(q.deposit),
    };
  }

  await patchSession(chatId, { step: "category", status: "active", price_usd: priceUsd, priced_at: new Date().toISOString() });
  const q = quote(priceUsd, CATS[0]);
  await send(
    chatId,
    `راجعنا المنتج ✅ السعر على SHEIN: <b>$${priceUsd}</b>`,
    { reply_markup: catKeyboard() },
  );
  return { ok: true, chat_id: chatId, price_usd: priceUsd, total_egp: Math.round(q.total) };
}

async function adminReject(chatId, reason) {
  await clearSession(chatId);
  await send(
    chatId,
    `معلش، المنتج ده مش متاح للطلب دلوقتي${reason ? ": " + reason : ""}.
لو عندك لينك تاني ابعتهولي وأنا أسعّره لك على طول.`,
  );
  return { ok: true, chat_id: chatId };
}

// ---- update handling ----
async function handleUpdate(u) {
  if (u.callback_query) return handleCallback(u.callback_query);
  const msg = u.message;
  if (!msg || !msg.text) return;
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const s = await getSession(chatId);

  if (text === "/start") {
    await saveSession(chatId, { step: "link", status: "active", data: {} });
    return send(chatId, WELCOME);
  }
  if (text === "/help") return send(chatId, HELP);
  if (text === "/cancel") {
    await clearSession(chatId);
    return send(chatId, "تم الإلغاء. ابعت /start لو عايز تبدأ من جديد.");
  }
  if (!s) {
    await saveSession(chatId, { step: "link", status: "active", data: {} });
    return send(chatId, "ابعتلينك لينك المنتج من SHEIN وأنا أسعّره لك، أو /help.");
  }

  switch (s.step) {
    case "link": {
      if (!/shein\./i.test(text) || !/^https?:\/\//i.test(text)) {
        return send(chatId, "اللينك لازم يكون من SHEIN ويبدأ بـ https. جرّب تاني.");
      }
      const data = { ...(s.data ?? {}), link: text };
      await saveSession(chatId, {
        step: "awaiting_price",
        status: "awaiting_price",
        link: text,
        data,
        requested_at: new Date().toISOString(),
        price_usd: null,
      });
      await send(
        chatId,
        "وصلني اللينك ✅\nبراجع السعر الحقيقي عليه على SHEIN وأرد عليك بالسعر النهائي بالجنيه في دقائق (مش هتحتاج تعمل حاجة).",
      );
      const owner = ENV("OWNER_CHAT_ID");
      if (owner) {
        await send(owner, `🔎 <b>طلب سعر جديد</b>\n${text}\nchat_id: <code>${chatId}</code>`);
      }
      return;
    }
    case "awaiting_price": {
      return send(chatId, "براجع السعر حالًا، هبعتلك السعر النهائي في دقائق 🙏");
    }
    case "name": {
      if (text.length < 3) return send(chatId, "اكتب الاسم بالكامل.");
      await saveSession(chatId, { step: "phone", data: { ...(s.data ?? {}), name: text } });
      return send(chatId, "اكتب رقم موبايلك المصري (١١ رقم يبدأ بـ 01).");
    }
    case "phone": {
      const phone = text.replace(/[\s-]/g, "");
      if (!/^01[0125][0-9]{8}$/.test(phone)) return send(chatId, "الرقم مش صحيح. اكتبه بالشكل ده: 01xxxxxxxxx");
      await saveSession(chatId, { step: "city", data: { ...(s.data ?? {}), phone } });
      return send(chatId, "اكتب اسم المحافظة.");
    }
    case "city": {
      await saveSession(chatId, { step: "address", data: { ...(s.data ?? {}), city: text } });
      return send(chatId, "اكتب العنوان بالتفصيل: الشارع، رقم العمارة، الدور، الشقة، وأقرب علامة مميزة.");
    }
    case "address": {
      if (text.length < 10) return send(chatId, "اكتب العنوان بالتفصيل أكتر.");
      const data = { ...(s.data ?? {}), address: text };
      await saveSession(chatId, { step: "confirm", data });
      const cat = CATS.find((c) => c.id === data.cat) ?? CATS[0];
      const q = quote(data.price, cat);
      return send(
        chatId,
        `<b>ملخص الطلب</b>
المنتج: ${cat.label} — $${data.price}
${picksLine(data)}الاسم: ${data.name}
الموبايل: ${data.phone}
المحافظة: ${data.city}
العنوان: ${data.address}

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
    const price = s?.price_usd ?? data.price;
    if (!price) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "لحظة، بنراجع السعر" });
      return send(chatId, "لحظة واحدة، براجع السعر وأرد عليك.");
    }
    const q = quote(price, cat);
    await saveSession(chatId, { step: "name", status: "active", data: { ...data, cat: cat.id, price } });
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: cat.label });
    return send(chatId, breakdownText(cat, price) + "\n\nدلوقتي اكتب <b>اسمك بالكامل</b>.");
  }

  if (cq.data.startsWith("col:") || cq.data.startsWith("size:")) {
    const isColor = cq.data.startsWith("col:");
    const idx = Number(cq.data.split(":")[1]);
    const list = (isColor ? s?.data?.colors : s?.data?.sizes) ?? [];
    const pick = list[idx];
    if (!pick) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اختار من الأزرار" });
      return;
    }
    const nextData = { ...data, ...(isColor ? { color: pick } : { size: pick }) };
    const cat = CATS.find((c) => c.id === nextData.cat) ?? CATS[0];
    const price = s?.price_usd ?? nextData.price;
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: pick });

    if (isColor && Array.isArray(nextData.sizes) && nextData.sizes.length) {
      await saveSession(chatId, { step: "size", status: "active", data: nextData });
      return send(chatId, "اختار المقاس:", { reply_markup: optionKeyboard("size:", nextData.sizes) });
    }
    await saveSession(chatId, { step: "name", status: "active", data: nextData });
    return send(
      chatId,
      breakdownText(cat, price, "تمام ✅", nextData) + "\n\nدلوقتي اكتب <b>اسمك بالكامل</b>.",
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
        color: data.color ?? null,
        size: data.size ?? null,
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
${cat.label} $${data.price}${data.color ? " · " + data.color : ""}${data.size ? " · " + data.size : ""} → ${egp(q.total)} (عربون ${egp(q.deposit)})
${data.link}`,
      );
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

  // ---- operator/admin endpoints (guarded by SETUP_KEY) ----
  if (action) {
    if (!ENV("SETUP_KEY") || req.headers.get("x-setup-key") !== ENV("SETUP_KEY")) {
      return new Response("forbidden", { status: 403 });
    }
    if (action === "me") return Response.json(await tg("getMe", {}));
    if (action === "webhookinfo") return Response.json(await tg("getWebhookInfo", {}));
    if (action === "setwebhook") {
      return Response.json(await tg("setWebhook", {
        url: `${ENV("SUPABASE_URL")}/functions/v1/telegram-bot`,
        secret_token: ENV("TELEGRAM_WEBHOOK_SECRET"),
        allowed_updates: ["message", "callback_query"],
      }));
    }
    if (action === "pending") return Response.json(await pendingAll());
    if (action === "quote_site") {
      const body = await req.json().catch(() => ({}));
      if (!body.ref || !(body.price_usd > 0)) {
        return Response.json({ ok: false, error: "ref and price_usd required" }, { status: 400 });
      }
      return Response.json(await quoteSite(body.ref, Number(body.price_usd), body.category, body.colors, body.sizes));
    }
    if (action === "reject_site") {
      const body = await req.json().catch(() => ({}));
      if (!body.ref) return Response.json({ ok: false, error: "ref required" }, { status: 400 });
      await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(body.ref)}`, {
        method: "PATCH",
        headers: { ...H(), Prefer: "return=minimal" },
        body: JSON.stringify({ status: "rejected", note: body.reason ?? null }),
      });
      return Response.json({ ok: true, source: "site", ref: body.ref });
    }
    if (action === "quote") {
      const body = await req.json().catch(() => ({}));
      if (!body.chat_id || !(body.price_usd > 0)) {
        return Response.json({ ok: false, error: "chat_id and price_usd required" }, { status: 400 });
      }
      return Response.json(await adminQuote(body.chat_id, Number(body.price_usd), body.category, body.colors, body.sizes));
    }
    if (action === "notify") {
      const body = await req.json().catch(() => ({}));
      if (!body.chat_id || !body.text) return Response.json({ ok: false, error: "chat_id and text required" }, { status: 400 });
      const r = await send(body.chat_id, body.text);
      return Response.json({ ok: r.ok !== false, chat_id: body.chat_id });
    }
    if (action === "reject") {
      const body = await req.json().catch(() => ({}));
      if (!body.chat_id) return Response.json({ ok: false, error: "chat_id required" }, { status: 400 });
      return Response.json(await adminReject(body.chat_id, body.reason));
    }
    return Response.json({ ok: false, error: "unknown action" }, { status: 400 });
  }

  // ---- Telegram webhook ----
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
