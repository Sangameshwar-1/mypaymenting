// "Settle up" dialog shared by both pages: records one transaction that brings a
// person's balance back to ₹0.
import { db, ref, push, set } from "./firebase.js";
import { PLATFORMS, escapeHtml, formatMoney, roundMoney, isSettled, balanceLabel, localDate, localTime } from "./ledger.js";

let modal = null;
let pending = null;

function el(id) { return document.getElementById(id); }

function buildModal() {
  modal = document.createElement("div");
  modal.id = "settleModal";
  modal.className = "modal";
  modal.setAttribute("aria-hidden", "true");
  modal.innerHTML = `<div class="modal-card settle-card" role="dialog" aria-modal="true" aria-labelledby="settleTitle">
  <div class="modal-header"><div><div class="eyebrow">SETTLE UP</div><h2 id="settleTitle">Settle up</h2></div><button type="button" class="modal-close" data-settle-close aria-label="Close">×</button></div>
  <div class="modal-body">
    <div id="settleSummary" class="settle-summary"></div>
    <div class="form-grid">
      <div><label for="settleDate">Date</label><input type="date" id="settleDate"></div>
      <div><label for="settleTime">Time</label><input type="time" id="settleTime"></div>
      <div><label for="settlePlatform">Platform</label><select id="settlePlatform">${PLATFORMS.map(p => `<option>${escapeHtml(p)}</option>`).join("")}<option>Other</option></select></div>
      <div id="settleOtherPlatformWrap" class="conditional-field"><label for="settleOtherPlatform">Other platform</label><input id="settleOtherPlatform" placeholder="Enter platform"></div>
      <div><label for="settleNote">Note</label><input id="settleNote" placeholder="Optional"></div>
    </div>
  </div>
  <div class="modal-footer"><button type="button" class="secondary-btn" data-settle-close>Cancel</button><button type="button" id="settleConfirmBtn" class="primary-btn">Record settlement</button></div>
</div>`;
  document.body.appendChild(modal);

  modal.addEventListener("click", e => {
    if (e.target === modal || e.target.closest("[data-settle-close]")) closeSettleModal();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && modal.classList.contains("open")) closeSettleModal();
  });
  el("settlePlatform").addEventListener("change", syncOtherPlatform);
  el("settleConfirmBtn").addEventListener("click", confirmSettlement);
}

function syncOtherPlatform() {
  el("settleOtherPlatformWrap").style.display = el("settlePlatform").value === "Other" ? "block" : "none";
}

export function closeSettleModal() {
  pending = null;
  if (!modal) return;
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden", "true");
}

// balance = credit - debit for the person, across all their transactions.
export function openSettleModal({ personId, name, balance }) {
  const amount = roundMoney(Math.abs(balance));
  if (isSettled(balance) || !amount) return alert(`${name} is already settled (balance ₹0).`);
  if (!modal) buildModal();

  // A positive balance is cleared by a debit, a negative one by a credit.
  const type = balance > 0 ? "debit" : "credit";
  pending = { personId, amount, type };

  el("settleTitle").textContent = `Settle up with ${name}`;
  el("settleSummary").innerHTML = `Current balance: <strong>${balanceLabel(balance)} ₹${formatMoney(amount)}</strong><br>`
    + `This records a <strong>${type === "debit" ? "Debit" : "Credit"} of ₹${formatMoney(amount)}</strong>, bringing the balance to ₹0.`;
  el("settleDate").value = localDate();
  el("settleTime").value = localTime();
  el("settlePlatform").value = PLATFORMS[0];
  el("settleOtherPlatform").value = "";
  el("settleNote").value = "";
  syncOtherPlatform();

  modal.classList.add("open");
  modal.setAttribute("aria-hidden", "false");
}

async function confirmSettlement() {
  if (!pending) return;
  const date = el("settleDate").value;
  const time = el("settleTime").value;
  const platformSelect = el("settlePlatform").value;
  const otherPlatform = el("settleOtherPlatform").value.trim();
  if (!date || !time) return alert("Please enter date and time");
  if (platformSelect === "Other" && !otherPlatform) return alert("Enter other platform");
  const platform = platformSelect === "Other" ? otherPlatform : platformSelect;

  const button = el("settleConfirmBtn");
  button.disabled = true;
  try {
    await set(push(ref(db, "mypayments/transactions")), {
      personId: pending.personId,
      date,
      time,
      type: pending.type,
      otherType: "",
      amount: pending.amount,
      amountComment: "",
      purpose: "Settlement",
      description: el("settleNote").value.trim(),
      charges: [],
      platform,
      method: platform,
      settlement: true,
      createdAt: Date.now()
    });
    closeSettleModal();
  } catch (e) {
    alert(`Could not record settlement: ${e.message}`);
  } finally {
    button.disabled = false;
  }
}
