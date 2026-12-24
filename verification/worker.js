// verification.caffncode.com: tells a visitor whether CaffnCode really made a site.
//
//   GET /?site=example.com   where the "designed by caffncode.com" credit leads
//   GET /                    a box to type an address
//
// The register is the verified_projects table (caffncode-admin/supabase/013). Only that is proof:
// the address in the link is just the question. Nothing about the visitor is stored.

const CONTACT = 'yug@caffncode.com';
const FONTS = 'https://caffncode.com/fonts';

const esc = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// "https://WWW.Example.com/page" -> "example.com". Null when it isn't a web address.
function cleanDomain(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 300) return null;
  let url;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  const host = url.hostname.replace(/\.$/, '').replace(/^www\./, '');
  return host.length <= 253 && /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+(?!\d+$)[a-z0-9-]{2,63}$/.test(host) ? host : null;
}

async function lookUp(env, domain, from) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/verify_project`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_domain: domain, p_from: from }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Register answered ${res.status}`);
  return res.json();
}

const contact = (words) => `<a href="mailto:${CONTACT}">${words}</a>`;

// What to say about a listed site. `from` is the site the visitor came from, when the browser says.
function resultFor(project, from) {
  const site = `<strong>${esc(project.domain)}</strong>`;
  if (from && !project.own_site) {
    return {
      tone: 'warn', stamp: 'Wrong site', title: 'You came from a different site',
      text: `CaffnCode made ${site}, but you came here from <strong>${esc(from)}</strong>. If ${esc(from)} shows our credit as its own, it was copied. Please ${contact('tell us')}.`,
    };
  }
  if (project.status === 'retired') {
    return {
      tone: 'plain', stamp: 'Retired', title: 'CaffnCode made this site',
      text: `We made ${site} but no longer look after it, so it may have changed since.`,
    };
  }
  if (project.status === 'preview') {
    return {
      tone: 'plain', stamp: 'Preview', title: 'This site isn’t live yet',
      text: from
        ? `CaffnCode is still building ${site}. What you saw is a preview.`
        : `CaffnCode is still building ${site}. If you saw a finished site somewhere else, it isn’t the real one.`,
    };
  }
  if (from) {
    return {
      tone: 'good', stamp: 'Verified', title: 'Yes, CaffnCode made this site',
      text: `You came from ${site}, and it’s on our list.`,
    };
  }
  return {
    tone: 'good', stamp: 'On our list', title: 'CaffnCode made this site',
    text: `Check that the address bar on the site you came from says exactly ${site}. If it says anything else, the credit was copied.`,
  };
}

