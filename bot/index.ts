// Telegram bot — KOKO / SHEIN → Egypt concierge
// Supabase Edge Function (Deno). Plain fetch, no imports.
// Env: TELEGRAM_BOT_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OWNER_CHAT_ID, SETUP_KEY, TELEGRAM_WEBHOOK_SECRET
//
// Customer: sends a SHEIN link -> session parks as "awaiting_price" and the operator is alerted.
// Operator (Instinct): POST ?action=quote {chat_id, price_usd, category, colors[], sizes[]}
//   -> customer picks colour/size, then sees the cart with "add another item" / "checkout".

const CFG = {
  fx: 53,
  shipUsd: 10,
  marginPct: 10,
  depositPct: 25,
  vatPct: 14,
  instapay: "",
  vodafoneCash: "",
  accountName: "",
  // Real payment details have not arrived yet: no transfer instructions go out until they do.
  paymentsLive: false,
  holdLine: "هنتواصل معاك لتأكيد الدفع — متتحولش أي مبلغ دلوقتي",
  replyWindow: "خلال ١٥–٣٠ دقيقة",
  hours: "من ١٠ صباحًا لـ ١٠ مساءً",
};

const GOVS = [
  "القاهرة", "الجيزة", "الإسكندرية", "القليوبية", "الشرقية", "الدقهلية", "الغربية", "المنوفية",
  "البحيرة", "كفر الشيخ", "دمياط", "بورسعيد", "الإسماعيلية", "السويس", "شمال سيناء", "جنوب سيناء",
  "الفيوم", "بني سويف", "المنيا", "أسيوط", "سوهاج", "قنا", "الأقصر", "أسوان", "البحر الأحمر",
  "مطروح", "الوادي الجديد",
];

function normalizePhone(raw) {
  const map = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
  let p = String(raw || "").replace(/[٠-٩]/g, (d) => map[d] || d).replace(/[\s\-()]/g, "");
  p = p.replace(/^\+?20/, "0").replace(/^0020/, "0");
  if (/^1[0125][0-9]{8}$/.test(p)) p = "0" + p;
  return p;
}

const CATS = [
  { id: "clothing", label: "ملابس", duty: 40 },
  { id: "shoes_bags", label: "أحذية وشنط", duty: 60 },
  { id: "accessories", label: "إكسسوارات", duty: 40 },
  { id: "cosmetics", label: "مستحضرات تجميل", duty: 45 },
  { id: "home", label: "مستلزمات منزلية", duty: 40 },
  { id: "kids", label: "أطفال ولعب", duty: 40 },
];

const ENV = (k) => Deno.env.get(k) ?? "";

// Test traffic must never reach the owner's chat.
const TEST_IDS = (ENV("TEST_CHAT_IDS") ?? "").split(",").map((x) => Number(x.trim())).filter((n) => n > 0);
const isTestChat = (chatId) => Number(chatId) < 1000000 || TEST_IDS.includes(Number(chatId));

async function notifyOwner(text, chatId) {
  const owner = ENV("OWNER_CHAT_ID");
  if (!owner) return;
  if (chatId !== undefined && isTestChat(chatId)) return; // silent for test sessions
  const r = await send(owner, text);
  if (r?.ok) return;
  // HTML rejected or Telegram error: strip tags and resend so the alert still lands.
  const plain = String(text).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const r2 = await tg("sendMessage", { chat_id: owner, text: plain, disable_web_page_preview: true });
  console.log("owner alert fallback", JSON.stringify(r), JSON.stringify(r2).slice(0, 200));
}
const catOf = (id) => CATS.find((c) => c.id === id || c.label === id) ?? null;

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

// ---- storage ----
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

// ---- cart maths ----
const itemTotal = (it) => quote(it.price, catOf(it.cat) ?? CATS[0]).total;

function cartTotals(items) {
  const total = items.reduce((sum, it) => sum + itemTotal(it), 0);
  return { total, deposit: total * (CFG.depositPct / 100), balance: total * (1 - CFG.depositPct / 100) };
}

function itemLine(it, i) {
  const bits = [it.color, it.size].filter(Boolean).join(" · ");
  return `${i + 1}) ${catOf(it.cat)?.label ?? "منتج"}${bits ? " — " + bits : ""} — ${egp(itemTotal(it))}`;
}

function cartText(items) {
  const t = cartTotals(items);
  return `<b>سلة الطلب</b>
${items.map(itemLine).join("\n")}

الإجمالي: <b>${egp(t.total)}</b>
العربون (٢٥٪): <b>${egp(t.deposit)}</b> — الباقي عند الاستلام`;
}

// ---- keyboards ----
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

const cartKeyboard = (items = []) => {
  const rows = items.map((it, i) => [{
    text: `🗑 حذف ${i + 1}) ${catOf(it.cat)?.label ?? "منتج"}`,
    callback_data: "del:" + i,
  }]);
  rows.push([
    { text: "➕ أضف صنف جديد للسلة", callback_data: "add" },
    { text: "✅ إتمام الطلب", callback_data: "done" },
  ]);
  return { inline_keyboard: rows };
};

const confirmKeyboard = () => ({
  inline_keyboard: [[{ text: "✅ تأكيد الطلب", callback_data: "ok" }, { text: "❌ إلغاء", callback_data: "no" }]],
});

