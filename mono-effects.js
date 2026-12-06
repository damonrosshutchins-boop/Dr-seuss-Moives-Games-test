// Two small, dependency-free effects for the monochrome edition:
// the letter-portal launch transition and the Search particle field.
// Both respect prefers-reduced-motion and leave Seuss Calls untouched.
(function () {
  "use strict";

  var FALLBACK_DISPLAY = '"Josefin Sans","Segoe UI",system-ui,sans-serif';
  function displayFont() {
    try {
      var font = getComputedStyle(document.documentElement).getPropertyValue("--font").trim();
      if (font) return font;
    } catch (error) { /* use the bundled fallback */ }
    return FALLBACK_DISPLAY;
  }
  var INK = "#f3f0e9";
  var reduceMotion = function () {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  };
  var clamp = function (value, min, max) { return Math.min(max, Math.max(min, value)); };
  var easeOut = function (t) { return 1 - Math.pow(1 - clamp(t, 0, 1), 3); };
  var easeIn = function (t) { return Math.pow(clamp(t, 0, 1), 3); };
  var smooth = function (edge0, edge1, value) {
    var t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  /* ------------------------------------------------------------------ *
   * Letter portal
   * ------------------------------------------------------------------ */
  var pendingPortal = null;
  function playPortal(item) {
    if (reduceMotion()) return Promise.resolve();
    if (pendingPortal) return pendingPortal;
    var display = displayFont();
    var promise = new Promise(function (resolve) {
      if (document.querySelector(".letter-portal")) {
        resolve();
        return;
      }
      var title = String((item && item.name) || "Seuss").replace(/\s+/g, " ").trim();
      var overlay = document.createElement("div");
      overlay.className = "letter-portal";
      overlay.setAttribute("role", "presentation");
      overlay.setAttribute("aria-hidden", "true");
      overlay.dataset.portal = "letter";
      overlay.dataset.title = title;
      overlay.innerHTML =
        '<canvas aria-hidden="true"></canvas>' +
        '<span class="lp-corner tl">Seuss / Library</span>' +
        '<span class="lp-corner br">Portal sequence · 01</span>' +
        '<div class="lp-flash"></div>' +
        '<div class="lp-center">' +
          '<span class="lp-kicker">Now entering</span>' +
          '<h2 class="lp-title"></h2>' +
          '<div class="lp-rule"></div>' +
          '<span class="lp-sub">' + (item && item.kind === "movie" ? "Feature presentation" : "Game library") + '</span>' +
        '</div>';
      overlay.querySelector(".lp-title").textContent = title;
      document.body.appendChild(overlay);
      var pageWasInert = document.body.inert;
      document.body.inert = true;
      var settled = false;
      function settle() {
        if (settled) return;
        settled = true;
        try {
          window.cancelAnimationFrame(frameId);
          window.clearTimeout(guard);
        } catch (cancelError) {
          console.warn("[Seuss portal] Cleanup timing failed:", cancelError);
        }
        try { overlay.remove(); }
        catch (removeError) {
          console.warn("[Seuss portal] Cleanup removal failed:", removeError);
          try { overlay.style.display = "none"; } catch (hideError) {}
        }
        try { document.body.inert = pageWasInert; }
        catch (inertError) {
          console.warn("[Seuss portal] Cleanup inert restore failed:", inertError);
          try {
            if (pageWasInert) document.body.setAttribute("inert", "");
            else document.body.removeAttribute("inert");
          } catch (attributeError) {
            console.warn("[Seuss portal] Cleanup inert fallback failed:", attributeError);
          }
        }
        resolve();
      }

      var canvas = overlay.querySelector("canvas");
      var flash = overlay.querySelector(".lp-flash");
      var ctx = null;
      try { ctx = canvas.getContext("2d"); }
      catch (error) { console.warn("[Seuss portal] Canvas unavailable:", error); }
      if (!ctx) {
        overlay.classList.add("is-leaving");
        window.setTimeout(settle, 250);
        return;
      }

      var width = 0;
      var height = 0;
      var dpr = 1;
      var glyphs = [];
      var titleLetters = (title.toUpperCase().replace(/[^A-Z0-9]/g, "") || "SEUSS").split("");
      var filler = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split("");
      var total = 58;

      function resize() {
        width = window.innerWidth;
        height = window.innerHeight;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      function build() {
        resize();
        glyphs = [];
        total = width < 640 ? 42 : width < 1100 ? 52 : 64;
        for (var i = 0; i < total; i++) {
          var source = i < titleLetters.length * 4
            ? titleLetters[i % titleLetters.length]
            : filler[Math.floor(Math.random() * filler.length)];
          glyphs.push({
            char: source,
            angle: (i / total) * Math.PI * 2 + (Math.random() - 0.5) * 0.3,
            spread: 0.56 + Math.random() * 0.72,
            band: [0.82, 1, 1.16][Math.floor(Math.random() * 3)],
            jitter: (Math.random() - 0.5) * 22,
            size: 14 + Math.random() * 32,
            alpha: 0.26 + Math.random() * 0.68,
            spin: (Math.random() > 0.5 ? 1 : -1) * (0.55 + Math.random() * 1.65),
            dir: Math.random() > 0.5 ? 1 : -1,
            tilt: (Math.random() - 0.5) * 0.7,
            delay: Math.random() * 0.18
          });
        }
      }

      function draw(progress) {
        ctx.clearRect(0, 0, width, height);
        var cx = width / 2;
        var cy = height / 2;
        var maxRadius = Math.hypot(width, height) * 0.5;
        var base = Math.min(width, height) * 0.34;
        var aperture = smooth(0.015, 0.3, progress);
        var closing = smooth(0.7, 0.99, progress);
        var ringAlpha = aperture * (1 - closing * 0.82);

        // A measured aperture: three hairline orbits and a ring of fine ticks.
        ctx.lineWidth = 0.65;
        for (var ring = 0; ring < 3; ring++) {
          ctx.beginPath();
          ctx.arc(cx, cy, base * [0.72, 1, 1.15][ring], 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(243,240,233," + ringAlpha * [0.13, 0.24, 0.09][ring] + ")";
          ctx.stroke();
        }
        ctx.lineWidth = 0.8;
        for (var tick = 0; tick < 72; tick++) {
          var tickAngle = (tick / 72) * Math.PI * 2 + progress * 0.18;
          var tickLength = tick % 9 === 0 ? 9 : 4;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(tickAngle) * base * 1.15, cy + Math.sin(tickAngle) * base * 1.15);
          ctx.lineTo(cx + Math.cos(tickAngle) * (base * 1.15 + tickLength), cy + Math.sin(tickAngle) * (base * 1.15 + tickLength));
          ctx.strokeStyle = "rgba(243,240,233," + ringAlpha * 0.24 + ")";
          ctx.stroke();
        }

        var suck = easeIn(clamp((progress - 0.66) / 0.34, 0, 1));
        for (var i = 0; i < glyphs.length; i++) {
          var glyph = glyphs[i];
          var enter = easeOut(clamp((progress - glyph.delay) / 0.38, 0, 1));
          var targetRadius = base * glyph.band + glyph.jitter;
          var radiusNow = maxRadius * glyph.spread * (1 - enter) + targetRadius * enter;
          radiusNow *= 1 - suck * 0.94;
          var angle = glyph.angle + enter * glyph.spin * 0.24 + suck * (1.8 + glyph.dir * 0.6);
          var x = cx + Math.cos(angle) * radiusNow;
          var y = cy + Math.sin(angle) * radiusNow * 0.92;
          var alpha = clamp(enter * 1.3, 0, 1) * (1 - smooth(0.68, 0.99, progress)) * glyph.alpha;
          if (alpha <= 0.005) continue;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(angle * 0.16 + glyph.tilt + (1 - enter) * 0.9);
          ctx.font = "400 " + glyph.size + "px " + display;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "rgba(243,240,233," + alpha + ")";
          ctx.fillText(glyph.char, 0, 0);
          ctx.restore();
        }

        // A single expanded hairline framed by the wordmark.
        var frame = easeOut(clamp(progress / 0.7, 0, 1));
        ctx.strokeStyle = "rgba(243,240,233," + Math.min(0.11, frame * 0.11) + ")";
        ctx.lineWidth = 0.6;
        ctx.strokeRect(28, 28, Math.max(0, width - 56), Math.max(0, height - 56));

        var flashAlpha = smooth(0.86, 0.98, progress) * 0.5;
        flash.style.opacity = String(flashAlpha);
      }

      try { build(); }
      catch (error) {
        console.warn("[Seuss portal] Setup failed:", error);
        settle();
        return;
      }
      var onResize = function () {
        try { build(); }
        catch (error) {
          console.warn("[Seuss portal] Resize failed:", error);
          finish();
        }
      };
      window.addEventListener("resize", onResize);

      var start = performance.now();
      var duration = 1250;
      var finished = false;
      var frameId = 0;
      var guard = 0;

      function finish() {
        if (finished) return;
        finished = true;
        try {
          window.cancelAnimationFrame(frameId);
          window.clearTimeout(guard);
        } catch (cancelError) {
          console.warn("[Seuss portal] Finish cancellation failed:", cancelError);
        }
        try { window.removeEventListener("resize", onResize); }
        catch (listenerError) { console.warn("[Seuss portal] Finish listener cleanup failed:", listenerError); }
        try { overlay.classList.add("is-leaving"); }
        catch (leaveError) { console.warn("[Seuss portal] Finish fade failed:", leaveError); }
        try { window.setTimeout(settle, 310); }
        catch (scheduleError) {
          console.warn("[Seuss portal] Finish delay failed:", scheduleError);
          settle();
        }
      }

      function frame(now) {
        if (finished) return;
        try {
          var progress = clamp((now - start) / duration, 0, 1);
          draw(progress);
          if (progress < 1) frameId = window.requestAnimationFrame(frame);
          else window.setTimeout(finish, 70);
        } catch (error) {
          console.warn("[Seuss portal] Animation failed:", error);
          finish();
        }
      }

      try {
        frameId = window.requestAnimationFrame(frame);
        // If the tab is throttled or the animation is interrupted, never strand
        // the chosen game behind the overlay.
        guard = window.setTimeout(finish, 2800);
        // Let the letter cloud begin its approach before the title resolves.
        window.setTimeout(function () { overlay.classList.add("is-formed"); }, 300);
      } catch (error) {
        console.warn("[Seuss portal] Scheduling failed:", error);
        settle();
      }
    });
    pendingPortal = promise;
    promise.then(function () {
      if (pendingPortal === promise) pendingPortal = null;
    }, function () {
      if (pendingPortal === promise) pendingPortal = null;
    });
    return promise;
  }

  /* ------------------------------------------------------------------ *
   * Search particle field
   * ------------------------------------------------------------------ */
  function startParticles(canvas) {
    if (!canvas) return;
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    var reduced = reduceMotion();
    var userEnabled = true;
    try { userEnabled = localStorage.getItem("seussSearchMotion") !== "off"; } catch (error) {}
    var width = 0;
    var height = 0;
    var dpr = 1;
    var particles = [];
    var pulses = [];
    var pointer = { x: -1000, y: -1000, active: false, energy: 0 };
    var hero = document.getElementById("hero");
    var view = document.getElementById("view");
    function landingActive() {
      return !hero || (hero.style.display !== "none" && !(view && view.classList.contains("on")));
    }
    var frameId = 0;
    var running = false;
    var last = performance.now();

    function resize() {
      var oldWidth = width;
      var oldHeight = height;
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!particles.length || !oldWidth || !oldHeight ||
        width < oldWidth * 0.7 || width > oldWidth * 1.3 ||
        Math.abs(height - oldHeight) > 220) {
        seed();
      } else {
        // Mobile browser chrome changes the viewport height constantly. Keep
        // the existing constellation and rescale it instead of re-randomising.
        var scaleX = width / oldWidth;
        var scaleY = height / oldHeight;
        for (var i = 0; i < particles.length; i++) {
          particles[i].x *= scaleX;
          particles[i].y *= scaleY;
        }
      }
      if (reduced || !userEnabled) drawStatic();
    }

    function seed() {
      var count = reduced ? 48 : Math.round(clamp((width * height) / 12500, 48, 124));
      particles = [];
      for (var i = 0; i < count; i++) {
        var vx = (Math.random() - 0.5) * 0.24;
        var vy = (Math.random() - 0.5) * 0.24;
        particles.push({
          x: Math.random() * width,
          y: Math.random() * height,
          vx: vx,
          vy: vy,
          bx: vx,
          by: vy,
          r: 0.9 + Math.random() * 2.1,
          alpha: 0.22 + Math.random() * 0.54,
          type: Math.random() > 0.82 ? "tick" : "dot",
          tilt: Math.random() * Math.PI
        });
      }
    }

    function drawStatic() {
      ctx.clearRect(0, 0, width, height);
      drawConnections();
      drawParticles(0, false);
    }

    function drawParticles(time, allowTrails) {
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = INK;
        ctx.strokeStyle = INK;
        // A fast particle leaves a short wake, which makes a dispersion wave
        // read as movement rather than a field that simply jumped.
        var speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
        if (allowTrails && speed > 0.7) {
          ctx.globalAlpha = Math.min(0.5, (speed - 0.7) * 0.22) * p.alpha;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(-p.vx * 5.5, -p.vy * 5.5);
          ctx.lineTo(0, 0);
          ctx.stroke();
          ctx.globalAlpha = p.alpha;
        }
        if (p.type === "tick") {
          ctx.rotate(p.tilt + time * 0.00004);
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.moveTo(-3.4, 0);
          ctx.lineTo(3.4, 0);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    function drawConnections() {
      var reach = width < 700 ? 96 : 132;
      ctx.lineWidth = 0.6;
      for (var i = 0; i < particles.length; i++) {
        for (var j = i + 1; j < particles.length; j++) {
          var a = particles[i];
          var b = particles[j];
          var dx = a.x - b.x;
          var dy = a.y - b.y;
          var distance = Math.sqrt(dx * dx + dy * dy);
          if (distance >= reach) continue;
          var alpha = (1 - distance / reach) * 0.1;
          ctx.strokeStyle = "rgba(243,240,233," + alpha + ")";
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
    }

    function drawPulses(delta) {
      for (var i = pulses.length - 1; i >= 0; i--) {
        var pulse = pulses[i];
        pulse.age += delta;
        if (pulse.age > 900) {
          pulses.splice(i, 1);
          continue;
        }
        var progress = pulse.age / 900;
        var power = pulse.power || 1;
        var radius = 18 + easeOut(progress) * 220 * power;
        ctx.beginPath();
        ctx.arc(pulse.x, pulse.y, radius, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(243,240,233," + (1 - progress) * 0.22 * Math.min(power, 1.5) + ")";
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }

    // Push nearby particles away from a point. The squared falloff keeps the
    // centre lively without turning distant particles into a straight line.
    function disperse(x, y, strength, radius) {
      if (reduced || !userEnabled) return;
      strength = strength || 2.4;
      radius = radius || 320;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        var dx = p.x - x;
        var dy = p.y - y;
        var distance = Math.sqrt(dx * dx + dy * dy);
        if (distance >= radius) continue;
        if (distance < 1) {
          var angle = Math.random() * Math.PI * 2;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          distance = 1;
        }
        var falloff = 1 - distance / radius;
        falloff *= falloff;
        p.vx += (dx / distance) * strength * falloff;
        p.vy += (dy / distance) * strength * falloff;
      }
      pulses.push({ x: x, y: y, age: 0, power: clamp(0.65 + strength * 0.28, 0.65, 1.6) });
      if (pulses.length > 5) pulses.shift();
    }

    function step(now) {
      if (!running) return;
      var delta = Math.min(now - last, 36);
      last = now;
      ctx.clearRect(0, 0, width, height);
      drawConnections();

      var homeActive = landingActive();
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        if (pointer.active && homeActive) {
          var dx = p.x - pointer.x;
          var dy = p.y - pointer.y;
          var distance = Math.sqrt(dx * dx + dy * dy);
          if (distance < 170 && distance > 0.1) {
            var force = (1 - distance / 170) * 0.18 * (1 + pointer.energy);
            p.vx += (dx / distance) * force;
            p.vy += (dy / distance) * force;
          }
        }
        p.vx += (p.bx - p.vx) * 0.012;
        p.vy += (p.by - p.vy) * 0.012;
        p.x += p.vx * (delta / 16.67);
        p.y += p.vy * (delta / 16.67);
        if (p.x < -12) p.x = width + 12;
        if (p.x > width + 12) p.x = -12;
        if (p.y < -12) p.y = height + 12;
        if (p.y > height + 12) p.y = -12;
      }

      drawPulses(delta);
      drawParticles(now, true);
      pointer.energy *= 0.94;
      frameId = window.requestAnimationFrame(step);
    }

    function onPointerMove(event) {
      if (pointer.active) {
        var dx = event.clientX - pointer.x;
        var dy = event.clientY - pointer.y;
        pointer.energy = Math.min(1.4, pointer.energy + Math.min(1, Math.sqrt(dx * dx + dy * dy) / 70));
      }
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
    }

    function onPointerLeave() {
      pointer.active = false;
      pointer.energy = 0;
      pointer.x = -1000;
      pointer.y = -1000;
    }

    function onPointerDown(event) {
      if (event.button !== undefined && event.button !== 0) return;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
      if (landingActive()) disperse(event.clientX, event.clientY, 3.4, 420);
    }

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });
    document.addEventListener("pointerdown", onPointerDown, { passive: true });
    document.addEventListener("visibilitychange", function () {
      if (reduced || !userEnabled) return;
      if (document.hidden) {
        running = false;
        window.cancelAnimationFrame(frameId);
      } else if (!running) {
        running = true;
        last = performance.now();
        frameId = window.requestAnimationFrame(step);
      }
    });

    resize();
    if (!reduced && userEnabled) {
      running = true;
      last = performance.now();
      frameId = window.requestAnimationFrame(step);
    }
    return {
      disperse: function (x, y, strength, radius) {
        disperse(x, y, strength, radius);
      },
      setEnabled: function (next) {
        userEnabled = !!next;
        if (reduced || !userEnabled) {
          running = false;
          window.cancelAnimationFrame(frameId);
          drawStatic();
          return;
        }
        if (!running) {
          running = true;
          last = performance.now();
          frameId = window.requestAnimationFrame(step);
        }
      },
      enabled: function () { return userEnabled && !reduced; }
    };
  }

  window.SeussMono = {
    portal: playPortal,
    particles: startParticles
  };

  var particleField = null;
  function syncMotionToggle() {
    var button = document.getElementById("monoMotionToggle");
    if (!button) return;
    if (!particleField || reduceMotion()) { button.hidden = true; return; }
    button.hidden = false;
    var on = particleField.enabled();
    button.setAttribute("aria-pressed", String(on));
    button.setAttribute("aria-label", on ? "Pause particle motion" : "Resume particle motion");
    var label = button.querySelector("b");
    if (label) label.textContent = on ? "On" : "Off";
  }
  function bootParticles() {
    var canvas = document.getElementById("monoParticles");
    if (!canvas) return;
    particleField = startParticles(canvas);
    var hero = document.getElementById("hero");
    // The landing view gets one deliberate wave on entry and another when the
    // reader returns home; the newer wave also carries the stronger cursor
    // dispersion. It never runs while a proxied page is open.
    function burstLanding() {
      if (!hero || hero.style.display === "none" || !particleField) return;
      var rect = hero.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      particleField.disperse(
        rect.left + rect.width * 0.28,
        rect.top + rect.height * 0.34,
        2.2,
        Math.max(380, rect.width * 0.72)
      );
    }
    if (hero) {
      var scheduleEntry = function () { setTimeout(burstLanding, 500); };
      if (window.SeussGate && !window.SeussGate.unlocked)
        window.addEventListener("seuss:unlocked", scheduleEntry, { once: true });
      else scheduleEntry();
      window.addEventListener("seuss:home", function () {
        setTimeout(burstLanding, 40);
      }, { passive: true });
    }
    var button = document.getElementById("monoMotionToggle");
    if (button) {
      button.addEventListener("click", function () {
        var next = button.getAttribute("aria-pressed") !== "true";
        try { localStorage.setItem("seussSearchMotion", next ? "on" : "off"); } catch (error) {}
        if (particleField) particleField.setEnabled(next);
        if (next) setTimeout(burstLanding, 80);
        syncMotionToggle();
      });
    }
    syncMotionToggle();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bootParticles, { once: true });
  else bootParticles();
})();
