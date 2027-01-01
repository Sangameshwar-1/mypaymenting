import { db, ref, update, remove, onValue } from "./firebase.js";
import {
  formatMoney, formatSignedMoney, escapeHtml, normalizedType, typeLabel, platformLabel,
  getCharges, chargeTotal, transactionTotal, chargeDisplay, fallbackTime, isSettled,
  compareChronological, runningBalances, pdfText, isExcluded, statementTotals, excludedText,
  readFilters, filtersActive, describeFilters, matchesFilters, bindFilterControls, populatePlatformFilter, renderFilterSummary
} from "./ledger.js";
import { openSettleModal } from "./settle.js";
import { session, logout } from "./pin.js"; // blocks until a PIN is entered

const personId = new URLSearchParams(location.search).get("id");
const peopleRef = ref(db, "mypayments/people");
const transactionsRef = ref(db, "mypayments/transactions");
let person = null, transactions = {};
// Owner sees and manages everything; a person signed in with their own PIN gets a read-only view.
const isOwner = session.role === "owner";

window.deleteDetailTransaction = async id => {
  if (!isOwner) return;
  if (!confirm("Delete this transaction permanently?")) return;
  try { await remove(ref(db, "mypayments/transactions/" + id)); }
  catch (e) { alert("Could not delete transaction: " + e.message); }
};
window.toggleDetailStatement = async id => {
  if (!isOwner) return;
  const t = transactions[id]; if (!t) return;
  try { await update(ref(db, "mypayments/transactions/" + id), { excluded: !isExcluded(t) }); }
  catch (e) { alert("Could not update transaction: " + e.message); }
};
window.editDetailTransaction = async id => {
  if (!isOwner) return;
  const t = transactions[id]; if (!t) return;
  const amount = prompt("Amount:", t.amount ?? ""); if (amount === null) return;
  const value = Number(amount); if (!value || value <= 0) return alert("Enter a valid amount");
  const date = prompt("Date (YYYY-MM-DD):", t.date || ""); if (date === null) return;
  const time = prompt("Time (HH:MM):", fallbackTime(t)); if (time === null) return;
  const purpose = prompt("Purpose:", t.purpose || ""); if (purpose === null) return;
  const comment = prompt("Total comment:", t.description || ""); if (comment === null) return;
  try { await update(ref(db, "mypayments/transactions/" + id), { amount: value, date, time, purpose: purpose.trim(), description: comment.trim() }); }
  catch (e) { alert("Could not update transaction: " + e.message); }
};

function personEntries() {
  return Object.entries(transactions).filter(([, t]) => t.personId === personId);
}
function personBalance(entries) {
  return statementTotals(entries.map(([, t]) => t));
}

function createRow(id, t, balance) {
  const base = Number(t.amount) || 0, cs = getCharges(t), sum = chargeTotal(cs, base);
  const comments = cs.map(x => x.comment).filter(Boolean).join("; ");
  const chargeText = cs.length ? cs.map(x => chargeDisplay(x, base)).join(" • ") : "₹0";
  const type = normalizedType(t);
  const tr = document.createElement("tr");
  if (isExcluded(t)) tr.className = "excluded-row";
  tr.innerHTML = `<td>${escapeHtml(t.date || "")}</td><td>${escapeHtml(fallbackTime(t))}</td><td class="amount-cell">₹${formatMoney(base)}</td>`
    + `<td class="comment-cell" title="${escapeHtml(t.amountComment || "")}">${escapeHtml(t.amountComment || "")}</td>`
    + `<td class="charge-detail" title="${escapeHtml(chargeText)}">₹${formatMoney(sum)}${cs.length ? `<small> (${escapeHtml(chargeText)})</small>` : ""}</td>`
    + `<td class="comment-cell" title="${escapeHtml(comments)}">${escapeHtml(comments)}</td>`
    + `<td class="total-cell ${type === "credit" ? "taken-text" : type === "debit" ? "repaid-text" : ""}">${type === "credit" ? "+" : type === "debit" ? "-" : ""}₹${formatMoney(transactionTotal(t))}</td>`
    + `<td class="balance-cell ${balance >= 0 ? "positive" : "negative"}">${formatSignedMoney(balance)}</td>`
    + `<td class="comment-cell" title="${escapeHtml(t.description || "")}">${escapeHtml(t.description || "")}</td>`
    + `<td>${escapeHtml(t.purpose || "")}</td>`
    + `<td><span class="type-badge ${type}">${escapeHtml(typeLabel(t))}</span>${t.settlement ? '<span class="settle-badge">Settlement</span>' : ""}${isExcluded(t) ? '<span class="excluded-badge">Not in statement</span>' : ""}</td>`
    + `<td><span class="platform-badge">${escapeHtml(platformLabel(t))}</span></td>`
    + (!isOwner ? "" : `<td class="action-cell"><button class="table-action edit-action" onclick="toggleDetailStatement('${id}')">${isExcluded(t) ? "Include" : "Exclude"}</button><button class="table-action edit-action" onclick="editDetailTransaction('${id}')">Edit</button><button class="table-action delete-action" onclick="deleteDetailTransaction('${id}')">Delete</button></td>`);
  return tr;
}