function parsePriceFromOcr(text) {
  if (!text) return null;
  const lines = String(text).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const cands = [];
  for (const line of lines) {
    const m = line.match(/(\d{1,4})[.,](\d{2})/);
    if (!m) continue;
    const val = parseFloat(m[1] + "." + m[2]);
    if (val > 0.5 && val <= 2000) cands.push(val);
  }
  if (!cands.length) {
    // fall back to a plain integer with a currency marker
    for (const line of lines) {
      const m = line.match(/(?:\$|SR|#|ريال)\s?(\d{1,4})/);
      if (m) {
        const val = parseFloat(m[1]);
        if (val > 0.5 && val <= 2000) cands.push(val);
      }
    }
  }
  if (!cands.length) return null;
  return cands[0];
}

// SHEIN screenshots for our market come from the Saudi store: SAR ÷ 3.75 = USD.
function detectCurrency(text) {
  const t = String(text || "");
  if (/ج\.?\s?م|EGP|جنيه/i.test(t)) return "EGP";
  if (/﷼|ر\.?\s?س|SAR|(?:^|\s)SR\s?\d|\d\s?SR/i.test(t)) return "SAR";
  if (/\$|USD/i.test(t)) return "USD";
  return "SAR";
}

function toUsd(value, currency) {
  if (currency === "USD") return value;
  if (currency === "EGP") return value / CFG.fx;
  return value / 3.75;
}

function categoryFromTitle(title) {
  const t = String(title || "").toLowerCase();
  if (/shoe|boot|sneaker|heel|sandal|slipper|حذاء|كوتشي|شوز|صندل/.test(t)) return "shoes_bags";
  if (/bag|tote|backpack|purse|luggage|حقيب|شنط|شنطة/.test(t)) return "shoes_bags";
  if (/makeup|cosmetic|perfume|serum|lipstick|skincare|fragrance|عطر|مكياج|كريم/.test(t)) return "cosmetics";
  if (/toy|kids|children|baby|أطفال|لعبة/.test(t)) return "kids";
  if (/home|kitchen|pillow|curtain|towel|مطبخ|منزل|وسادة/.test(t)) return "home";
  return "clothing";
}

async function ocrImageUrl(url) {
  try {
    const img = await fetch(url);
    if (!img.ok) return null;
    const blob = await img.blob();
    const fd = new FormData();
    fd.append("apikey", ENV("OCR_SPACE_API_KEY") || "helloworld");
    fd.append("language", "eng");
    fd.append("isOverlayRequired", "false");
    fd.append("scale", "true");
    fd.append("file", blob, "shot.png");
    const r = await fetch("https://api.ocr.space/parse/image", { method: "POST", body: fd });
    const j = await r.json();
    return j?.ParsedResults?.[0]?.ParsedText ?? null;
  } catch (_) {
    return null;
  }
}

function extractSheinLink(text) {
  const raw = String(text || "").trim();
  let m = raw.match(/https?:\/\/[^\s]+/i);
  if (!m) m = raw.match(/(?:www\.)?[a-z0-9.-]*shein[a-z0-9.-]*\.[a-z]{2,}[^\s]*/i);
  if (!m) return null;
  let url = m[0].replace(/[.,،)\]"'!؟?]+$/g, "");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  if (!/shein|onelink\.me/i.test(url)) return null;
  return url;
}

// Canonical product URL: scheme + host + path up to the product id, no tracking query.
function normalizeProductUrl(raw) {
  if (!raw) return null;
  let u = String(raw).trim();
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const p = new URL(u);
    let path = p.pathname.replace(/\/+$/, "");
    const m = path.match(/^(.*?-p-\d+\.html)/i);
    if (m) path = m[1];
    if (!path) return null;
    return `https://${p.hostname}${path}`;
  } catch (_) {
    return null;
  }
}

// Share links (onelink.shein.com etc.) are landing pages: pull the product id and title out of them.
async function resolveItem(it) {
  const raw = it.link ? String(it.link).trim() : null;
  let link = null;
  let title = it.title ?? null;
  let productId = null;
  if (raw) {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
    link = normalizeProductUrl(withScheme);
    const isShare = /onelink\.|share\.|\/\/s\./i.test(withScheme) || !/-p-\d+\.html/i.test(withScheme);
    if (isShare) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 5000);
        const r = await fetch(withScheme, { redirect: "follow", signal: ctl.signal, headers: { "User-Agent": "Mozilla/5.0" } });
        clearTimeout(timer);
        const finalUrl = r.url || "";
        const body = await r.text().catch(() => "");
        const norm = normalizeProductUrl(finalUrl);
        if (norm && /-p-\d+\.html/i.test(norm)) {
          link = norm;
        } else {
          const m = body.match(/goods_id(?:%22%3A%22|"?\s*[:=]\s*"?)(\d{6,})/) ||
            body.match(/product_id(?:%22%3A%22|"?\s*[:=]\s*"?)(\d{6,})/);
          if (m) productId = m[1];
        }
        if (!title) {
          const t = body.match(/<title>([^<]{10,300})<\/title>/i);
          if (t) title = t[1].trim();
        }
      } catch (_) {}
    }
  }
  return { link, title, product_id: productId };
}

