// PIN lock shared by index.html and person.html.
//
// - The OWNER PIN opens everything and is the only way to set or change PINs.
// - A PERSON PIN opens only that person's own ledger (view-only).
//
// Importing this module blocks the importing page until someone unlocks it (top-level await).
//
// NOTE: this is a screen lock, not database security. PINs are stored salted + hashed in
// Firebase, but the data itself is still readable by anyone who inspects the database directly.
import { db, ref, set, update, onValue } from "./firebase.js";
import { escapeHtml } from "./ledger.js";

const SESSION_KEY = "mypayments.session";
const settingsRef = ref(db, "mypayments/settings");
const peopleRef = ref(db, "mypayments/people");
const PIN_PATTERN = /^\d{4,8}$/;
const PBKDF2_ITERATIONS = 150000;
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 30000;

// ---- hashing ----
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function derive(pin, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, key, 256);
  return toHex(bits);
}
async function makePinRecord(pin) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await derive(pin, salt) };
}
async function checkPin(pin, record) {
  return Boolean(record?.salt && record?.hash) && (await derive(pin, record.salt)) === record.hash;
}

// ---- owner / person PIN storage (owner only; called from the owner UI) ----
export function setOwnerPin(pin) {
  return makePinRecord(pin).then(record => set(ref(db, "mypayments/settings/ownerPin"), record));
}
// pin === null removes the person's PIN.
export async function setPersonPin(personId, pin) {
  const record = pin === null ? null : await makePinRecord(pin);
  return update(ref(db, `mypayments/people/${personId}`), { pin: record });
}

// ---- session ----
function readSession() {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (s?.role === "owner" || (s?.role === "person" && s.personId)) return s;
  } catch { /* storage unavailable */ }
  return null;
}
function saveSession(s) {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}
export function logout() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* storage unavailable */ }
  location.reload();
}
// A person may only see person.html for their own id. Returns false if it redirected away.
function applyScope(s) {
  if (s.role !== "person") return true;
  const onPersonPage = location.pathname.endsWith("person.html");
  const id = new URLSearchParams(location.search).get("id");
  if (onPersonPage && id === s.personId) return true;
  location.replace("person.html?id=" + encodeURIComponent(s.personId));
  return false;
}

// ---- lock screen ----
function showLock() {
  return new Promise(resolve => {
    document.documentElement.classList.add("locked");
    const overlay = document.createElement("div");
    overlay.id = "pinLock";
    overlay.innerHTML = `<div class="pin-card"><div class="eyebrow">PERSONAL FINANCE</div><h1>My Payments</h1><div id="pinBody"></div></div>`;
    document.body.appendChild(overlay);
    const body = overlay.querySelector("#pinBody");

    let settings = null, people = {}, gotSettings = false, gotPeople = false, ready = false;
    let failures = 0, lockedUntil = 0;
    const wantedId = location.pathname.endsWith("person.html") ? new URLSearchParams(location.search).get("id") : null;
    let mode = "owner";

    function finish(session) {
      saveSession(session);
      if (!applyScope(session)) return; // redirecting; stay locked until the new page loads
      overlay.remove();
      document.documentElement.classList.remove("locked");
      resolve(session);
    }
    function showError(message) { body.querySelector(".pin-error").textContent = message; }
    // Returns true if this attempt may proceed.
    function attemptAllowed() {
      const wait = Math.ceil((lockedUntil - Date.now()) / 1000);
      if (wait > 0) { showError(`Too many wrong attempts. Try again in ${wait}s.`); return false; }
      return true;
    }
    async function guess(pin, record, session) {
      if (!attemptAllowed()) return;
      if (!PIN_PATTERN.test(pin)) return showError("Enter your PIN (4–8 digits).");
      if (await checkPin(pin, record)) return finish(session);
      failures++;
      if (failures >= MAX_ATTEMPTS) { failures = 0; lockedUntil = Date.now() + LOCKOUT_MS; showError("Too many wrong attempts. Try again in 30s."); }
      else showError("Wrong PIN.");
      const input = body.querySelector("input[type=password]");
      input.value = ""; input.focus();
    }
    const pinInput = (id, label) => `<label for="${id}">${label}</label><input id="${id}" type="password" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="••••">`;
    const onEnter = fn => body.querySelectorAll("input").forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") fn(); }));

    function renderSetup() {
      body.innerHTML = `<p class="pin-note">First-time setup. Create the <strong>owner PIN</strong> (4–8 digits). It opens every account and is needed to set PINs for other people.</p>${pinInput("pinA", "New PIN")}${pinInput("pinB", "Confirm PIN")}<button type="button" id="pinGo" class="primary-btn">Create PIN</button><div class="pin-error" role="alert"></div>`;
      const go = async () => {
        const a = body.querySelector("#pinA").value, b = body.querySelector("#pinB").value;
        if (!PIN_PATTERN.test(a)) return showError("PIN must be 4–8 digits.");
        if (a !== b) return showError("PINs do not match.");
        try { await setOwnerPin(a); finish({ role: "owner" }); }
        catch (e) { showError("Could not save PIN: " + e.message); }
      };
      body.querySelector("#pinGo").addEventListener("click", go); onEnter(go);
      body.querySelector("#pinA").focus();
    }
    function renderLogin() {
      const withPin = Object.entries(people).filter(([, p]) => p?.pin).sort((a, b) => (a[1].name || "").localeCompare(b[1].name || ""));
      const personForm = withPin.length
        ? `<label for="pinPerson">Name</label><select id="pinPerson">${withPin.map(([id, p]) => `<option value="${escapeHtml(id)}">${escapeHtml(p.name)}</option>`).join("")}</select>${pinInput("pinValue", "PIN")}`
        : `<p class="pin-note">No account has a PIN yet. Ask the owner to set one for you.</p>`;
      body.innerHTML = `<div class="pin-tabs"><button type="button" data-mode="owner" class="${mode === "owner" ? "active" : ""}">Owner</button><button type="button" data-mode="person" class="${mode === "person" ? "active" : ""}">Person</button></div>`
        + (mode === "owner" ? pinInput("pinValue", "Owner PIN") : personForm)
        + (mode === "owner" || withPin.length ? `<button type="button" id="pinGo" class="primary-btn">Unlock</button>` : "")
        + `<div class="pin-error" role="alert"></div>`;
      body.querySelectorAll(".pin-tabs button").forEach(b => b.addEventListener("click", () => { mode = b.dataset.mode; renderLogin(); }));
      const select = body.querySelector("#pinPerson");
      if (select && wantedId && people[wantedId]?.pin) select.value = wantedId;
      const go = () => {
        const pin = body.querySelector("#pinValue").value;
        if (mode === "owner") return guess(pin, settings?.ownerPin, { role: "owner" });
        const id = select.value;
        return guess(pin, people[id]?.pin, { role: "person", personId: id });
      };
      body.querySelector("#pinGo")?.addEventListener("click", go); onEnter(go);
      body.querySelector("#pinValue")?.focus();
    }
    function render() {
      if (ready || !gotSettings || !gotPeople) return;
      ready = true; // later database updates are ignored so a half-typed PIN is never wiped
      if (!settings?.ownerPin) return renderSetup();
      if (wantedId) mode = "person";
      renderLogin();
    }
    body.innerHTML = `<p class="pin-note">Loading…</p>`;
    onValue(settingsRef, s => { if (ready) return; settings = s.val(); gotSettings = true; render(); });
    onValue(peopleRef, s => { if (ready) return; people = s.val() || {}; gotPeople = true; render(); });
  });
}

