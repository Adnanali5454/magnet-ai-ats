/* Magnet Forms embed. <div data-magnet-form="slug" data-mode="standard|popup|slider|sidetab|popover" data-label="Apply now" data-height="600">
   Extra data-* values named source, campaign, job, referrer are passed on as hidden fields. Everything runs in an iframe of the form page;
   this script never reads what the person types. */
(function () {
  "use strict";
  var script = document.currentScript || document.querySelector('script[src$="magnet-forms.js"]');
  var base = script && script.src ? new URL(script.src).origin : "";
  var PASS = ["source", "campaign", "job", "referrer", "lang"];
  function url(slug, el) {
    var u = new URL(base + "/f/" + encodeURIComponent(slug));
    u.searchParams.set("embed", "1");
    PASS.forEach(function (k) {
      var v = el && el.getAttribute("data-" + k);
      if (v) u.searchParams.set(k, v);
    });
    if (!u.searchParams.get("referrer") && document.referrer) {
      try {
        u.searchParams.set("referrer", new URL(document.referrer).hostname);
      } catch (e) {
        /* ignore */
      }
    }
    return u.toString();
  }
  function frame(src, h) {
    var f = document.createElement("iframe");
    f.src = src;
    f.title = "Form";
    f.loading = "lazy";
    f.allow = "camera; microphone; clipboard-write";
    f.style.cssText = "border:0;width:100%;height:" + (h || "100%") + ";background:#fff";
    return f;
  }
  function layer(kind) {
    var wrap = document.createElement("div");
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", kind !== "popover" ? "true" : "false");
    wrap.setAttribute("aria-label", "Form");
    var back = kind === "popup" || kind === "slider";
    wrap.style.cssText =
      "position:fixed;z-index:2147483000;" +
      (back
        ? "inset:0;background:rgba(0,0,0,.5);"
        : "right:16px;bottom:76px;width:min(400px,calc(100vw - 32px));height:min(600px,70vh);box-shadow:0 8px 30px rgba(0,0,0,.3);border-radius:12px;overflow:hidden;background:#fff;");
    var inner = document.createElement("div");
    inner.style.cssText =
      kind === "slider"
        ? "position:absolute;top:0;right:0;bottom:0;width:min(520px,100vw);background:#fff;"
        : kind === "popup"
          ? "position:absolute;inset:5vh 0 auto 0;margin:0 auto;width:min(720px,96vw);height:90vh;background:#fff;border-radius:12px;overflow:hidden;"
          : "position:absolute;inset:0;";
    var close = document.createElement("button");
    close.type = "button";
    close.setAttribute("aria-label", "Close the form");
    close.textContent = "×";
    close.style.cssText =
      "position:absolute;top:8px;right:8px;z-index:2;width:44px;height:44px;border:0;border-radius:22px;background:#fff;color:#111;font-size:26px;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.3)";
    inner.appendChild(close);
    wrap.appendChild(inner);
    function shut() {
      wrap.remove();
      document.removeEventListener("keydown", esc);
      if (opener) opener.focus();
    }
    function esc(e) {
      if (e.key === "Escape") shut();
    }
    var opener = document.activeElement;
    close.addEventListener("click", shut);
    if (back)
      wrap.addEventListener("click", function (e) {
        if (e.target === wrap) shut();
      });
    document.addEventListener("keydown", esc);
    document.body.appendChild(wrap);
    close.focus();
    return inner;
  }
  function open(slug, mode, el) {
    var host = layer(mode);
    var f = frame(url(slug, el));
    host.appendChild(f);
  }
  function bubble(slug, mode, el) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = el.getAttribute("data-label") || "Apply now";
    var side = mode === "sidetab";
    b.style.cssText = side
      ? "position:fixed;z-index:2147482000;right:0;top:50%;transform:translateY(-50%) rotate(-90deg);transform-origin:100% 100%;padding:10px 18px;border:0;border-radius:8px 8px 0 0;background:#0e6c7a;color:#fff;font:600 16px system-ui;cursor:pointer"
      : "position:fixed;z-index:2147482000;right:16px;bottom:16px;padding:14px 20px;border:0;border-radius:28px;background:#0e6c7a;color:#fff;font:600 16px system-ui;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.3)";
    b.addEventListener("click", function () {
      open(slug, side ? "slider" : "popover", el);
    });
    document.body.appendChild(b);
  }
  function init(el) {
    if (el.getAttribute("data-magnet-ready")) return;
    el.setAttribute("data-magnet-ready", "1");
    var slug = el.getAttribute("data-magnet-form");
    var mode = el.getAttribute("data-mode") || "standard";
    if (!/^[a-z0-9-]{3,61}$/.test(slug || "")) return;
    if (mode === "standard") {
      el.appendChild(frame(url(slug, el), (el.getAttribute("data-height") || "600") + "px"));
    } else if (mode === "popup" || mode === "slider")
      el.addEventListener("click", function () {
        open(slug, mode, el);
      });
    else if (mode === "sidetab" || mode === "popover") bubble(slug, mode, el);
  }
  function scan() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-magnet-form]"), init);
  }
  window.MagnetForms = {
    open: function (slug, opts) {
      open(slug, (opts && opts.mode) || "popup", null);
    },
    scan: scan,
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan);
  else scan();
})();