// One entry per item: exactly what the operator needs to place the SHEIN order.
async function readyItems(items) {
  const src = items ?? [];
  const resolved = await Promise.all(src.map((it) => resolveItem(it)));
  return src.map((it, i) => ({
    n: i + 1,
    title: resolved[i].title,
    product_id: resolved[i].product_id ?? null,
    link: resolved[i].link,
    color: it.color ?? null,
    size: it.size ?? null,
    price_usd: Math.round(Number(it.price ?? 0) * 100) / 100,
    category: catOf(it.cat)?.id ?? "clothing",
    total_egp: Math.round(itemTotal(it)),
  }));
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function confirmText(ref, items, t) {
  const pay = CFG.paymentsLive
    ? `حوّل على:
• إنستاباي: <code>${CFG.instapay}</code>
• فودافون كاش: <code>${CFG.vodafoneCash}</code>
(اتأكد إن الاسم الظاهر: ${CFG.accountName})`
    : `💳 ${CFG.holdLine}`;
  return `✅ <b>تم تسجيل طلبك</b>
رقم الطلب: <code>${ref}</code>

${items.map(itemLine).join("\n")}

الإجمالي: <b>${egp(t.total)}</b> — العربون: <b>${egp(t.deposit)}</b>
الباقي عند الاستلام: ${egp(t.balance)}

${pay}

التوصيل ٣–٤ أسابيع. لو المنتج خلص أو مش متاح، العربون بيرجعلك كامل.`;
}

async function buildOrder(ref, chatId, data, items, t) {
  const ready = await readyItems(items);
  const first = ready[0] ?? {};
  const row = {
    ref,
    name: data.name,
    phone: data.phone,
    city: data.city,
    address: data.address,
    shein_link: first.link ?? null,
    price_usd: Math.round(ready.reduce((s, it) => s + it.price_usd, 0) * 100) / 100,
    category: ready.map((it) => catOf(it.category)?.label ?? "منتج").join(" + "),
    color: first.color ?? null,
    size: first.size ?? null,
    total_egp: Math.round(t.total),
    deposit_egp: Math.round(t.deposit),
    items: ready,
    chat_id: chatId,
    notes: "telegram bot",
    source: "telegram",
  };
  const blocks = ready.map((it) => {
    const head = `<b>${it.n}) ${it.title ? esc(it.title.slice(0, 70)) : (catOf(it.category)?.label ?? "منتج")}</b>`;
    const opts = `لون: ${esc(it.color) || "—"} · مقاس: ${esc(it.size) || "—"} · $${it.price_usd}`;
    const link = it.link ? `اللينك: ${esc(it.link)}` : "⚠️ اللينك مش موجود — اطلبه من العميل";
    return `${head}\n${opts}\n${link}\n${egp(it.total_egp)}`;
  });
  const missing = ready.filter((it) => !it.link).length;
  const alert = [
    `🛒 <b>طلب جديد</b> ${ref}`,
    `${esc(data.name)} — ${esc(data.phone)}`,
    `${esc(data.city)} — ${esc(data.address)}`,
    "",
    blocks.join("\n\n"),
    "",
    `الإجمالي: <b>${egp(t.total)}</b> · عربون ${egp(t.deposit)} · باقي ${egp(t.balance)}`,
    `chat_id: <code>${chatId}</code>`,
    missing ? "⚠️ فيه صنف من غير لينك — مش جاهز للشراء." : "✅ جاهز للشراء على SHEIN.",
  ].join("\n");
  return { row, alert, ready };
}

const orderRef = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return "SB-" + String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    String(Math.floor(1000 + Math.random() * 9000));
};

const WELCOME = `أهلًا بيك في <b>SHEIN BY KOKO</b> 👋
نفسك في حاجة من SHEIN؟ إحنا نطلبها لك وتوصلك لحد باب البيت.

١. ابعتلنا لينك المنتج
٢. نقولك السعر النهائي بالجنيه (شامل الشحن والجمارك)
٣. عربون ٢٥٪، والباقي لما تستلم — وتفاصيل الدفع بتوصلك بعد تأكيد الطلب

التوصيل من ٣ لـ ٤ أسابيع، وبنوصل لكل المحافظات.
لو المنتج خلص أو المقاس مش موجود، العربون بيرجعلك كامل.

يلا ابعت أول لينك 👇`;

const HELP = `<b>إزاي بنشتغل</b>
١. تبعت لينك المنتج من SHEIN.
٢. نراجع السعر الحقيقي عليه ونسعّره لك بالجنيه شامل الشحن والجمارك.
٣. تختار اللون والمقاس لو موجودين، وتقدر تضيف صنف تاني للسلة.
٤. تبعت بياناتك (الاسم، الموبايل، المحافظة، العنوان).
٥. عربون ٢٥٪ (هنبعتلك تفاصيل الدفع أول ما تتأكد)، والباقي عند الاستلام.

/status لمتابعة آخر طلب · /start للبدء من جديد · /cancel للإلغاء`;

// ---- cart finalisation ----
async function finalizeItem(chatId, s) {
  const data = s.data ?? {};
  const items = [...(data.items ?? [])];
  if (data.cur?.price) items.push(data.cur);
  await saveSession(chatId, { step: "cart", status: "active", data: { ...data, items, cur: null } });
  await send(chatId, cartText(items) + "\n\nتحب تضيف صنف تاني، تحذف حاجة، ولا نكمل؟", { reply_markup: cartKeyboard(items) });
  return items;
}

