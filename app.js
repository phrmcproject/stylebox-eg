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
    url: "https://erkzwxqkfntjtqmjckwc.supabase.co/rest/v1/orders",
    anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVya3p3eHFrZm50anRxbWpja3djIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg2ODg5MDQsImV4cCI6MjExNDI2NDkwNH0.qnVXT1P13vNlZ9qZ1hZi_0ab0xAgqGzjf7C-pU6t03M"
  },

  // بيانات التحويل — استبدل الأرقام دي بأرقامك
  instapay: "name@instapay",
  vodafoneCash: "01000000000",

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
fillCategories($("fCategory"), "clothing");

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
$("doneInstapay").textContent = CONFIG.instapay;
$("doneVodafone").textContent = CONFIG.vodafoneCash;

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
  if (priceInput.value) $("fPrice").value = priceInput.value;
  $("fCategory").value = catSelect.value;
  if ($("calcLink").value) $("fLink").value = $("calcLink").value;
  syncFormTotal();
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

function syncFormTotal() {
  const p = parseFloat($("fPrice").value);
  const box = $("formTotal");
  if (!p || p <= 0) {
    box.hidden = true;
    $("hTotal").value = "";
    $("hDeposit").value = "";
    return;
  }
  const q = quote(p, $("fCategory").value);
  $("fTotal").textContent = egp(q.total);
  $("fDeposit").textContent = egp(q.deposit);
  $("hTotal").value = Math.round(q.total);
  $("hDeposit").value = Math.round(q.deposit);
  $("hRate").value =
    "دولار=" + CONFIG.fxEgpPerUsd +
    ";شحن=$" + CONFIG.shippingUsd +
    ";رسم=" + q.cat.dutyPct + "%;ضريبة=" + CONFIG.vatPct +
    "%;هامش=" + CONFIG.marginPct + "%";
  box.hidden = false;
}
$("fPrice").addEventListener("input", syncFormTotal);
$("fCategory").addEventListener("change", syncFormTotal);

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
  const link = $("fLink").value.trim();
  const price = parseFloat($("fPrice").value);

  if (name.length < 3) return "اكتب الاسم بالكامل.";
  if (!/^01[0125][0-9]{8}$/.test(phone)) return "رقم الموبايل لازم يكون رقم مصري صحيح (١١ رقم يبدأ بـ 01).";
  if (!city) return "اختار المحافظة.";
  if (address.length < 10) return "اكتب العنوان بالتفصيل (الشارع، رقم العمارة، الشقة).";
  if (!/^https?:\/\//i.test(link)) return "حط لينك المنتج كامل من SHEIN (يبدأ بـ https://).";
  if (!price || price <= 0) return "اكتب سعر المنتج بالدولار.";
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

  syncFormTotal();
  const ref = newRef();
  $("orderRef").value = ref;

  const btn = $("submitBtn");
  btn.disabled = true;
  btn.textContent = "بنبعت الطلب...";

  const q = quote(parseFloat($("fPrice").value), $("fCategory").value);
  const payload = {
    ref,
    name: $("fName").value.trim(),
    phone: $("fPhone").value.replace(/[\s-]/g, ""),
    city: $("fCity").value,
    address: $("fAddress").value.trim(),
    shein_link: $("fLink").value.trim(),
    price_usd: parseFloat($("fPrice").value),
    category: categoryById($("fCategory").value).label,
    total_egp: Math.round(q.total),
    deposit_egp: Math.round(q.deposit),
    notes: $("fNotes").value.trim(),
    source: "site"
  };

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
    $("doneDeposit").textContent = egp(q.deposit);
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

/* ---------- copy buttons ---------- */
document.querySelectorAll(".copy-btn").forEach((b) => {
  b.addEventListener("click", async () => {
    const val = $(b.dataset.copy).textContent;
    try {
      await navigator.clipboard.writeText(val);
      const old = b.textContent;
      b.textContent = "اتنسخ";
      setTimeout(() => (b.textContent = old), 1500);
    } catch (_) {}
  });
});
