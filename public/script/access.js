// What the server refuses, said plainly, on every dashboard page:
//   second sign-in step needed  → the 2FA page
//   signed out                  → the sign-in page (when opening a section)
//   not allowed                 → a short message, instead of a silent failure
// Hiding a menu or button is only a courtesy; the server checks every call.
(function () {
  "use strict";
  var inner = window.fetch;
  var last = "";

  function notice(text, link) {
    if (text === last) return;
    last = text;
    var el = document.createElement("div");
    el.setAttribute("role", "alert");
    el.textContent = text;
    if (link) {
      var a = document.createElement("a");
      a.href = "/verify-2fa.html"; a.target = "_top"; a.textContent = " Confirm now";
      a.style.cssText = "color:#fde68a;text-decoration:underline;margin-left:8px";
      el.appendChild(a);
    }
    el.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:10001;max-width:90vw;background:#7f1d1d;color:#fff;padding:12px 20px;border-radius:8px;font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.25)";
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); last = ""; }, 6000);
  }

  window.fetch = async function (input, init) {
    var res = await inner.call(window, input, init);
    var url = String((input && input.url) || input);
    if (res.status === 401 && /(^|\/)(sections|pages|emolument-sections|ship-sections)\/[^?]*\.html/.test(url)) {
      window.location.href = "/personnel-user-login.html";
      return res;
    }
    if (res.status !== 403) return res;
    try {
      var text = await res.clone().text();
      var body = text[0] === "{" ? JSON.parse(text) : { code: (/data-refused="(\w+)"/.exec(text) || [])[1] };
      // On the payroll dashboard nothing works without it: go there. Elsewhere the
      // person may be on their own payslip or form: offer it.
      if (body.code === "MFA_REQUIRED" && /dashboard\.html$/.test(location.pathname) && !/user-dashboard/.test(location.pathname)) window.location.href = "/verify-2fa.html";
      else if (body.code === "MFA_REQUIRED") notice("Your officer or administrator pages need your second sign-in step.", true);
      else if (body.code && body.message && /^(FORBIDDEN|ADMIN_ACCOUNT|INACTIVE)$/.test(body.code)) notice(body.message);
    } catch (e) { /* not ours */ }
    return res;
  };
})();