// ---- operator actions ----
async function adminQuote(chatId, priceUsd, categoryId, colors, sizes) {
  const s = await getSession(chatId);
  if (!s) return { ok: false, error: "no session" };
  const data = s.data ?? {};
  const cat = categoryId ? catOf(categoryId) : null;
  const colList = Array.isArray(colors) && colors.length ? colors.map(String) : null;
  const sizList = Array.isArray(sizes) && sizes.length ? sizes.map(String) : null;
  const cur = {
    link: s.link ?? data.cur?.link ?? null,
    price: priceUsd,
    cat: cat ? cat.id : null,
    colors: colList,
    sizes: sizList,
    color: colList && colList.length === 1 ? colList[0] : null, // single colour: no button needed
  };

  if (!cat) {
    // fallback: let the customer pick the category, then continue
    await patchSession(chatId, {
      step: "category", status: "active", price_usd: priceUsd,
      priced_at: new Date().toISOString(), data: { ...data, cur },
    });
    await send(chatId, `راجعنا المنتج ✅ السعر على SHEIN: <b>$${priceUsd}</b>`, { reply_markup: catKeyboard() });
    return { ok: true, chat_id: chatId, price_usd: priceUsd, next_step: "category" };
  }

  const nextStep = (cur.colors && cur.colors.length > 1) ? "color" : cur.sizes ? "size" : "cart";
  await patchSession(chatId, {
    step: nextStep, status: "active", price_usd: priceUsd,
    priced_at: new Date().toISOString(), data: { ...data, cur },
  });
  const head = `راجعنا المنتج ✅ السعر على SHEIN: <b>$${priceUsd}</b>\nالسعر ساري ٢٤ ساعة، وبعدها ممكن يتغير مع سعر SHEIN.`;
  const q = quote(priceUsd, cat);

  if (cur.colors && cur.colors.length > 1) {
    await send(chatId, head + "\nاختار اللون:", { reply_markup: optionKeyboard("col:", cur.colors) });
  } else if (cur.sizes) {
    await send(chatId, head + "\nاختار المقاس:\nمش متأكد من مقاسك؟ ابعت طولك ووزنك وهنساعدك تختار.", { reply_markup: optionKeyboard("size:", cur.sizes) });
  } else {
    const items = await finalizeItem(chatId, { ...s, data: { ...data, cur } });
    return {
      ok: true, chat_id: chatId, price_usd: priceUsd, category: cat.id,
      next_step: "cart", items: items.length,
      total_egp: Math.round(cartTotals(items).total), deposit_egp: Math.round(cartTotals(items).deposit),
    };
  }
  return {
    ok: true, chat_id: chatId, price_usd: priceUsd, category: cat.id, next_step: nextStep,
    colors: cur.colors, sizes: cur.sizes,
    total_egp: Math.round(q.total), deposit_egp: Math.round(q.deposit),
  };
}

async function adminReject(chatId, reason) {
  const s = await getSession(chatId);
  const items = s?.data?.items ?? [];
  if (items.length) {
    // keep the cart, drop only the item being quoted
    await patchSession(chatId, { step: "cart", status: "active", data: { ...(s?.data ?? {}), cur: null } });
    await send(chatId, `معلش، الصنف ده مش متاح${reason ? ": " + reason : ""}. سلة طلبك زي ما هي:`, { reply_markup: cartKeyboard(items) });
    await send(chatId, cartText(items));
    return { ok: true, chat_id: chatId, kept_items: items.length };
  }
  await clearSession(chatId);
  await send(chatId, `معلش، المنتج ده مش متاح للطلب دلوقتي${reason ? ": " + reason : ""}.\nلو عندك لينك تاني ابعتهولي.`);
  return { ok: true, chat_id: chatId };
}

const waLink = (phone, text) => {
  const digits = String(phone).replace(/[^0-9]/g, "").replace(/^0/, "");
  return `https://wa.me/20${digits}?text=${encodeURIComponent(text)}`;
};

async function quoteSite(ref, priceUsd, category, colors, sizes, items) {
  const r0 = await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(ref)}&select=*`, { headers: H() });
  const row = (await r0.json())?.[0];
  if (!row) return { ok: false, error: "request not found" };

  // multi-item quote when the operator sends a priced list, otherwise one item
  const priced = Array.isArray(items) && items.length
    ? items.map((it) => ({
      link: normalizeProductUrl(it.link ?? row.link),
      price: Number(it.price_usd),
      cat: catOf(it.category)?.id ?? catOf(row.category)?.id ?? "clothing",
      color: it.color ?? null,
      size: it.size ?? null,
      title: it.title ?? null,
    })).filter((it) => it.price > 0)
    : [{
      link: normalizeProductUrl(row.link),
      price: priceUsd,
      cat: catOf(category)?.id ?? catOf(row.category)?.id ?? "clothing",
      color: null,
      size: null,
      title: null,
    }];

  const total = priced.reduce((s, it) => s + itemTotal(it), 0);
  const deposit = total * (CFG.depositPct / 100);

  await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(ref)}`, {
    method: "PATCH",
    headers: { ...H(), Prefer: "return=minimal" },
    body: JSON.stringify({
      status: "priced",
      price_usd: priced.reduce((s, it) => s + it.price, 0),
      priced_at: new Date().toISOString(),
      total_egp: Math.round(total),
      deposit_egp: Math.round(deposit),
      items: priced,
    }),
  });

  const lines = priced.map((it, i) => itemLine({ ...it, price: it.price }, i)).join("\n");
  const msg = `أهلاً ${row.name}، بخصوص طلبك من SHEIN (${ref}):\n${lines}\n\nالإجمالي التقديري: ${egp(total)}\nالعربون (٢٥٪): ${egp(deposit)} — الباقي عند الاستلام.\nتحب نكمل؟`;
  return {
    ok: true, source: "site", ref, name: row.name, phone: row.phone,
    items: priced.length, total_egp: Math.round(total), deposit_egp: Math.round(deposit),
    whatsapp: waLink(row.phone, msg), message: msg,
  };
}

