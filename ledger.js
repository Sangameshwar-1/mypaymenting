// Shared ledger logic for index.html (app.js) and person.html (person.js):
// money maths, running balances and transaction filters.

export const PLATFORMS = ["PhonePe", "GPay", "WhatsApp", "Paytm", "Amazon Pay", "Bank Transfer", "Cash"];

export function formatMoney(n) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
// jsPDF's built-in fonts have no ₹ glyph (it prints as a stray "¹" and spaces out the digits),
// so PDF text uses "Rs." instead.
export function pdfText(value) {
  return String(value ?? "").replace(/₹\s*/g, "Rs. ");
}
export function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
// Balances below half a paisa are treated as zero (percentage charges leave float dust).
export function isSettled(balance) {
  return Math.abs(balance) < 0.005;
}
export function formatSignedMoney(n) {
  return `${n <= -0.005 ? "-" : ""}₹${formatMoney(Math.abs(n))}`;
}
export function balanceLabel(balance) {
  return balance >= 0 ? "Receivable" : "Payable";
}
export function escapeHtml(text) {
  const d = document.createElement("div");
  d.textContent = String(text ?? "");
  return d.innerHTML;
}

export function normalizedType(t) {
  if (t.type === "credit" || t.type === "taken") return "credit";
  if (t.type === "debit" || t.type === "repaid") return "debit";
  return "other";
}
export function typeLabel(t) {
  const type = normalizedType(t);
  return type === "credit" ? "Credit" : type === "debit" ? "Debit" : (t.otherType || "Other");
}
export function platformLabel(t) {
  return t.platform || t.method || "Other";
}

export function chargeValue(charge, baseAmount) {
  const value = Number(charge.value ?? charge.amount) || 0;
  if (charge.kind === "percentage") {
    if (!value) return 0;
    return charge.included
      ? baseAmount - baseAmount / (1 + value / 100)
      : baseAmount * value / 100;
  }
  return value;
}
export function isIncludedCharge(charge) {
  return charge.kind === "percentage" && charge.included === true;
}
export function getCharges(t) {
  return Array.isArray(t.charges)
    ? t.charges
    : (Number(t.charge) ? [{ kind: "fixed", value: Number(t.charge), amount: Number(t.charge), comment: "" }] : []);
}
export function chargeTotal(charges, baseAmount = 0) {
  return charges.reduce((sum, charge) => sum + chargeValue(charge, baseAmount), 0);
}
export function addedChargeTotal(charges, baseAmount = 0) {
  return charges.reduce((sum, charge) => sum + (isIncludedCharge(charge) ? 0 : chargeValue(charge, baseAmount)), 0);
}
export function transactionTotal(t) {
  const amount = Number(t.amount) || 0;
  return amount + addedChargeTotal(getCharges(t), amount);
}
export function chargeDisplay(charge, baseAmount) {
  const computed = chargeValue(charge, baseAmount);
  if (charge.kind === "percentage") return `${formatMoney(charge.value)}% ${charge.included ? "included" : "added"} = ₹${formatMoney(computed)}`;
  return `₹${formatMoney(computed)}`;
}
// Transactions can be left out of the statement (t.excluded === true). They stay visible in the
// ledger but never count towards balances, totals or PDFs. Missing flag = included.
export function isExcluded(t) {
  return t.excluded === true;
}
// Totals for a list of transactions: credit/debit from included ones; excluded ones summed separately.
export function statementTotals(list) {
  const x = { credit: 0, debit: 0, excludedCount: 0, excludedNet: 0 };
  list.forEach(t => {
    const type = normalizedType(t);
    const total = transactionTotal(t);
    if (isExcluded(t)) {
      x.excludedCount++;
      if (type === "credit") x.excludedNet += total;
      else if (type === "debit") x.excludedNet -= total;
    } else if (type === "credit") x.credit += total;
    else if (type === "debit") x.debit += total;
  });
  return x;
}
export function excludedText(x) {
  return x.excludedCount ? `Not in statement: ${x.excludedCount} (net ${formatSignedMoney(x.excludedNet)})` : "";
}
// Effect of a transaction on the balance: credit adds, debit subtracts, "other" is neutral.
export function signedTotal(t) {
  if (isExcluded(t)) return 0;
  const type = normalizedType(t);
  if (type === "credit") return transactionTotal(t);
  if (type === "debit") return -transactionTotal(t);
  return 0;
}

