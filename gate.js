// The arcade's front door. Every entry page loads this before it paints, so a
// visitor without the password never sees the library behind the lock screen.
// The check is local to the browser: it keeps casual visitors out, and is not a
// substitute for server-side access control.
(() => {
  "use strict";
  const LOCK_CLASS = "seuss-gate-locked";
  const STORAGE_KEY = "seussGate";
  // SHA-256 of the shared password. Only the digest ships in this file.
  const PASSWORD_HASH = "5e02155ff9ef7d0f79fbf72b75d8b595dfa9968fbaeefd554af9d00ee821c150";
  const root = document.documentElement;
  // Pages must not open a player, a search or the relay before the password is
  // accepted. This is the one place that owns that decision: a page calls
  // SeussGate.whenUnlocked(...) and the callback runs now if this browser is
  // already unlocked, or once the lock screen is cleared.
  const api = {
    unlocked: false,
    whenUnlocked(callback) {
      if (api.unlocked) { callback(); return; }
      window.addEventListener("seuss:unlocked", function run() {
        try { callback(); } catch (error) { console.error("[Seuss gate] Unlocked task failed:", error); }
      }, { once: true });
    }
  };
  window.SeussGate = api;

  let unlocked = false;
  try { unlocked = localStorage.getItem(STORAGE_KEY) === PASSWORD_HASH; } catch { /* storage blocked */ }
  if (unlocked) {
    api.unlocked = true;
    root.classList.remove(LOCK_CLASS);
    return;
  }
  // Some game pages omit the opening <html> tag, so the class may be missing
  // from the markup; enforce it here before anything else can paint.
  root.classList.add(LOCK_CLASS);

  // Game pages (PSP, Godot, Unity) install window-level key handlers while
  // they parse. Those handlers can swallow the password keystrokes before the
  // input sees them, and can keep reacting to keys behind the lock screen.
  // This capture listener is installed while the document is still parsing,
  // because gate.js sits in <head>, so it runs before the game's listeners and
  // owns the keyboard until the gate opens.
  function shieldKeys(event) {
    if (!root.classList.contains(LOCK_CLASS)) return;
    const gate = document.getElementById("seussGate");
    if (!gate) return;
    if (event.key === "Tab" && event.type === "keydown") {
      event.preventDefault();
      event.stopImmediatePropagation();
      const focusable = [gate.querySelector("#seussGateInput"), gate.querySelector("#seussGateSubmit")]
        .filter((node) => node && !node.disabled);
      if (!focusable.length) return;
      const index = focusable.indexOf(document.activeElement);
      const next = event.shiftKey
        ? focusable[(index <= 0 ? focusable.length : index) - 1]
        : focusable[(index + 1) % focusable.length];
      next.focus();
      return;
    }
    event.stopImmediatePropagation();
    if (event.type !== "keydown") return;
    const input = gate.querySelector("#seussGateInput");
    const form = gate.querySelector("#seussGateForm");
    if (!input || !form || input.disabled) return;
    if (event.key === "Enter") { event.preventDefault(); form.requestSubmit(); return; }
    // Edit through the caret and selection: after a wrong attempt the gate
    // selects the field, and typing or Backspace must replace that selection
    // rather than append to the old password.
    function edit(replacement) {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      if (replacement) input.setRangeText(replacement, start, end, "end");
      else if (start !== end) input.setRangeText("", start, end, "end");
      else if (start > 0) input.setRangeText("", start - 1, start, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (event.key === "Backspace") { event.preventDefault(); edit(""); return; }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      edit(event.key);
    }
  }
  window.addEventListener("keydown", shieldKeys, true);
  window.addEventListener("keyup", shieldKeys, true);
  window.addEventListener("keypress", shieldKeys, true);

  const style = document.createElement("style");
  style.id = "seussGateStyle";
  style.textContent = `
html.${LOCK_CLASS}{overflow:hidden;background:#05070b}
html.${LOCK_CLASS} body{background:#05070b}
html.${LOCK_CLASS} body>*:not(#seussGate){visibility:hidden!important}
#seussGate{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;overflow:auto;padding:22px;
  background:radial-gradient(ellipse at 50% -12%,#22334f 0%,#0a1019 46%,#05070b 100%);
  color:#f4f7fb;font-family:Inter,system-ui,-apple-system,"Segoe UI",Arial,sans-serif;
  -webkit-font-smoothing:antialiased;animation:seuss-gate-in .22s ease-out}
#seussGate *{box-sizing:border-box}
#seussGate .sg-card{position:relative;width:min(404px,100%);padding:30px 28px 24px;border-radius:20px;
  border:1px solid #27354a;background:linear-gradient(180deg,#111826,#0a0f17);
  box-shadow:0 32px 90px #000c,inset 0 1px 0 #ffffff12}
#seussGate .sg-card::after{content:"";position:absolute;inset:0;border-radius:20px;pointer-events:none;
  background:radial-gradient(120% 70% at 50% 0,#8fb8ff14,transparent 62%)}
#seussGate .sg-brand{display:flex;align-items:center;gap:11px;margin-bottom:26px}
#seussGate .sg-mark{display:grid;place-items:center;width:38px;height:38px;border-radius:11px;
  background:linear-gradient(140deg,#ffffff,#9bb6d8);color:#05070b;font-size:22px;line-height:1}
#seussGate .sg-brand b{display:block;font-size:15px;letter-spacing:2.4px;font-weight:800}
#seussGate .sg-brand small{display:block;margin-top:2px;font-size:9px;letter-spacing:1.8px;color:#8fa0b8;font-weight:700}
#seussGate .sg-lock{display:grid;place-items:center;width:44px;height:44px;margin-bottom:16px;border-radius:12px;
  background:#0d1521;border:1px solid #2b3a50;color:#cfe0ff}
#seussGate .sg-lock svg{width:21px;height:21px;stroke:currentColor;fill:none;stroke-width:1.8;
  stroke-linecap:round;stroke-linejoin:round}
#seussGate h1{margin:0 0 8px;font-size:27px;line-height:1.15;letter-spacing:-.4px;font-weight:800;color:#fff}
#seussGate .sg-copy{margin:0 0 22px;font-size:13.5px;line-height:1.55;color:#96a4ba}
#seussGate label{display:block;margin-bottom:7px;font-size:10px;letter-spacing:1.7px;font-weight:800;color:#8d9cb2}
#seussGate input{display:block;width:100%;height:48px;padding:0 14px;border-radius:11px;border:1px solid #2c3a50;
  background:#070b12;color:#f7faff;font:600 16px/1 ui-monospace,SFMono-Regular,Consolas,monospace;
  letter-spacing:.6px;outline:none;transition:border-color .15s,box-shadow .15s}
#seussGate input:focus{border-color:#8fb8ff;box-shadow:0 0 0 3px #3f6ea933}
#seussGate input::placeholder{color:#55637a;letter-spacing:.2px;font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:14px}
#seussGate button{display:block;width:100%;height:48px;margin-top:11px;border:0;border-radius:11px;
  background:#f4f7fb;color:#05070b;font:800 14px/1 Inter,system-ui,sans-serif;letter-spacing:.3px;cursor:pointer;
  transition:transform .05s,background .15s}
#seussGate button:hover:not(:disabled){background:#fff}
#seussGate button:active:not(:disabled){transform:translateY(1px)}
#seussGate button:disabled{opacity:.55;cursor:progress}
#seussGate button:focus-visible,#seussGate input:focus-visible{outline:2px solid #b9d3ff;outline-offset:2px}
#seussGate .sg-error{min-height:19px;margin:11px 0 0;font-size:12.5px;line-height:1.45;color:#ffa396}
#seussGate .sg-hint{margin:14px 0 0;padding-top:14px;border-top:1px solid #222f42;font-size:11.5px;line-height:1.55;color:#71809a}
#seussGate .sg-card.sg-shake{animation:seuss-gate-shake .32s ease}
#seussGate.sg-out{opacity:0;pointer-events:none;transition:opacity .2s ease}
@keyframes seuss-gate-in{from{opacity:0}to{opacity:1}}
@keyframes seuss-gate-shake{10%,90%{transform:translateX(-2px)}30%,70%{transform:translateX(3px)}50%{transform:translateX(-4px)}}
@media (prefers-reduced-motion:reduce){#seussGate,#seussGate .sg-card{animation:none!important;transition:none!important}}
`;

  const LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 10V7.2a4.5 4.5 0 0 1 9 0V10"/>' +
    '<rect x="4.2" y="10" width="15.6" height="10.6" rx="2.6"/><path d="M12 14.4v2.4"/></svg>';

  function mount() {
    if (document.getElementById("seussGate")) return;
    const gate = document.createElement("div");
    gate.id = "seussGate";
    gate.setAttribute("role", "dialog");
    gate.setAttribute("aria-modal", "true");
    gate.setAttribute("aria-labelledby", "seussGateTitle");
    gate.innerHTML = `
<div class="sg-card">
  <div class="sg-brand"><span class="sg-mark">✦</span><span><b>SEUSS</b><small>CINEMA + ARCADE</small></span></div>
  <div class="sg-lock">${LOCK_ICON}</div>
  <h1 id="seussGateTitle">Private arcade</h1>
  <p class="sg-copy">This library is locked. Type the password to come in.</p>
  <form id="seussGateForm" novalidate>
    <label for="seussGateInput">Password</label>
    <input id="seussGateInput" type="password" name="password" autocomplete="current-password"
      spellcheck="false" autocapitalize="off" aria-describedby="seussGateError" placeholder="Enter password">
    <button type="submit" id="seussGateSubmit">Unlock</button>
    <p class="sg-error" id="seussGateError" role="alert" aria-live="assertive"></p>
  </form>
  <p class="sg-hint">The password is shared privately by the arcade's owner. This browser remembers it once it is entered.</p>
</div>`;
    document.body.append(gate);

    const form = gate.querySelector("#seussGateForm");
    const input = gate.querySelector("#seussGateInput");
    const button = gate.querySelector("#seussGateSubmit");
    const error = gate.querySelector("#seussGateError");
    const card = gate.querySelector(".sg-card");
    let attempts = 0;
    let busy = false;

    async function digest(text) {
      if (!window.crypto || !crypto.subtle || !window.TextEncoder) return null;
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    function fail(message) {
      error.textContent = message;
      card.classList.remove("sg-shake");
      void card.offsetWidth;
      card.classList.add("sg-shake");
      input.focus();
      input.select();
    }

    async function unlock() {
      if (busy) return;
      const value = input.value.trim();
      if (!value) { error.textContent = "Enter the password first."; input.focus(); return; }
      busy = true;
      button.disabled = true;
      input.disabled = true;
      error.textContent = "";
      button.textContent = "Checking…";
      let hash = null;
      try { hash = await digest(value); } catch { hash = null; }
      if (hash === null) {
        busy = false;
        button.disabled = false;
        input.disabled = false;
        button.textContent = "Unlock";
        fail("This browser cannot check the password here. Open the site over HTTPS and try again.");
        return;
      }
      if (hash !== PASSWORD_HASH) {
        attempts += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(1800, 300 * attempts)));
        busy = false;
        button.disabled = false;
        input.disabled = false;
        button.textContent = "Unlock";
        fail("That password is not right. Try again.");
        return;
      }
      try { localStorage.setItem(STORAGE_KEY, PASSWORD_HASH); } catch { /* the gate still opens for this visit */ }
      api.unlocked = true;
      gate.classList.add("sg-out");
      root.classList.remove(LOCK_CLASS);
      window.dispatchEvent(new CustomEvent("seuss:unlocked"));
      window.setTimeout(() => {
        gate.remove();
        style.remove();
        const next = document.querySelector("#search, [autofocus], main button, main a");
        try { next?.focus?.({ preventScroll: true }); } catch { /* no focus target */ }
      }, 210);
    }

    form.addEventListener("submit", (event) => { event.preventDefault(); void unlock(); });
    input.addEventListener("input", () => { if (error.textContent) error.textContent = ""; });

    window.setTimeout(() => input.focus({ preventScroll: true }), 20);
  }

  document.head.append(style);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