// ---- screenshot fast lane ----
async function handlePhoto(chatId, { fileId, imageUrl }) {
  await send(chatId, "استلمت الصورة 📸 بقرا السعر منها حالًا…");
  let url = imageUrl;
  if (!url && fileId) {
    const g = await tg("getFile", { file_id: fileId });
    const path = g?.result?.file_path;
    if (path) url = `https://api.telegram.org/file/bot${ENV("TELEGRAM_BOT_TOKEN")}/${path}`;
  }
  const text = url ? await ocrImageUrl(url) : null;
  const shown = parsePriceFromOcr(text);
  const ccy = shown ? detectCurrency(text) : null;
  const price = shown ? Math.round(toUsd(shown, ccy) * 100) / 100 : null;
  const titleLine = (text || "").split("\n").map((l) => l.trim())
    .find((l) => l.length > 25 && /[a-z]/i.test(l)) ?? "";

  const s = await getSession(chatId);
  const data = s?.data ?? {};

  if (!price) {
    await saveSession(chatId, {
      step: "needs_ocr", status: "needs_ocr",
      data: { ...data, cur: null, ocr_text: text ? text.slice(0, 500) : null },
      requested_at: new Date().toISOString(),
    });
    await send(chatId, "الصورة مش واضحة عندي 😅 ابعت سكرين شوت تاني بيظهر فيه سعر المنتج، أو ابعت اللينك كنص.");
    await notifyOwner(`📸 <b>صورة محتاجة قراءة</b>\nchat_id: <code>${chatId}</code>\nالمنتج: ${titleLine || "غير واضح"}`, chatId);
    return;
  }

  const cat = categoryFromTitle(titleLine);
  const q = quote(price, catOf(cat) ?? CATS[0]);
  const cur = {
    link: null, price, cat, colors: null, sizes: null,
    title: titleLine.slice(0, 120), source: "screenshot",
    shown_price: shown, shown_currency: ccy,
  };
  await saveSession(chatId, {
    step: "options_pending", status: "needs_options",
    price_usd: price, priced_at: new Date().toISOString(),
    data: { ...data, cur },
  });
  await send(
    chatId,
    `لقيت السعر في الصورة ✅ <b>$${price}</b> (${catOf(cat)?.label ?? "منتج"})
السعر على الصفحة: ${shown} ${ccy}
الإجمالي التقديري: <b>${egp(q.total)}</b> — العربون (٢٥٪): <b>${egp(q.deposit)}</b>

السعر ده من الصورة، وبنأكده على SHEIN قبل الشراء. لو الأرقام مش مطابقة قولّي.
ولو معاك لينك المنتج ابعتهولي — بيسرّع التنفيذ.
دلوقتي بضيف المقاسات والألوان المتاحة، لحظة 👇`,
  );
  await notifyOwner(
    `📸 <b>سعر من سكرين شوت</b> — $${price} (${catOf(cat)?.label ?? "منتج"})\n${titleLine || "بدون عنوان"}\nchat_id: <code>${chatId}</code> — محتاج <b>الألوان والمقاسات</b> (?action=options)`,
    chatId,
  );
}

async function adminOptions(chatId, colors, sizes) {
  const s = await getSession(chatId);
  if (!s) return { ok: false, error: "no session" };
  const data = s.data ?? {};
  const cur = { ...(data.cur ?? {}) };
  if (Array.isArray(colors) && colors.length) cur.colors = colors.map(String);
  if (Array.isArray(sizes) && sizes.length) cur.sizes = sizes.map(String);
  if (cur.colors?.length === 1) cur.color = cur.colors[0];

  const nextStep = (cur.colors && cur.colors.length > 1) ? "color" : cur.sizes?.length ? "size" : "cart";
  await saveSession(chatId, { step: nextStep, status: "active", data: { ...data, cur } });
  if (nextStep === "color") {
    await send(chatId, "اختار اللون:", { reply_markup: optionKeyboard("col:", cur.colors) });
  } else if (nextStep === "size") {
    await send(chatId, "اختار المقاس:\nمش متأكد من مقاسك؟ ابعت طولك ووزنك وهنساعدك تختار.", { reply_markup: optionKeyboard("size:", cur.sizes) });
  } else {
    await finalizeItem(chatId, { ...s, data: { ...data, cur } });
  }
  return { ok: true, chat_id: chatId, next_step: nextStep, colors: cur.colors ?? null, sizes: cur.sizes ?? null };
}

