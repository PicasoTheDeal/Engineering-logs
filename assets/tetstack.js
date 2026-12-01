(function () {
  var doc = document, root = doc.documentElement;
  var RM = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.classList.add('js');

  /* theme: paper ("light") by default, ink ("dark") when chosen. Shared with tetstack.dev. */
  var btn = doc.getElementById('theme') || doc.getElementById('theme-toggle'), lbl = doc.getElementById('theme-lbl'), meta = doc.querySelector('meta[name="theme-color"]');
  function apply(light, save) {
    root.classList.toggle('light', light);
    var t = light ? 'Ink' : 'Paper';
    if (lbl) lbl.textContent = t; else if (btn) btn.textContent = t;
    if (btn) { btn.setAttribute('aria-pressed', light ? 'false' : 'true'); btn.setAttribute('aria-label', light ? 'Switch to the dark edition' : 'Switch to the paper edition'); }
    if (meta) meta.setAttribute('content', light ? '#111111' : '#070707');
    if (save) { try { localStorage.setItem('tetstack-theme', light ? 'light' : 'dark'); } catch (e) {} }
  }
  if (btn) btn.addEventListener('click', function () { apply(!root.classList.contains('light'), true); });
  apply(root.classList.contains('light'), false);

  /* hand-drawn "line boil": reseed the displacement noise a few times a second */
  var n = doc.getElementById('boil-n');
  if (n && !RM) {
    var seed = 1, last = 0;
    (function tick(t) {
      if (t - last > 140 && !doc.hidden) { last = t; seed = seed % 4 + 1; n.setAttribute('seed', seed); }
      requestAnimationFrame(tick);
    })(0);
  }

  /* the face in the O stays put; only its pupils follow the pointer */
  (function () {
    var fo = doc.querySelector('.fo'); if (!fo || RM) return;
    var eyes = Array.prototype.slice.call(fo.querySelectorAll('.eye')), raf = 0, px = 0, py = 0;
    function look() {
      raf = 0;
      var r = fo.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) return;
      var rx = r.width * .06, ry = r.width * .036;
      eyes.forEach(function (e) {
        var b = e.getBoundingClientRect(), cx = b.left + b.width / 2 - (parseFloat(e.style.getPropertyValue('--ex')) || 0), cy = b.top + b.height / 2 - (parseFloat(e.style.getPropertyValue('--ey')) || 0);
        var dx = px - cx, dy = py - cy, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 240);
        e.style.setProperty('--ex', (dx / d * rx * k).toFixed(2) + 'px');
        e.style.setProperty('--ey', (dy / d * ry * k).toFixed(2) + 'px');
      });
    }
    window.addEventListener('pointermove', function (ev) { px = ev.clientX; py = ev.clientY; if (!raf) raf = requestAnimationFrame(look); }, { passive: true });
  })();

  requestAnimationFrame(function () { requestAnimationFrame(function () { if (doc.body) doc.body.classList.add('ready'); }); });

  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.08 }) : null;
  window.TS = {
    reveal: function (scope) {
      (scope || doc).querySelectorAll('.rv:not(.in)').forEach(function (el) { if (io) io.observe(el); else el.classList.add('in'); });
    }
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { TS.reveal(); }); else TS.reveal();
})();