function details(project) {
  const rows = [
    ['Project', esc(project.name)],
    ['Our work', esc(project.work)],
    ['Address', `<a href="https://${esc(project.domain)}" rel="noopener">${esc(project.domain)}</a>`],
  ];
  if (project.live_since) {
    const date = new Date(`${project.live_since}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    rows.push(['Live since', date]);
  }
  return `<dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

const CUP = '<svg class="cup" viewBox="0 0 200 200" aria-hidden="true"><path fill="#c87941" d="M40 88h80v62H40z"/><path fill="none" stroke="#2c1a0e" stroke-width="14" d="M33 81h94v76H33z"/><path fill="#2c1a0e" d="M134 90h30v46h-30zM18 164h145v20H18z"/><path fill="none" stroke="#2c1a0e" stroke-width="11" opacity=".65" d="M50 30v34M80 20v40M110 30v34"/></svg>';

const face = (family, style, weight, file) =>
  `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url(${FONTS}/${file}) format('woff2')}`;

const CSS = `
${face('Inter Tight', 'normal', '100 900', 'inter-tight-latin-wght-normal.woff2')}
${face('Instrument Serif', 'italic', '400', 'instrument-serif-latin-400-italic.woff2')}
*{margin:0;padding:0;box-sizing:border-box}
:root{--cream:#fdf6f0;--espresso:#2c1a0e;--caramel:#c87941;--latte:#e8c9a0;--mocha:#6b3d1e;--link:#8a4f1d;--good:#3d6b35;--warn:#a3301c}
body{min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;align-items:center;gap:1.6rem;padding:clamp(1.2rem,5vh,3.5rem) 1rem 2rem;
  background:linear-gradient(#f3e0c8 1px,transparent 1px) 0 0/32px 32px,linear-gradient(90deg,#f3e0c8 1px,transparent 1px) 0 0/32px 32px,var(--cream);
  color:var(--espresso);font:1rem/1.6 'Helvetica Neue',Helvetica,Arial,sans-serif}
a{color:var(--link)}
a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid var(--caramel);outline-offset:3px}
.brand{display:flex;align-items:center;gap:.5rem;min-height:44px;color:inherit;text-decoration:none;font:900 1.35rem 'Inter Tight','Helvetica Neue',Arial,sans-serif;letter-spacing:-.04em}
.brand i{font:italic 400 1.35rem 'Instrument Serif',Georgia,serif;letter-spacing:0;color:var(--mocha)}
.cup{width:30px;height:30px}
/* The result is a café receipt: torn along the bottom, stamped with the answer */
main{width:100%;max-width:500px;filter:drop-shadow(6px 6px 0 var(--latte))}
.slip{background:#fff;border:3px solid var(--espresso);border-bottom:0;padding:clamp(1.4rem,6vw,2.2rem) clamp(1.2rem,6vw,2.2rem) 1.4rem}
.torn{display:block;width:100%;height:14px}
.domain{font:900 clamp(1.5rem,7.4vw,2.35rem)/1.12 'Inter Tight','Helvetica Neue',Arial,sans-serif;letter-spacing:-.035em;overflow-wrap:anywhere}
.stamp{display:inline-block;margin:0 0 1.3rem -.2rem;padding:.3rem .8rem;border:3px solid;border-radius:4px;transform:rotate(-3deg);
  font:800 1.05rem/1.3 'Inter Tight','Helvetica Neue',Arial,sans-serif}
.good{color:var(--good)}.warn{color:var(--warn)}.plain{color:var(--mocha)}
h1{font:800 1.25rem/1.3 'Inter Tight','Helvetica Neue',Arial,sans-serif;letter-spacing:-.01em;margin:1.1rem 0 .4rem}
.ask h1{font-size:clamp(1.6rem,7vw,2.1rem);font-weight:900;line-height:1.12;letter-spacing:-.035em;margin:0 0 .6rem}
p{overflow-wrap:anywhere}
dl{margin-top:1.3rem;border-top:2px dashed var(--latte)}
dl div{display:flex;justify-content:space-between;gap:1.5rem;padding:.65rem 0;border-bottom:2px dashed var(--latte)}
dt{flex:none;color:var(--mocha)}dd{text-align:right;font-weight:600;overflow-wrap:anywhere;min-width:0}
.small{margin-top:1.2rem;font-size:.875rem;line-height:1.55;color:var(--mocha)}
form{width:100%;max-width:500px}
.ask form{margin-top:1.3rem}
label{display:block;font-weight:700;margin-bottom:.4rem}
.row{display:flex;gap:.6rem}
input{flex:1;min-width:0;height:48px;padding:0 .8rem;border:2px solid var(--espresso);border-radius:0;background:#fff;color:inherit;font:inherit}
input::placeholder{color:#8c6f5a}
button{height:48px;padding:0 1.2rem;border:2px solid var(--espresso);border-radius:0;background:var(--espresso);color:var(--cream);font:700 1rem 'Helvetica Neue',Helvetica,Arial,sans-serif;cursor:pointer}
button:hover{background:var(--mocha)}
footer{margin-top:auto;font-size:.875rem;color:var(--mocha);text-align:center}
footer a{display:inline-block;padding:.7rem .5rem}
`;

const askForm = (label, value = '') => `<form action="/" method="get"><label for="site">${label}</label>
<div class="row"><input id="site" name="site" type="text" inputmode="url" autocapitalize="none" autocomplete="off" spellcheck="false" maxlength="300" required placeholder="example.com" value="${esc(value)}"><button>Check</button></div></form>`;

function page({ status = 200, title, slip, after = '' }) {
  const nonce = crypto.randomUUID();
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · CaffnCode</title>
<meta name="description" content="Check whether a site was really made by CaffnCode.">
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>☕</text></svg>">
<style nonce="${nonce}">${CSS}</style>
</head>
<body>
<a class="brand" href="https://caffncode.com">${CUP}<span>CaffnCode <i>verification</i></span></a>
<main>
<div class="slip">${slip}</div>
<svg class="torn" viewBox="0 0 500 14" preserveAspectRatio="none" aria-hidden="true"><path fill="#fff" stroke="#2c1a0e" stroke-width="3" vector-effect="non-scaling-stroke" d="M1.5 -4V2${Array.from({ length: 20 }, (_, i) => `L${(i * 24.85 + 13.9).toFixed(1)} 12L${(i * 24.85 + 26.35).toFixed(1)} 2`).join('')}V-4"/></svg>
</main>
${after}
<footer><a href="https://caffncode.com">caffncode.com</a><a href="https://caffncode.com/privacy/">Privacy</a><a href="mailto:${CONTACT}">${CONTACT}</a></footer>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // no-transform also stops Cloudflare adding its visitor statistics script
      'Cache-Control': 'no-store, no-transform',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; font-src https://caffncode.com; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Strict-Transport-Security': 'max-age=63072000',
      'X-Content-Type-Options': 'nosniff',
      ...(slip.includes('class="domain"') && { 'X-Robots-Tag': 'noindex' }),
    },
  });
}