// ---- update handling ----
async function handleUpdate(u) {
  if (u.callback_query) return handleCallback(u.callback_query);
  const msg = u.message;
  if (!msg) return;
  const chatId = msg.chat.id;
  const s = await getSession(chatId);
  const data = s?.data ?? {};

  // Telegram "share my number" button
  if (msg.contact?.phone_number && s?.step === "phone") {
    const phone = normalizePhone(msg.contact.phone_number);
    if (!/^01[0125][0-9]{8}$/.test(phone)) {
      return send(chatId, "الرقم اللي وصل مش مصري. اكتبه بالشكل ده: 01xxxxxxxxx");
    }
    await saveSession(chatId, { step: "city", data: { ...data, phone } });
    await tg("sendMessage", { chat_id: chatId, text: "تمام ✅", reply_markup: { remove_keyboard: true } });
    return send(chatId, "اختار محافظتك:", { reply_markup: optionKeyboard("gov:", GOVS) });
  }

  if (msg.photo?.length) {
    const best = msg.photo[msg.photo.length - 1];
    return handlePhoto(chatId, { fileId: best.file_id });
  }

  if (!msg.text) {
    return send(
      chatId,
      "مش بنقدر نقرا الرسايل الصوتية 🙏\nابعت <b>لينك المنتج كنص</b> أو <b>سكرين شوت</b> لصفحة المنتج.",
    );
  }
  const text = msg.text.trim();

  if (text === "/start") {
    await saveSession(chatId, { step: "link", status: "active", data: { items: [], cur: null } });
    return send(chatId, WELCOME);
  }
  if (text === "/help") return send(chatId, HELP);
  if (text === "/status") {
    const r = await fetch(`${REST()}/orders?chat_id=eq.${chatId}&select=ref,total_egp,deposit_egp,created_at&order=id.desc&limit=1`, { headers: H() });
    const rows = await r.json();
    const o = Array.isArray(rows) ? rows[0] : null;
    if (!o) return send(chatId, "مفيش طلبات مسجلة على الشات ده لسه. ابعت لينك منتج ونبدأ.");
    const when = new Date(o.created_at).toLocaleDateString("ar-EG");
    return send(chatId, `📦 <b>آخر طلب</b>
رقم الطلب: <code>${o.ref}</code>
التاريخ: ${when}
الإجمالي: ${egp(o.total_egp)} — العربون: ${egp(o.deposit_egp)}
الحالة: بنراجع ونأكد التحويل، وهنبعتلك تحديث أول ما الطلب يتحرك.`);
  }
  if (text === "/cancel") {
    await clearSession(chatId);
    return send(chatId, "تم الإلغاء. ابعت /start لو عايز تبدأ من جديد.");
  }
  if (!s) {
    await saveSession(chatId, { step: "link", status: "active", data: { items: [], cur: null } });
    return send(chatId, "ابعتلينك المنتج من SHEIN وأنا أسعّره لك، أو /help.");
  }

  switch (s.step) {
    case "link": {
      const url = extractSheinLink(text);
      if (!url) {
        return send(
          chatId,
          "مش لاقي لينك SHEIN في الرسالة 🤔\nانسخ لينك المنتج من تطبيق SHEIN نفسه (زرار المشاركة ← نسخ اللينك) وابعته هنا.",
        );
      }
      await saveSession(chatId, {
        step: "awaiting_price", status: "awaiting_price", link: url,
        requested_at: new Date().toISOString(), price_usd: null,
        data: { ...data, cur: { link: url } },
      });
      await send(
        chatId,
        `وصلنا اللينك ✅
حد من فريقنا هيشوف السعر والألوان والمقاسات ويرد عليك ${CFG.replyWindow}.
(مواعيدنا ${CFG.hours}، ولو بعت بعدها هنرد عليك الصبح.)`,
      );
      await notifyOwner(`🔎 <b>طلب سعر جديد</b>\n${url}\nchat_id: <code>${chatId}</code>`, chatId);
      return;
    }
    case "awaiting_price":
      return send(chatId, "براجع السعر حالًا، هبعتلك في دقائق 🙏");
    case "cart": {
      if (/تمام|اكمل|إتمام|اتمام|checkout/i.test(text)) {
        await saveSession(chatId, { step: "name" });
        return send(chatId, "تمام ✅ اكتب <b>اسمك بالكامل</b>.");
      }
      return send(chatId, "اختار: تضيف صنف تاني، تحذف حاجة، ولا نكمل؟", { reply_markup: cartKeyboard(data.items ?? []) });
    }
    case "name": {
      if (text.length < 3) return send(chatId, "اكتب الاسم بالكامل.");
      await saveSession(chatId, { step: "phone", data: { ...data, name: text } });
      return send(chatId, "ابعت رقم موبايلك (اضغط الزرار تحت أو اكتبه بنفسك):", {
        reply_markup: {
          keyboard: [[{ text: "📱 ابعت رقمي", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      });
    }
    case "phone": {
      const phone = normalizePhone(text);
      if (!/^01[0125][0-9]{8}$/.test(phone)) return send(chatId, "الرقم مش صحيح. اكتبه بالشكل ده: 01xxxxxxxxx");
      await saveSession(chatId, { step: "city", data: { ...data, phone } });
      return send(chatId, "اختار محافظتك:", { reply_markup: optionKeyboard("gov:", GOVS) });
    }
    case "city": {
      const gov = GOVS.find((g) => text.includes(g)) ?? text;
      await saveSession(chatId, { step: "address", data: { ...data, city: gov } });
      return send(chatId, "اكتب العنوان بالتفصيل: الشارع، رقم العمارة، الدور، الشقة، وأقرب علامة مميزة.");
    }
    case "address": {
      if (text.length < 10) return send(chatId, "اكتب العنوان بالتفصيل أكتر.");
      const next = { ...data, address: text };
      await saveSession(chatId, { step: "confirm", data: next });
      const t = cartTotals(next.items ?? []);
      return send(
        chatId,
        `${cartText(next.items ?? [])}

<b>بياناتك</b>
الاسم: ${next.name}
الموبايل: ${next.phone}
المحافظة: ${next.city}
العنوان: ${next.address}`,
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
    const cat = catOf(cq.data.slice(4)) ?? CATS[0];
    const cur = { ...(data.cur ?? {}), cat: cat.id };
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: cat.label });
    if (cur.colors) {
      await saveSession(chatId, { step: "color", status: "active", data: { ...data, cur } });
      return send(chatId, "اختار اللون:", { reply_markup: optionKeyboard("col:", cur.colors) });
    }
    if (cur.sizes) {
      await saveSession(chatId, { step: "size", status: "active", data: { ...data, cur } });
      return send(chatId, "اختار المقاس:\nمش متأكد من مقاسك؟ ابعت طولك ووزنك وهنساعدك تختار.", { reply_markup: optionKeyboard("size:", cur.sizes) });
    }
    return finalizeItem(chatId, { ...s, data: { ...data, cur } });
  }

  if (cq.data.startsWith("gov:")) {
    const pick = GOVS[Number(cq.data.split(":")[1])];
    if (!pick) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اختار من الأزرار" });
      return;
    }
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: pick });
    await saveSession(chatId, { step: "address", status: "active", data: { ...data, city: pick } });
    return send(chatId, "اكتب العنوان بالتفصيل: الشارع، رقم العمارة، الدور، الشقة، وأقرب علامة مميزة.");
  }

  if (cq.data.startsWith("col:") || cq.data.startsWith("size:")) {
    const isColor = cq.data.startsWith("col:");
    const idx = Number(cq.data.split(":")[1]);
    const list = (isColor ? data.cur?.colors : data.cur?.sizes) ?? [];
    const pick = list[idx];
    if (!pick) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اختار من الأزرار" });
      return;
    }
    const cur = { ...(data.cur ?? {}), ...(isColor ? { color: pick } : { size: pick }) };
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: pick });
    if (isColor && Array.isArray(cur.sizes) && cur.sizes.length) {
      await saveSession(chatId, { step: "size", status: "active", data: { ...data, cur } });
      return send(chatId, "اختار المقاس:\nمش متأكد من مقاسك؟ ابعت طولك ووزنك وهنساعدك تختار.", { reply_markup: optionKeyboard("size:", cur.sizes) });
    }
    return finalizeItem(chatId, { ...s, data: { ...data, cur } });
  }

  if (cq.data.startsWith("del:")) {
    const idx = Number(cq.data.split(":")[1]);
    const items = [...(data.items ?? [])];
    const removed = items.splice(idx, 1)[0];
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اتحذف" });
    if (!items.length) {
      await saveSession(chatId, { step: "link", status: "active", data: { ...data, items: [], cur: null } });
      return send(chatId, "شيلنا الصنف وسلتك بقت فاضية. ابعت لينك منتج جديد 👇");
    }
    await saveSession(chatId, { step: "cart", status: "active", data: { ...data, items, cur: null } });
    return send(
      chatId,
      `شيلنا ${catOf(removed?.cat)?.label ?? "الصنف"} من السلة.\n\n${cartText(items)}\n\nتحب تضيف صنف تاني، تحذف حاجة، ولا نكمل؟`,
      { reply_markup: cartKeyboard(items) },
    );
  }

  if (cq.data === "add") {
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "ابعت اللينك" });
    await saveSession(chatId, { step: "link", status: "active", data: { ...data, cur: null } });
    return send(chatId, "ابعت لينك المنتج التاني من SHEIN 👇");
  }

  if (cq.data === "done") {
    const items = data.items ?? [];
    if (!items.length) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "السلة فاضية" });
      return send(chatId, "السلة فاضية، ابعت لينك منتج الأول.");
    }
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "تمام" });
    await saveSession(chatId, { step: "name", status: "active" });
    return send(chatId, "تمام ✅ اكتب <b>اسمك بالكامل</b>.");
  }

  if (cq.data.startsWith("paid:")) {
    const ref = cq.data.slice(5);
    // Old messages still carry this button. While payment details are placeholders, nothing should be transferred.
    if (!CFG.paymentsLive) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "استنى" });
      await send(chatId, `استنى شوية 🙏\n💳 ${CFG.holdLine}\nهنبعتلك تفاصيل الدفع الرسمية على نفس المحادثة.`);
      await notifyOwner(`⚠️ عميل ضغط "دفعت العربون" — طلب ${ref} (chat_id: ${chatId}) — ومفيش تفاصيل دفع اتبعتت له.`, chatId);
      return;
    }
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "تم" });
    await send(chatId, `تم ✅ هنراجع التحويل ونبعتلك تأكيد خلال ساعتين. رقم طلبك ${ref}.`);
    await notifyOwner(`💰 <b>العميل بيقول إنه حوّل العربون</b> — طلب ${ref} (chat_id: ${chatId}). راجع التحويل.`, chatId);
    return;
  }

  if (cq.data === "no") {
    await clearSession(chatId);
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "اتلغى" });
    return send(chatId, "تم إلغاء الطلب. ابعت /start لو عايز تبدأ من جديد.");
  }

  if (cq.data === "ok") {
    const items = data.items ?? [];
    const t = cartTotals(items);
    const ref = orderRef();
    const order = await buildOrder(ref, chatId, data, items, t);
    try {
      await saveOrder(order.row);
    } catch (e) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "حصلت مشكلة" });
      return send(chatId, "حصلت مشكلة في تسجيل الطلب. جرّب تاني بعد شوية.");
    }
    await clearSession(chatId);
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "تم" });
    await send(chatId, confirmText(ref, items, t));
    if (CFG.paymentsLive) {
      await send(chatId, "لما تحوّل، اضغط الزرار ده:", {
        reply_markup: { inline_keyboard: [[{ text: "✅ دفعت العربون", callback_data: "paid:" + ref }]] },
      });
    }
    {
      await notifyOwner(order.alert, chatId);
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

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
    if (action === "pending") {
      const [tgRows, siteRows] = await Promise.all([
        fetch(`${REST()}/bot_sessions?status=in.(awaiting_price,needs_options,needs_ocr)&select=chat_id,link,status,price_usd,requested_at,data&order=requested_at.asc`, { headers: H() })
          .then((r) => r.json()).catch(() => []),
        fetch(`${REST()}/site_requests?status=eq.awaiting_price&select=ref,name,phone,city,address,link,category,note,items,created_at&order=created_at.asc`, { headers: H() })
          .then((r) => r.json()).catch(() => []),
      ]);
      return Response.json([
        ...(Array.isArray(tgRows) ? tgRows : []).map((r) => ({
          source: "telegram",
          needs: r.status === "needs_options" ? "options" : r.status === "needs_ocr" ? "ocr" : "price",
          title: r.data?.cur?.title ?? null,
          ...r,
        })),
        ...(Array.isArray(siteRows) ? siteRows : []).map((r) => ({ source: "site", ...r, requested_at: r.created_at })),
      ]);
    }
    if (action === "options") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id) return Response.json({ ok: false, error: "chat_id required" }, { status: 400 });
      return Response.json(await adminOptions(b.chat_id, b.colors, b.sizes));
    }
    if (action === "photo_test") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id || !b.image_url) return Response.json({ ok: false, error: "chat_id and image_url required" }, { status: 400 });
      await handlePhoto(b.chat_id, { imageUrl: b.image_url });
      return Response.json({ ok: true, chat_id: b.chat_id });
    }
    if (action === "order_preview") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id) return Response.json({ ok: false, error: "chat_id required" }, { status: 400 });
      const s = await getSession(b.chat_id);
      const items = s?.data?.items ?? [];
      if (!items.length) return Response.json({ ok: false, error: "no cart items" });
      const t = cartTotals(items);
      const o = await buildOrder("SB-PREVIEW", b.chat_id, s.data ?? {}, items, t);
      return Response.json({ ok: true, row: o.row, alert: o.alert, customer_message: confirmText("SB-PREVIEW", items, t), totals: t });
    }
    if (action === "site_order") {
      const b = await req.json().catch(() => ({}));
      if (!b.ref) return Response.json({ ok: false, error: "ref required" }, { status: 400 });
      const r0 = await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(b.ref)}&select=*`, { headers: H() });
      const row = (await r0.json())?.[0];
      if (!row) return Response.json({ ok: false, error: "request not found" });
      const items = Array.isArray(row.items) && row.items.length ? row.items : (row.price_usd > 0 ? [{ link: row.link, price: row.price_usd, cat: catOf(row.category)?.id ?? "clothing", color: row.color ?? null, size: row.size ?? null }] : []);
      if (!items.length) return Response.json({ ok: false, error: "not priced yet" });
      const t = cartTotals(items);
      const o = await buildOrder(row.ref, row.chat_id ?? null, {
        name: row.name, phone: row.phone, city: row.city, address: row.address,
      }, items, t);
      o.row.source = "site";
      o.row.notes = row.note ?? "site order";
      if (b.dry_run) return Response.json({ ok: true, dry_run: true, row: o.row, alert: o.alert });
      const saved = await saveOrder(o.row);
      return Response.json({ ok: true, ref: saved.ref, row: saved, alert: o.alert });
    }
    if (action === "quote") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id || !(b.price_usd > 0)) {
        return Response.json({ ok: false, error: "chat_id and price_usd required" }, { status: 400 });
      }
      return Response.json(await adminQuote(b.chat_id, Number(b.price_usd), b.category, b.colors, b.sizes));
    }
    if (action === "quote_site") {
      const b = await req.json().catch(() => ({}));
      if (!b.ref || (!(b.price_usd > 0) && !(Array.isArray(b.items) && b.items.length))) {
        return Response.json({ ok: false, error: "ref and price_usd (or items) required" }, { status: 400 });
      }
      return Response.json(await quoteSite(b.ref, Number(b.price_usd ?? 0), b.category, b.colors, b.sizes, b.items));
    }
    if (action === "reject") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id) return Response.json({ ok: false, error: "chat_id required" }, { status: 400 });
      return Response.json(await adminReject(b.chat_id, b.reason));
    }
    if (action === "reject_site") {
      const b = await req.json().catch(() => ({}));
      if (!b.ref) return Response.json({ ok: false, error: "ref required" }, { status: 400 });
      await fetch(`${REST()}/site_requests?ref=eq.${encodeURIComponent(b.ref)}`, {
        method: "PATCH",
        headers: { ...H(), Prefer: "return=minimal" },
        body: JSON.stringify({ status: "rejected", note: b.reason ?? null }),
      });
      return Response.json({ ok: true, source: "site", ref: b.ref });
    }
    if (action === "notify") {
      const b = await req.json().catch(() => ({}));
      if (!b.chat_id || !b.text) return Response.json({ ok: false, error: "chat_id and text required" }, { status: 400 });
      const r = await send(b.chat_id, b.text);
      return Response.json({ ok: r.ok !== false, chat_id: b.chat_id });
    }
    return Response.json({ ok: false, error: "unknown action" }, { status: 400 });
  }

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
