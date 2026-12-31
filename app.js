/* ==========================================================
   ستايل بوكس — إعدادات الحساب
   عدّل الأرقام هنا بس، وكل حاجة على الموقع بتتحدث تلقائي.
   ========================================================== */
const CONFIG = {
  // سعر الدولار بالجنيه (غيّره وقت ما تحب)
  fxEgpPerUsd: 53,

  // تقدير الشحن الدولي للأوردر (بالدولار)
  shippingUsd: 10,

  // نسبتكم من التكلفة النهائية
  marginPct: 10,

  // نسبة العربون
  depositPct: 25,

  // ضريبة القيمة المضافة على (البضاعة + الرسوم)
  vatPct: 14,

  // قاعدة الطلبات (Supabase) — مش محتاج تلمسها
  orders: {
    url: "https://erkzwxqkfntjtqmjckwc.supabase.co/rest/v1/site_requests",
    anonKey: "sb_publishable_lM8ZuQTolV2TD9Mfhb5l5Q_8G7QpFU5"
  },

  // بيانات التحويل — فاضية لحد ما تيجي الأرقام الحقيقية، ومفيش تعليمات دفع بتظهر للعميل
  instapay: "",
  vodafoneCash: "",
  paymentsLive: false,
  holdLine: "هنتواصل معاك لتأكيد الدفع — متتحولش أي مبلغ دلوقتي",

  // فئات المنتجات ونسبة الرسم الجمركي لكل فئة
  categories: [
    { id: "clothing", label: "ملابس", dutyPct: 40 },
    { id: "shoes",    label: "أحذية وشنط", dutyPct: 60 },
    { id: "acc",      label: "إكسسوارات", dutyPct: 40 },
    { id: "beauty",   label: "مستحضرات تجميل", dutyPct: 45 },
    { id: "home",     label: "مستلزمات منزلية", dutyPct: 40 },
    { id: "kids",     label: "أطفال ولعب", dutyPct: 40 }
  ]
};

const GOVERNORATES = [
  "القاهرة","الجيزة","الإسكندرية","القليوبية","الشرقية","الدقهلية","الغربية","المنوفية",
  "البحيرة","كفر الشيخ","دمياط","بورسعيد","الإسماعيلية","السويس","شمال سيناء","جنوب سيناء",
  "الفيوم","بني سويف","المنيا","أسيوط","سوهاج","قنا","الأقصر","أسوان","البحر الأحمر","مطروح","الوادي الجديد"
];

/* ---------- helpers ---------- */
const $ = (id) => document.getElementById(id);
const egp = (n) => Math.round(n).toLocaleString("en-US") + " ج.م";
const pct = (n) => (Math.round(n * 10) / 10).toLocaleString("en-US") + "٪";

function categoryById(id) {
  return CONFIG.categories.find((c) => c.id === id) || CONFIG.categories[0];
}

function quote(priceUsd, categoryId) {
  const cat = categoryById(categoryId);
  const goods = priceUsd * CONFIG.fxEgpPerUsd;
  const ship = CONFIG.shippingUsd * CONFIG.fxEgpPerUsd;
  const cif = goods + ship;
  const duty = cif * (cat.dutyPct / 100);
  const vat = (cif + duty) * (CONFIG.vatPct / 100);
  const customs = duty + vat;
  const landed = cif + customs;
  const margin = landed * (CONFIG.marginPct / 100);
  const total = landed + margin;
  const deposit = total * (CONFIG.depositPct / 100);
  return {
    cat, goods, ship, cif, duty, vat, customs, landed, margin, total,
    balance: total - deposit, deposit,
    customsPct: cat.dutyPct + CONFIG.vatPct * (1 + cat.dutyPct / 100)
  };
}

/* ---------- build selects ---------- */
function fillCategories(select, selected) {
  select.innerHTML = "";
  CONFIG.categories.forEach((c) => {
    const o = document.createElement("option");
    o.value = c.id;
    o.textContent = c.label;
    if (c.id === selected) o.selected = true;
    select.appendChild(o);
  });
}
fillCategories($("calcCategory"), "clothing");

(function fillCities() {
  const sel = $("fCity");
  sel.innerHTML = '<option value="" disabled selected>اختار المحافظة</option>';
  GOVERNORATES.forEach((g) => {
    const o = document.createElement("option");
    o.value = g;
    o.textContent = g;
    sel.appendChild(o);
  });
})();

$("fxNote").textContent = CONFIG.fxEgpPerUsd.toLocaleString("en-US");

/* ---------- sticky bar visibility ---------- */
let hasQuote = false;
let calcVisible = true;
let orderVisible = false;

function updateSticky() {
  const show = hasQuote && !calcVisible && !orderVisible;
  $("stickyTotal").hidden = !show;
  document.body.classList.toggle("has-sticky", show);
}

/* ---------- calculator ---------- */
const priceInput = $("calcPrice");
const catSelect = $("calcCategory");
let current = null;

