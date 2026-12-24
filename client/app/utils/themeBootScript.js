// The first-paint script: runs in <head>, before the app mounts, so the page
// opens in the right look instead of flashing classic first. It reads only
// what an earlier visit left in localStorage:
//   restarters_theme       the person's explicit choice ('classic' | 'modern')
//   restarters_site_theme  the last site theme this device saw, as
//                          {theme: {preset, ...}, properties: {--rs-*: value}}
//                          with the colour maths already done
// It applies the SITE's colours only; a group's belong to one page and are set
// by the app once that page is open. Anything unexpected leaves the page
// classic. Plain ES5 in a string: it is inlined into the HTML.
export const themeBootScript = `(function () {
  try {
    var root = document.documentElement;
    var choice = localStorage.getItem('restarters_theme');
    var saved = null;

    try {
      saved = JSON.parse(localStorage.getItem('restarters_site_theme'));
    } catch (e) {}

    var theme = (saved && saved.theme) || {};
    var look = choice === 'classic' || choice === 'modern' ? choice : theme.preset;
    var props = saved && saved.properties;
    var names = [];
    // Exactly the names and value shapes the colour maths produces: a saved
    // value goes onto <html> unseen, so nothing else may through.
    var colour = /^(#[0-9a-f]{6}|\\d{1,3}, \\d{1,3}, \\d{1,3})$/i;
    var shapes = {
      '--rs-shadow-box-accent': /^5px 5px 0 0 #[0-9a-f]{6}$/i,
      '--rs-shadow-box-accent-soft': /^5px 5px 0 0 #[0-9a-f]{6}$/i,
      '--rs-shadow-focus': /^0 0 0 0\\.25rem rgba\\(\\d{1,3}, \\d{1,3}, \\d{1,3}, 0\\.25\\)$/
    };
    var known = /^--rs-(accent(-rgb|-on|-text|-soft|-soft-on|-soft-text|-wash|-edge|-deep|-bright)?|link(-rgb|-hover|-hover-rgb)?|highlight(-rgb|-on|-wash|-tint)?)$/;

    if (props && typeof props === 'object') {
      for (var name in props) {
        // Modern draws its own elevation and focus ring.
        if (name.indexOf('--rs-') !== 0 || (look === 'modern' && name.indexOf('--rs-shadow-') === 0)) {
          continue;
        }

        // One bad name or value and none of the colours are applied.
        var pattern = shapes[name] || (known.test(name) ? colour : null);

        if (!pattern || typeof props[name] !== 'string' || !pattern.test(props[name])) {
          names = [];
          break;
        }

        names.push(name);
      }
    }

    for (var i = 0; i < names.length; i++) {
      root.style.setProperty(names[i], props[names[i]]);
    }

    if (names.length) {
      root.setAttribute('data-rs-custom', '');
    }

    if (look === 'modern') {
      root.setAttribute('data-rs-theme', 'modern');
    }
  } catch (e) {}
})();`