async function unlock() {
  const saved = readSession();
  if (!saved) return showLock();
  if (!applyScope(saved)) return new Promise(() => {}); // redirecting to the person's own page
  return saved;
}
export const session = await unlock();

// ---- "set PIN" dialog used by the owner UI ----
let dialog = null, dialogConfig = null;
function buildDialog() {
  dialog = document.createElement("div");
  dialog.className = "modal";
  dialog.setAttribute("aria-hidden", "true");
  dialog.innerHTML = `<div class="modal-card settle-card" role="dialog" aria-modal="true" aria-labelledby="pinDialogTitle">
  <div class="modal-header"><div><div class="eyebrow">PIN</div><h2 id="pinDialogTitle"></h2></div><button type="button" class="modal-close" data-pin-close aria-label="Close">×</button></div>
  <div class="modal-body"><div id="pinDialogNote" class="settle-summary"></div>
    <div class="form-grid"><div><label for="dlgPinA">New PIN (4–8 digits)</label><input id="dlgPinA" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></div>
    <div><label for="dlgPinB">Confirm PIN</label><input id="dlgPinB" type="password" inputmode="numeric" autocomplete="off" maxlength="8"></div></div>
    <div class="pin-error" id="dlgPinError" role="alert"></div></div>
  <div class="modal-footer"><button type="button" id="dlgPinRemove" class="secondary-btn danger-text">Remove PIN</button><button type="button" class="secondary-btn" data-pin-close>Cancel</button><button type="button" id="dlgPinSave" class="primary-btn">Save PIN</button></div></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener("click", e => { if (e.target === dialog || e.target.closest("[data-pin-close]")) closeDialog(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && dialog.classList.contains("open")) closeDialog(); });
  dialog.querySelector("#dlgPinSave").addEventListener("click", saveDialog);
  dialog.querySelector("#dlgPinRemove").addEventListener("click", removeDialog);
}
function closeDialog() {
  dialogConfig = null;
  if (!dialog) return;
  dialog.classList.remove("open");
  dialog.setAttribute("aria-hidden", "true");
}
async function saveDialog() {
  const a = dialog.querySelector("#dlgPinA").value, b = dialog.querySelector("#dlgPinB").value;
  const error = dialog.querySelector("#dlgPinError");
  if (!PIN_PATTERN.test(a)) return void (error.textContent = "PIN must be 4–8 digits.");
  if (a !== b) return void (error.textContent = "PINs do not match.");
  try { await dialogConfig.onSave(a); closeDialog(); }
  catch (e) { error.textContent = "Could not save PIN: " + e.message; }
}
async function removeDialog() {
  if (!dialogConfig?.onRemove || !confirm("Remove this PIN? They will no longer be able to sign in.")) return;
  try { await dialogConfig.onRemove(); closeDialog(); }
  catch (e) { dialog.querySelector("#dlgPinError").textContent = "Could not remove PIN: " + e.message; }
}
// config: { title, note, onSave(pin), onRemove? }
export function openPinDialog(config) {
  if (!dialog) buildDialog();
  dialogConfig = config;
  dialog.querySelector("#pinDialogTitle").textContent = config.title;
  dialog.querySelector("#pinDialogNote").textContent = config.note;
  dialog.querySelector("#dlgPinA").value = "";
  dialog.querySelector("#dlgPinB").value = "";
  dialog.querySelector("#dlgPinError").textContent = "";
  dialog.querySelector("#dlgPinRemove").style.display = config.onRemove ? "" : "none";
  dialog.classList.add("open");
  dialog.setAttribute("aria-hidden", "false");
  dialog.querySelector("#dlgPinA").focus();
}