function render() {
  const title = document.getElementById("personTitle"), c = document.getElementById("detailTransactions");
  const settleBtn = document.getElementById("settleBtn");
  if (!personId || !person) {
    title.textContent = "Person not found";
    c.innerHTML = '<p class="empty">This person does not exist.</p>';
    settleBtn.hidden = true;
    return;
  }
  title.textContent = person.name;

  const all = personEntries();
  const { credit, debit, excludedCount, excludedNet } = personBalance(all);
  document.getElementById("detailExcluded").textContent = excludedText({ excludedCount, excludedNet });
  document.getElementById("detailReceived").textContent = "₹" + formatMoney(credit);
  document.getElementById("detailRepaid").textContent = "₹" + formatMoney(debit);
  document.getElementById("detailBalance").textContent = "₹" + formatMoney(credit - debit);
  settleBtn.hidden = !isOwner;
  settleBtn.disabled = isSettled(credit - debit);
  settleBtn.title = settleBtn.disabled ? "Balance is already ₹0" : "";

  populatePlatformFilter(all.map(([, t]) => platformLabel(t)));
  const filters = readFilters();
  const rows = all.filter(([, t]) => matchesFilters(t, filters)).sort((a, b) => compareChronological(b, a));
  renderFilterSummary(document.getElementById("filterSummary"), rows.map(([, t]) => t), all.length, filters);

  c.innerHTML = "";
  if (!all.length) { c.innerHTML = '<p class="empty">No transactions for this person.</p>'; return; }
  if (!rows.length) { c.innerHTML = '<p class="empty">No transactions match these filters.</p>'; return; }

  const balances = runningBalances(Object.fromEntries(all));
  const wrap = document.createElement("div");
  wrap.className = "ledger-table-wrap";
  wrap.innerHTML = '<table class="ledger-table"><thead><tr><th>Date</th><th>Time</th><th>Amt</th><th>Cmnt</th><th>Charges</th><th>Cmnt</th><th>Total</th><th title="Balance right after this transaction">Balance</th><th>Cmnt</th><th>Purpose</th><th>Type</th><th>Platform</th>' + (isOwner ? '<th>Actions</th>' : '') + '</tr></thead><tbody></tbody></table>';
  const tbody = wrap.querySelector("tbody");
  rows.forEach(([id, t]) => tbody.appendChild(createRow(id, t, balances[id])));
  c.appendChild(wrap);
}

function exportPdf() {
  if (!window.jspdf?.jsPDF) return alert("PDF export library is not loaded. Refresh and try again.");
  const all = personEntries();
  const filters = readFilters();
  const applied = filtersActive(filters);
  const balances = runningBalances(Object.fromEntries(all));
  const list = all.filter(([, t]) => !isExcluded(t) && matchesFilters(t, filters)).sort(compareChronological);
  if (!list.length) return alert(applied ? "No transactions match the current filters." : "No transactions to export.");
  const { jsPDF } = window.jspdf, doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" }), margin = 28;
  doc.setFontSize(18); doc.setTextColor(23, 32, 51); doc.text((person?.name || "Person") + " - Payment Ledger", margin, 30);
  doc.setFontSize(9); doc.setTextColor(100, 110, 125); doc.text("Generated: " + new Date().toLocaleString("en-IN"), margin, 45);
  if (applied) doc.text(pdfText("Filters: " + describeFilters(filters)), margin, 57);
  const rows = list.map(([id, t]) => {
    const base = Number(t.amount) || 0, cs = getCharges(t);
    return [
      t.date || "-", fallbackTime(t), "₹" + formatMoney(base), t.amountComment || "-",
      cs.length ? cs.map(c => chargeDisplay(c, base)).join("\n") : "₹0",
      cs.map(c => c.comment).filter(Boolean).join("; ") || "-",
      "₹" + formatMoney(transactionTotal(t)), formatSignedMoney(balances[id]),
      t.description || "-", t.purpose || "-",
      t.settlement ? typeLabel(t) + " (Settlement)" : typeLabel(t), platformLabel(t)
    ];
  });
  doc.autoTable({
    head: [["Date", "Time", "Amt", "Amt Cmnt", "Charges", "Charge Cmnt", "Total", "Balance", "Total Cmnt", "Purpose", "Type", "Platform"]],
    body: rows.map(r => r.map(pdfText)), startY: applied ? 68 : 58, margin: { left: margin, right: margin }, theme: "grid",
    styles: { fontSize: 7, cellPadding: 3, overflow: "linebreak", valign: "middle" },
    headStyles: { fillColor: [23, 32, 51], textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7 },
    alternateRowStyles: { fillColor: [247, 249, 251] },
    columnStyles: { 0: { cellWidth: 58 }, 1: { cellWidth: 38 }, 2: { cellWidth: 52 }, 3: { cellWidth: 68 }, 4: { cellWidth: 105 }, 5: { cellWidth: 75 }, 6: { cellWidth: 55 }, 7: { cellWidth: 55 }, 8: { cellWidth: 72 }, 9: { cellWidth: 62 }, 10: { cellWidth: 55 }, 11: { cellWidth: 70 } }
  });
  doc.save((person?.name || "person").replace(/[^a-z0-9]+/gi, "-").toLowerCase() + "-ledger-" + new Date().toISOString().slice(0, 10) + ".pdf");
}

document.getElementById("backBtn").addEventListener("click", () => history.back());
document.getElementById("backBtn").hidden = !isOwner;
document.getElementById("lockBtn").addEventListener("click", logout);
document.getElementById("detailPdfBtn").addEventListener("click", exportPdf);
document.getElementById("settleBtn").addEventListener("click", () => {
  if (!person) return;
  const { credit, debit } = personBalance(personEntries());
  openSettleModal({ personId, name: person.name, balance: credit - debit });
});
bindFilterControls(render);
onValue(peopleRef, s => { person = (s.val() || {})[personId] || null; render(); });
onValue(transactionsRef, s => { transactions = s.val() || {}; render(); });