export function fallbackTime(t) {
  if (t.time) return t.time;
  if (t.createdAt) {
    const d = new Date(t.createdAt);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return "00:00";
}
export function transactionSortValue(t) {
  return `${t.date || "0000-00-00"}T${fallbackTime(t)}`;
}
// Oldest first. Takes [id, transaction] entries; push ids are time-ordered, so they break final ties.
export function compareChronological([idA, a], [idB, b]) {
  return transactionSortValue(a).localeCompare(transactionSortValue(b))
    || (a.createdAt || 0) - (b.createdAt || 0)
    || (idA < idB ? -1 : idA > idB ? 1 : 0);
}
// Balance for the transaction's person right after each transaction, keyed by transaction id.
export function runningBalances(transactions) {
  const balances = {};
  const perPerson = {};
  Object.entries(transactions).sort(compareChronological).forEach(([id, t]) => {
    perPerson[t.personId] = (perPerson[t.personId] || 0) + signedTotal(t);
    balances[id] = perPerson[t.personId];
  });
  return balances;
}

export function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function localTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ---- Filters (the filter bar uses the same element ids on both pages) ----

const FILTER_IDS = ["filterSearch", "filterFrom", "filterTo", "filterType", "filterPlatform"];
const value = id => document.getElementById(id)?.value ?? "";

export function readFilters() {
  return {
    q: value("filterSearch").trim(),
    from: value("filterFrom"),
    to: value("filterTo"),
    type: value("filterType") || "all",
    platform: value("filterPlatform") || "all"
  };
}
export function filtersActive(f) {
  return Boolean(f.q || f.from || f.to || f.type !== "all" || f.platform !== "all");
}
export function describeFilters(f) {
  const typeNames = { credit: "Credit", debit: "Debit", other: "Other" };
  return [
    f.q && `Search "${f.q}"`,
    f.from && `From ${f.from}`,
    f.to && `To ${f.to}`,
    f.type !== "all" && `Type: ${typeNames[f.type] || f.type}`,
    f.platform !== "all" && `Platform: ${f.platform}`
  ].filter(Boolean).join(" · ");
}
export function matchesFilters(t, f, extraText = "") {
  if (f.from && (t.date || "") < f.from) return false;
  if (f.to && (t.date || "") > f.to) return false;
  if (f.type !== "all" && normalizedType(t) !== f.type) return false;
  if (f.platform !== "all" && platformLabel(t) !== f.platform) return false;
  if (f.q) {
    const haystack = [
      t.purpose, t.description, t.amountComment, t.otherType, t.date, t.amount,
      platformLabel(t), typeLabel(t), t.settlement ? "settlement" : "", extraText,
      ...getCharges(t).map(c => c.comment)
    ].join(" ").toLowerCase();
    if (!haystack.includes(f.q.toLowerCase())) return false;
  }
  return true;
}
export function bindFilterControls(onChange) {
  FILTER_IDS.forEach(id => document.getElementById(id)?.addEventListener("input", onChange));
  document.getElementById("clearFiltersBtn")?.addEventListener("click", () => {
    FILTER_IDS.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = el.tagName === "SELECT" ? "all" : "";
    });
    onChange();
  });
}
// Rebuild the platform dropdown from the platforms actually used, keeping the current choice.
export function populatePlatformFilter(platforms) {
  const select = document.getElementById("filterPlatform");
  if (!select) return;
  const list = [...new Set(platforms)].sort((a, b) => a.localeCompare(b));
  const key = list.join("\u0000");
  if (select.dataset.key === key) return;
  select.dataset.key = key;
  const current = select.value;
  select.innerHTML = '<option value="all">All platforms</option>'
    + list.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");
  select.value = list.includes(current) ? current : "all";
}
export function renderFilterSummary(el, matched, scopeCount, f) {
  if (!el) return;
  if (!filtersActive(f)) { el.hidden = true; el.textContent = ""; return; }
  const x = statementTotals(matched);
  el.hidden = false;
  el.textContent = `Showing ${matched.length} of ${scopeCount} transactions · Credit ₹${formatMoney(x.credit)} · Debit ₹${formatMoney(x.debit)} · Net ${formatSignedMoney(x.credit - x.debit)}`
    + (x.excludedCount ? ` · ${excludedText(x)}` : "");
}
