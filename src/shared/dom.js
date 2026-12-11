/* DCC Crawler Tools: the one place markup and script URLs reach the DOM (spec F1-AC3, Interfaces).
   Plain script, no imports: defines the global DCCDom and also works under Node (require), like src/rules/rules.js.
   Pages run under `require-trusted-types-for 'script'` (spec E1-AC1), so a string can't be assigned to innerHTML
   or to a script's src. Every such sink goes through this file, which ESLint enforces (eslint.config.mjs).
   - html(el, markup): sets el's markup through the 'dcc-html' Trusted Types policy. The pages escape every value
     they put into markup (their esc() helpers); this policy is the single, auditable point where it is trusted.
   - scriptUrl(path): only the two vendored PDF libraries; anything else throws. loadScript(path) uses it.
   - allowPdfClone(win): lets html2canvas start its hidden copy of the page (spec F1-AC5, see below).
   Where Trusted Types is missing (older browsers, Node), the same functions pass plain strings. */
var DCCDom = (function () {
  'use strict';

  var POLICY = 'dcc-html';
  var SCRIPTS = ['/vendor/html2canvas.min.js', '/vendor/jspdf.umd.min.js'];

  function allowedScript(path) {
    if (SCRIPTS.indexOf(path) < 0) throw new Error('DCCDom: script URL not allowed');
    return path;
  }

  // The policy, or null where Trusted Types is not available. Created once per page.
  function makePolicy(tt) {
    if (!tt || typeof tt.createPolicy !== 'function') return null;
    return tt.createPolicy(POLICY, {
      createHTML: function (markup) {
        return markup;
      },
      createScriptURL: allowedScript,
    });
  }

  var policy = makePolicy(typeof trustedTypes === 'undefined' ? null : trustedTypes);

  function html(el, markup) {
    var text = String(markup);
    el.innerHTML = policy ? policy.createHTML(text) : text;
    return el;
  }

  function scriptUrl(path) {
    return policy ? policy.createScriptURL(path) : allowedScript(path);
  }

  // Adds a script element loading path to the head (one of SCRIPTS only); resolves when it has run, rejects Error('load').
  function loadScript(path) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.addEventListener('load', function () {
        resolve();
      });
      s.addEventListener('error', function () {
        reject(new Error('load'));
      });
      s.src = scriptUrl(path);
      document.head.appendChild(s);
    });
  }

  // html2canvas (PDF export) draws from a copy of the page in a hidden same-origin iframe (class
  // html2canvas-container). It starts that iframe's document with document.write(CLONE_DOC), which Trusted Types
  // refuses there: the iframe inherits the page's CSP, and its own realm has no policy. Spec F1-AC5, third remedy:
  // a 'default' policy, in that iframe only, that passes exactly this constant and nothing else.
  // html2canvas reads iframe.contentWindow right after appending the iframe and before writing, so the getter on
  // win's HTMLIFrameElement is wrapped to add the policy at that moment. Returns true once the wrapper is in place.
  var CLONE_DOC = '<!DOCTYPE html><html></html>';
  var CLONE_CLASS = 'html2canvas-container';

  function cloneOnly(markup) {
    return markup === CLONE_DOC ? markup : null;
  }

  // A refusal (a CSP naming other policies) leaves html2canvas to fail as it would have without this.
  function allowCloneWrite(frameWin) {
    var tt = frameWin && frameWin.trustedTypes;
    try {
      if (tt && !tt.defaultPolicy) tt.createPolicy('default', { createHTML: cloneOnly });
    } catch (e) {}
  }

  function allowPdfClone(win) {
    var proto = win && win.HTMLIFrameElement && win.HTMLIFrameElement.prototype;
    var desc = proto && Object.getOwnPropertyDescriptor(proto, 'contentWindow');
    if (!desc || typeof desc.get !== 'function') return false;
    if (desc.get.dccCloneGuard) return true;
    var get = function () {
      var frameWin = desc.get.call(this);
      if (frameWin && this.classList.contains(CLONE_CLASS)) allowCloneWrite(frameWin);
      return frameWin;
    };
    get.dccCloneGuard = true;
    Object.defineProperty(proto, 'contentWindow', { configurable: true, enumerable: desc.enumerable, get: get });
    return true;
  }

  return {
    POLICY: POLICY,
    SCRIPTS: SCRIPTS.slice(),
    CLONE_DOC: CLONE_DOC,
    html: html,
    scriptUrl: scriptUrl,
    loadScript: loadScript,
    makePolicy: makePolicy,
    cloneOnly: cloneOnly,
    allowPdfClone: allowPdfClone,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = DCCDom;