const askPage = (title, text, value, status) =>
  page({ status, title, slip: `<div class="ask"><h1>${title}</h1><p>${text}</p>${askForm('Site address', value)}</div>` });

const answer = (domain, { tone, stamp, title, text }, extra = '', status = 200) => page({
  status,
  title: `${stamp}: ${domain}`,
  slip: `<p class="stamp ${tone}">${stamp}</p><p class="domain">${esc(domain).replaceAll('.', '<wbr>.')}</p><h1>${title}</h1><p>${text}</p>${extra}`,
  after: askForm('Check another site'),
});

// One home or phone usually holds a whole IPv6 /64, so count that as one visitor.
function visitor(ip) {
  if (!ip.includes(':')) return ip;
  const [start, end = ''] = ip.split('::').map((part) => part.split(':').filter(Boolean));
  const zeros = Array(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...zeros, ...end].slice(0, 4).join(':');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    if (url.pathname !== '/') return askPage('This page doesn’t exist', 'You can check a site here instead.', '', 404);

    const typed = url.searchParams.get('site');
    if (!typed?.trim()) {
      return askPage('Did CaffnCode make this site?', 'Type the address you want to check, exactly as your browser’s address bar shows it.');
    }
    const domain = cleanDomain(typed);
    if (!domain) return askPage('That isn’t a site address', 'It should look like example.com.', typed.slice(0, 300), 400);

    const { success } = await env.LIMIT.limit({ key: visitor(request.headers.get('cf-connecting-ip') || '') });
    if (!success) return askPage('Too many checks', 'Please wait a minute, then try again.', domain, 429);

    // Checks typed on this page say nothing about where the visitor came from.
    let from = cleanDomain(request.headers.get('referer'));
    if (from === url.hostname) from = null;

    let project;
    try {
      project = await lookUp(env, domain, from);
    } catch {
      return answer(domain, {
        tone: 'plain', stamp: 'Not checked', title: 'We can’t check right now',
        text: 'Our list isn’t answering, so this says nothing about the site. Please try again in a few minutes.',
      }, '', 503);
    }
    if (!project) {
      return answer(domain, {
        tone: 'warn', stamp: 'Not on our list', title: 'We can’t confirm CaffnCode made this site',
        text: `If it shows our credit, the credit may be copied. ${contact('Ask us')} if you’re not sure.`,
      });
    }
    return answer(project.domain, resultFor(project, from),
      `${details(project)}<p class="small">This only confirms who built the site. It doesn’t vouch for what the site sells, its payments or its content.</p>`);
  },
};
