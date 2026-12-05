/*
 * Tatar Mod Menu for Cookie Clicker
 * Upstream: https://github.com/SomeRandomFella/cookie-clicker-mod-menu
 * Copyright (c) 2025 RandomFella
 *
 * MIT License
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Seuss wrapper: injected into the proxied Cookie Clicker page by sw.js. It
 * waits for Game.ready, installs the menu once, opens it on boot, and posts a
 * status message to the arcade player. The menu UI and actions are upstream's.
 */
(() => {
  "use strict";
  if (window.__seussCookieModStarted) return;
  window.__seussCookieModStarted = true;

  const report = (status, detail) => {
    try {
      window.parent.postMessage({
        type: "seuss-cookie-mod",
        status,
        detail: detail == null ? "" : String(detail).slice(0, 240)
      }, "*");
    } catch (error) {}
  };
  report("loading");

  const started = Date.now();
  const ready = () => {
    try {
      const game = window.Game;
      return !!(game && game.ready === 1 && game.Notes && document.getElementById("menu"));
    } catch (error) {
      return false;
    }
  };
  const timer = setInterval(() => {
    if (ready()) {
      clearInterval(timer);
      boot();
      return;
    }
    if (Date.now() - started > 60000) {
      clearInterval(timer);
      report("error", "Cookie Clicker did not finish loading");
    }
  }, 250);

  function boot() {
    try {
      // The proxy refuses known ad hosts before they open a socket. The game's
      // own ad hook is also disabled so the mirror never reserves an ad slot.
      try {
        if (typeof window.showAds === "function") window.showAds = function () {};
        for (const name of ["showAds", "ShowAd", "LoadAd"]) {
          if (window.Game && typeof window.Game[name] === "function") window.Game[name] = function () {};
        }
      } catch (error) {}

      // The proxy's head bootstrap sets the language before the game reads it.
      // If a language modal somehow still exists, choose English only when the
      // save has no stored choice; otherwise tell the player it is blocking us.
      const english = document.getElementById("langSelect-EN");
      if (english && english.offsetWidth > 1 && english.offsetHeight > 1) {
        let stored = "";
        try {
          stored = localStorage.getItem("CookieClickerLang") ||
            localStorage.getItem("plasma4.github.io@CookieClickerLang") || "";
        } catch (error) {}
        if (!stored || stored === "undefined") {
          report("loading", "Selecting English");
          try { english.click(); } catch (error) {}
          return;
        }
        report("error", "Choose a language to continue");
        return;
      }

      installTatarMenu();
      const actions = ["addCookies", "setCookies", "goldenCookie",
        "setClickingPower", "aura", "autoGolden", "unlock", "changeName"];
      const missing = actions.filter(name => typeof window.TatarMenu?.[name] !== "function");
      if (missing.length) {
        report("error", "The mod menu is missing actions: " + missing.join(", "));
        return;
      }
      const gameApi = ["cookies", "ClickCookie", "shimmer", "Unlock", "RefreshStore",
        "bakeryNameRefresh", "UpgradesById", "shimmers", "mouseCps"];
      const missingGame = gameApi.filter(name => typeof window.Game?.[name] === "undefined");
      if (missingGame.length) {
        report("error", "Cookie Clicker is missing APIs: " + missingGame.join(", "));
        return;
      }
      report("ready", window.Game?.version || "Cookie Clicker");
      // The user asked for the menu to be open when the game boots. Give the
      // game one tick to finish drawing its menu, then open the injected one.
      setTimeout(() => {
        try {
          if (typeof window.injectMenu !== "function") {
            report("error", "The mod menu installer was not exposed");
            return;
          }
          let attempt = 0;
          const tryOpen = () => {
            attempt++;
            let opened = false;
            try {
              opened = window.injectMenu();
            } catch (error) {
              report("error", error.message || String(error));
              return;
            }
            setTimeout(() => {
              try {
                const menu = document.getElementById("menu");
                const visible = !!(opened && menu && menu.offsetWidth > 1 && menu.offsetHeight > 1 &&
                  getComputedStyle(menu).display !== "none" &&
                  getComputedStyle(menu).visibility !== "hidden");
                if (visible) {
                  report("opened", window.Game?.version || "Cookie Clicker");
                  return;
                }
                if (attempt < 4) {
                  setTimeout(tryOpen, 350);
                  return;
                }
                report("error", "The mod menu opened but is not visible");
              } catch (error) {
                report("error", error.message || String(error));
              }
            }, 300);
          };
          tryOpen();
        } catch (error) {
          report("error", error.message || String(error));
        }
      }, 900);
    } catch (error) {
      report("error", error.message || String(error));
    }
  }

  function installTatarMenu() {
    if (window.__seussCookieModInstalled) return;
    window.__seussCookieModInstalled = true;

    window.TatarMenu = {
      addCookies: addCookies,
      setCookies: setCookies,
      goldenCookie: goldenCookie,
      setClickingPower: setClickingPower,
      aura: aura,
      autoGolden: autoGolden,
      unlock: unlock,
      changeName: changeName,
    };

    const style = document.createElement("style");
    style.textContent = `
      .inputThing {
        width: 80px;
        margin-left: 8px;
        border: 2px solid #e2dd48;
        border-color: #ece2b6 #875526 #733726 #dfbc9a;
        background: #000 url(img/darkNoise.jpg);
        color: #fff;
        font-family: Tahoma, Arial, sans-serif;
        transition: box-shadow 0.3s ease, border-color 0.3s ease;
      }
      .inputThing:focus {
        outline: none;
        border-color: #fffa9c #aa7e4e #996e3e #dcb878;
        box-shadow: 0 0 8px #fff8aa;
      }
      input[type=number]::-webkit-inner-spin-button,
      input[type=number]::-webkit-outer-spin-button {
        -webkit-appearance: none;
        margin: 0;
      }
      #menu .tatar-credit {
        color: #8f8f8f;
        font-size: 11px;
        padding: 8px 4px 2px;
      }
    `;
    document.head.appendChild(style);

    document.addEventListener("keydown", function (event) {
      if (!event.ctrlKey || !event.key || event.key.toLowerCase() !== "x") return;
      const target = event.target;
      // Control+X is cut while editing; only open the menu outside form fields.
      if (target && (target.matches?.("input, textarea, select") || target.isContentEditable)) return;
      event.preventDefault();
      window.injectMenu();
    });

    try {
      // The loader runs again on every reload; keep one note instead of
      // appending a duplicate to the game's Notes UI each boot.
      const alreadyNoted = Array.isArray(Game.Notes) &&
        Game.Notes.some(note => note && note.title === "Tatar Mod Menu Ready");
      if (!alreadyNoted) {
        Game.Notes.push({
          title: "Tatar Mod Menu Ready",
          desc: "Tatar Mod Menu is installed. It opens automatically on boot; press Control+X to open it again.",
          pic: [0, 0],
          quick: true,
          noLog: true,
        });
        Game.UpdateNotes();
      }
    } catch (error) {}

    function injectMenu() {
      const menu = document.getElementById("menu");
      if (!menu) return false;

      Game.onMenu = "";
      Game.ShowMenu("bullshit");
      menu.innerHTML = `
<div class="close menuClose" onclick="Game.ShowMenu();">x</div>
    <div class="section">
      Tatar Mod Menu
    </div>
    <div class="block" style="padding:0px;margin:8px 4px;">
      <div class="subsection" style="padding:0px;">
        <div class="title">
          Cookies
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.addCookies()">Add</a>
          <input type="number" id="cookieAmountInput" value="0" class="inputThing"/>
          <label>Add cookies to your cookie amount or subtract a amount with a negative number.</label>
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.setCookies()">Set</a>
          <input type="number" id="cookieSetInput" value="0" class="inputThing"/>
          <label>Set your cookies to a certain value (DETECTED EXPLOIT)</label>
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.aura()">Infinite Cookies!</a>
          <label>Gives you a infinite amount of cookies (DETECTED EXPLOIT)</label>
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.goldenCookie()">Golden Cookie</a>
          <label>Spawn golden cookies!</label>
        </div>
      </div>
      <div class="subsection" style="padding:0px;">
        <div class="title">
          Clicking
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.setClickingPower()">Set Clicking Power</a>
          <input type="number" id="clickingPowerInput" value="0" class="inputThing"/>
          <label>Set the amount of cookies you get per click</label>
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.autoGolden()">Auto Click</a>
          <label>Auto click golden cookies</label>
        </div>
      </div>
      <div class="subsection" style="padding:0px;">
        <div class="title">
          Upgrades
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.unlock()">Unlock All</a>
          <label>Unlock all upgrades (you still have to buy them but it costs nothing)</label>
        </div>
      </div>
      <div class="subsection" style="padding:0px;">
        <div class="title">
          Misc
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="TatarMenu.changeName()">Change Name</a>
          <input type="text" id="nameinput" value="Tatar" class="inputThing"/>
          <label>Change bakery name</label>
        </div>
        <div class="listing">
          <a class="option smallFancyButton" onclick="Game.RuinTheFun();">Unlock All</a>
          <label>Unlock everything (DETECTED)</label>
        </div>
      </div>
      <div class="listing tatar-credit">
        Tatar Mod Menu by RandomFella · MIT · github.com/SomeRandomFella/cookie-clicker-mod-menu
      </div>
    </div>
  `;
      return true;
    }

    function readAmount(id) {
      const input = document.getElementById(id);
      const raw = input ? input.value.trim() : "";
      if (!raw) return null;
      const amount = Number(raw);
      return Number.isFinite(amount) ? amount : null;
    }

    function addCookies() {
      const amount = readAmount("cookieAmountInput");
      if (amount === null) return;
      Game.ClickCookie(null, amount);
    }

    function setCookies() {
      const amount = readAmount("cookieSetInput");
      if (amount === null || amount < 0) return;
      Game.cookies = amount;
    }

    function goldenCookie() {
      new Game.shimmer("golden", { noWrath: true });
    }

    function setClickingPower() {
      const amount = readAmount("clickingPowerInput");
      if (amount === null || amount < 0) return;
      // The game recalculates computedMouseCps from Game.mouseCps whenever
      // gains change; override the calculator so the chosen power sticks.
      Game.mouseCps = function () { return amount; };
      Game.computedMouseCps = amount;
    }

    function aura() {
      Game.cookies = Infinity;
    }

    function autoGolden() {
      setInterval(function () {
        Game.shimmers.forEach(function (shimmer) {
          if (shimmer.type == "golden") {
            shimmer.pop();
          }
        });
      }, 500);
    }

    function unlock() {
      Object.values(Game.UpgradesById).forEach((up) => {
        Game.Unlock(up.name);
        up.basePrice = 0;
      });
      Game.RefreshStore();
    }

    function changeName() {
      const input = document.getElementById("nameinput");
      Game.bakeryName = input.value;
      Game.bakeryNameRefresh();
    }

    window.injectMenu = injectMenu;
  }
})();
