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
html.${LOCK_CLASS}{overflow:hidden;background:#060606}
html.${LOCK_CLASS} body{background:#060606}
html.${LOCK_CLASS} body>*:not(#seussGate){visibility:hidden!important}
#seussGate{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;overflow:auto;padding:24px;
  background:
    radial-gradient(80% 58% at 50% -8%,rgba(255,255,255,.065),transparent 62%),
    radial-gradient(55% 46% at 100% 100%,rgba(255,255,255,.025),transparent 70%),
    #060606;
  color:#f3f0e9;font-family:"Inter","Segoe UI",system-ui,-apple-system,Arial,sans-serif;
  -webkit-font-smoothing:antialiased;animation:seuss-gate-in .25s ease-out}
#seussGate *{box-sizing:border-box}
#seussGate .sg-card{position:relative;width:min(442px,100%);padding:38px 34px 28px;border-radius:0;
  border:1px solid #37332e;background:linear-gradient(160deg,#0d0d0d,#080808 72%);
  box-shadow:0 40px 120px #000d}
#seussGate .sg-card::before{content:"PRIVATE EDITION / 01";display:block;margin-bottom:34px;
  color:#6f6b64;font:400 8px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.28em}
#seussGate .sg-card::after{content:"";position:absolute;left:0;right:0;top:0;height:1px;
  background:linear-gradient(90deg,transparent,#fff6,transparent);pointer-events:none}
#seussGate .sg-brand{display:flex;align-items:center;gap:13px;margin-bottom:30px}
#seussGate .sg-mark{display:grid;place-items:center;width:40px;height:40px;flex:none;
  border:1px solid #6c6760;border-radius:0;background:transparent;color:#f3f0e9;
  font:400 22px/1 Georgia,"Times New Roman",serif}
#seussGate .sg-brand b{display:block;font:400 18px/1 Georgia,"Times New Roman",serif;letter-spacing:.18em}
#seussGate .sg-brand small{display:block;margin-top:7px;color:#807c75;
  font:400 7.5px/1.3 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.24em}
#seussGate .sg-lock{display:none}
#seussGate h1{margin:0 0 12px;font:400 clamp(38px,7vw,46px)/.95 Georgia,"Times New Roman",serif;
  letter-spacing:-.04em;color:#f3f0e9}
#seussGate .sg-copy{margin:0 0 26px;max-width:34ch;font-size:12px;line-height:1.7;color:#99958d}
#seussGate label{display:block;margin-bottom:8px;color:#827e76;
  font:400 8px/1.4 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.22em;text-transform:uppercase}
#seussGate input{display:block;width:100%;height:47px;padding:0 14px;border-radius:0;border:1px solid #3b3731;
  background:#050505;color:#f7f4ed;font:400 13px/1 ui-monospace,SFMono-Regular,Consolas,monospace;
  letter-spacing:.04em;outline:none;transition:border-color .15s,box-shadow .15s}
#seussGate input:focus{border-color:#8d887f;box-shadow:none}
#seussGate input::placeholder{color:#5c5851;font-family:"Inter",system-ui,sans-serif;font-weight:400;font-size:11px;letter-spacing:0}
#seussGate button{display:block;width:100%;height:47px;margin-top:10px;border:1px solid #f3f0e9;border-radius:0;
  background:#f3f0e9;color:#070707;font:500 8px/1 ui-monospace,SFMono-Regular,Consolas,monospace;
  letter-spacing:.18em;text-transform:uppercase;cursor:pointer;transition:background .15s,color .15s}
#seussGate button:hover:not(:disabled){background:transparent;color:#f3f0e9}
#seussGate button:active:not(:disabled){transform:none}
#seussGate button:disabled{opacity:.5;cursor:progress}
#seussGate button:focus-visible,#seussGate input:focus-visible{outline:1px solid #fff;outline-offset:3px}
#seussGate .sg-error{min-height:18px;margin:11px 0 0;font:400 9px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;
  letter-spacing:.02em;color:#d7a196}
#seussGate .sg-hint{margin:18px 0 0;padding-top:16px;border-top:1px solid #25221f;
  font:400 8.5px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.02em;color:#6c6861}
#seussGate .sg-card.sg-shake{animation:seuss-gate-shake .32s ease}
#seussGate.sg-out{opacity:0;pointer-events:none;transition:opacity .2s ease}
@keyframes seuss-gate-in{from{opacity:0}to{opacity:1}}
@keyframes seuss-gate-shake{10%,90%{transform:translateX(-2px)}30%,70%{transform:translateX(3px)}50%{transform:translateX(-4px)}}
@media (max-width:480px){
  #seussGate .sg-card{padding:30px 22px 22px}
  #seussGate .sg-card::before{margin-bottom:26px}
}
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