function recalc() {
  const price = parseFloat(priceInput.value);
  if (!price || price <= 0) {
    current = null;
    $("breakdown").hidden = true;
    hasQuote = false;
    updateSticky();
    return;
  }
  const q = quote(price, catSelect.value);
  current = q;

  $("rGoods").textContent = egp(q.goods);
  $("rShip").textContent = egp(q.ship);
  $("rCustomsLabel").textContent = "الجمارك والضريبة (" + pct(q.customsPct) + ")";
  $("rCustoms").textContent = egp(q.customs);
  $("rLanded").textContent = egp(q.landed);
  $("rMarginLabel").textContent = "خدمتنا (" + CONFIG.marginPct + "٪)";
  $("rMargin").textContent = egp(q.margin);
  $("rTotal").textContent = egp(q.total);
  $("rDeposit").textContent = egp(q.deposit);
  $("rBalance").textContent = egp(q.balance);

  $("breakdown").hidden = false;
  $("sTotal").textContent = egp(q.total);
  hasQuote = true;
  updateSticky();
}

priceInput.addEventListener("input", recalc);
catSelect.addEventListener("change", recalc);

/* ---------- carry quote into order form ---------- */
function prefillOrder() {
  if ($("calcLink").value) $("fLink").value = $("calcLink").value;
}

$("goOrder").addEventListener("click", () => {
  prefillOrder();
  $("order").scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => $("fName").focus({ preventScroll: true }), 400);
});
$("sGo").addEventListener("click", () => {
  prefillOrder();
  $("order").scrollIntoView({ behavior: "smooth", block: "start" });
});

/* ---------- multiple links ---------- */
function collectLinks() {
  return [...document.querySelectorAll(".link-input")].map((i) => i.value.trim()).filter(Boolean);
}

function addLinkRow(focus = true) {
  const row = document.createElement("div");
  row.className = "link-row";
  const input = document.createElement("input");
  input.type = "url";
  input.className = "link-input";
  input.inputMode = "url";
  input.placeholder = "https://www.shein.com/...";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove-link";
  remove.setAttribute("aria-label", "حذف اللينك");
  remove.textContent = "×";
  remove.addEventListener("click", () => {
    row.remove();
    if (!document.querySelector(".link-input")) addLinkRow(false);
  });
  row.appendChild(input);
  row.appendChild(remove);
  $("links").appendChild(row);
  if (focus) input.focus();
}

$("addLink").addEventListener("click", () => addLinkRow());

/* ---------- order submit ---------- */
const form = $("orderForm");
const errorBox = $("formError");

function newRef() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  const stamp = String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate());
  return "SB-" + stamp + "-" + String(Math.floor(1000 + Math.random() * 9000));
}

function validate() {
  const name = $("fName").value.trim();
  const phone = $("fPhone").value.replace(/[\s-]/g, "");
  const city = $("fCity").value;
  const address = $("fAddress").value.trim();
  const links = collectLinks();

  if (name.length < 3) return "اكتب الاسم بالكامل.";
  if (!/^01[0125][0-9]{8}$/.test(phone)) return "رقم الموبايل لازم يكون رقم مصري صحيح (١١ رقم يبدأ بـ 01).";
  if (!city) return "اختار المحافظة.";
  if (address.length < 10) return "اكتب العنوان بالتفصيل (الشارع، رقم العمارة، الشقة).";
  if (!links.length) return "حط لينك المنتج كامل من SHEIN (يبدأ بـ https://).";
  if (links.some((l) => !/^https?:\/\//i.test(l) || !/shein\./i.test(l))) {
    return "كل اللينكات لازم تكون من SHEIN وتبدأ بـ https://";
  }
  return null;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorBox.hidden = true;
  const problem = validate();
  if (problem) {
    errorBox.textContent = problem;
    errorBox.hidden = false;
    return;
  }

  const ref = newRef();
  $("orderRef").value = ref;

  const payload = {
    ref,
    name: $("fName").value.trim(),
    phone: $("fPhone").value.replace(/[\s-]/g, ""),
    city: $("fCity").value,
    address: $("fAddress").value.trim(),
    link: collectLinks()[0],
    items: collectLinks().map((l) => ({ link: l })),
    note: $("fNotes").value.trim(),
    status: "awaiting_price"
  };

  const btn = $("submitBtn");
  btn.disabled = true;
  btn.textContent = "بنبعت الطلب...";

  try {
    const res = await fetch(CONFIG.orders.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: CONFIG.orders.anonKey,
        Authorization: "Bearer " + CONFIG.orders.anonKey,
        Prefer: "return=minimal"
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error("HTTP " + res.status);

    $("doneRef").textContent = ref;
    form.hidden = true;
    $("orderDone").hidden = false;
    $("orderDone").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "ابعت الطلب";
    errorBox.textContent = "حصلت مشكلة في إرسال الطلب. جرّب تاني، أو ابعتلنا على الواتساب.";
    errorBox.hidden = false;
  }
});

/* ---------- watch sections for the sticky bar ---------- */
if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries) => {
    entries.forEach((en) => { calcVisible = en.isIntersecting; });
    updateSticky();
  }, { threshold: 0.2 }).observe($("calc"));

  new IntersectionObserver((entries) => {
    entries.forEach((en) => { orderVisible = en.isIntersecting; });
    updateSticky();
  }, { threshold: 0.15 }).observe($("order"));
}
