// Styles: the card and the trade panel (applied inside shadow roots), and the pills on X.
// Look: "Mint" (design canvas, 2026-12-06). Soft 26px cards, every control a pill, ink
// buttons; colour only says something about the token: mint = first, amber = copy,
// red = risk, blue = the author's pick or "most liquid". X dark and dim use Mint dark.
// Fonts (Gabarito, Figtree, JetBrains Mono) are bundled and registered by content.js.
// Shown while a token's logo loads, and for tokens without one: the Mintsight eye, greyed
// (icons/mark-placeholder.svg). Inlined so pages on X never load a file from the extension.
self.MS_PLACEHOLDER = `url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2264%22%20height%3D%2264%22%20viewBox%3D%220%200%2064%2064%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2232%22%20fill%3D%22%23E3E8E4%22%2F%3E%3Cg%20transform%3D%22rotate%28-22%2032%2032%29%20translate%281.6%201.6%29%20scale%28.95%29%22%3E%3Cpath%20d%3D%22M10.6%2032%205.4%2033.6%22%20stroke%3D%22%23A9B3AC%22%20stroke-width%3D%223%22%20stroke-linecap%3D%22round%22%2F%3E%3Cpath%20d%3D%22M10%2032C19%2014.5%2045%2013%2054%2032C45%2051%2019%2049.5%2010%2032Z%22%20fill%3D%22%23B4BDB7%22%2F%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2210.4%22%20fill%3D%22%236F7D75%22%2F%3E%3Ccircle%20cx%3D%2235.6%22%20cy%3D%2228.3%22%20r%3D%223.3%22%20fill%3D%22%23E3E8E4%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E")`;

self.MS_CARD_CSS = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; padding: 0; }
[hidden] { display: none !important; }

.card {
  --card: #FFFFFF; --well: #F1F4F1; --line: #E2E8E3; --ink: #0D1410; --ink2: #3A4740; --muted: #6F7D75; --dot: #CBD5CE;
  --green: #19C37D; --green-ink: #0A7A4C; --soft-g: #E2F8EC; --amber: #F7A928; --amber-ink: #8F5A00; --soft-a: #FFF1D2;
  --red: #F04438; --red-ink: #B42318; --soft-r: #FEECEA; --blue: #3B6CFF; --blue-ink: #2449C8; --soft-b: #EAF0FF;
  --btn: #0D1410; --btn-ink: #FFFFFF; --seg: #FFFFFF; --seg-shadow: 0 1px 2px rgba(0,0,0,.10);
  --shadow: 0 1px 2px rgba(13,20,16,.05), 0 20px 44px -16px rgba(13,20,16,.22), 0 0 0 1px rgba(13,20,16,.06);
  --sheet-shadow: 0 -1px 0 var(--line), 0 -16px 28px -14px rgba(0,0,0,.22);
  --tone: var(--dot); --tone-ink: var(--ink2); --tone-soft: var(--well);
  --f-disp: 'Mintsight Gabarito', Gabarito, 'Mintsight Figtree', system-ui, -apple-system, sans-serif;
  --f-text: 'Mintsight Figtree', Figtree, system-ui, -apple-system, 'Segoe UI', sans-serif;
  --f-mono: 'Mintsight Mono', 'JetBrains Mono', ui-monospace, Menlo, monospace;
  --sheet-top: 74px;
  position: fixed; width: 360px; max-height: calc(100vh - 16px); overflow: hidden auto; overscroll-behavior: contain;
  background: var(--card); color: var(--ink); border-radius: 26px; box-shadow: var(--shadow);
  font: 400 13px/18px var(--f-text); -webkit-font-smoothing: antialiased; animation: ms-in 120ms ease-out;
}
.card.dark {
  --card: #111613; --well: #1A211C; --line: #27302A; --ink: #EEF4F0; --ink2: #BFCAC3; --muted: #84938A; --dot: #37423B;
  --green: #3EE6A0; --green-ink: #7BF0BD; --soft-g: rgba(62,230,160,.14); --amber: #FFBE4D; --amber-ink: #FFD083; --soft-a: rgba(255,190,77,.14);
  --red: #FF6B62; --red-ink: #FF9A93; --soft-r: rgba(255,107,98,.15); --blue: #7C9CFF; --blue-ink: #A9BEFF; --soft-b: rgba(124,156,255,.15);
  --btn: #EEF4F0; --btn-ink: #0D1410; --seg: #2A332D; --seg-shadow: 0 1px 2px rgba(0,0,0,.4);
  --shadow: 0 24px 48px -16px rgba(0,0,0,.85), 0 0 0 1px rgba(255,255,255,.08);
  --sheet-shadow: 0 -1px 0 var(--line), 0 -16px 28px -14px rgba(0,0,0,.6);
}
.card[data-tone="green"] { --tone: var(--green); --tone-ink: var(--green-ink); --tone-soft: var(--soft-g); }
.card[data-tone="amber"] { --tone: var(--amber); --tone-ink: var(--amber-ink); --tone-soft: var(--soft-a); }
.card[data-tone="blue"] { --tone: var(--blue); --tone-ink: var(--blue-ink); --tone-soft: var(--soft-b); }
.card[data-tone="red"] { --tone: var(--red); --tone-ink: var(--red-ink); --tone-soft: var(--soft-r); }
@keyframes ms-in { from { opacity: 0; transform: translateY(-4px); } }
@keyframes ms-up { from { transform: translateY(24px); opacity: 0; } }
@keyframes ms-pulse { 50% { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .card, .sk, .sheet { animation: none !important; } }

a { color: inherit; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
svg.i { width: 14px; height: 14px; flex: none; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.num { font-variant-numeric: tabular-nums; }
.mono { font-family: var(--f-mono); font-size: 12px; }
.muted { color: var(--muted); }
.up { color: var(--green-ink); } .down { color: var(--red-ink); } .flat { color: var(--muted); }

/* coins: the token's logo, or the greyed Mintsight eye until it loads (or if it has none) */
.coin { width: 42px; height: 42px; flex: none; border-radius: 50%; object-fit: cover; display: inline-flex;
  background: ${self.MS_PLACEHOLDER} center / cover no-repeat; box-shadow: inset 0 0 0 1px rgba(0,0,0,.06); }
img.coin { background: var(--well); }
.coin.s32 { width: 32px; height: 32px; }
.coin.s28 { width: 28px; height: 28px; }
.coin.s20 { width: 20px; height: 20px; }
/* Launchpad marks stand on their own, no circle; square artwork gets soft corners. */
.lp { width: 16px; height: 16px; flex: none; display: inline-flex; align-items: center; justify-content: center; }
.lp img { width: 100%; height: 100%; object-fit: contain; display: block; }
.lp.sq img { border-radius: 4px; }
.lp.heaven { width: 34px; }
/* the token's website, X and Telegram: small marks beside the ticker */
.socials { display: inline-flex; gap: 1px; flex: none; }
.xacct { width: 16px; height: 16px; flex: none; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; color: var(--ink2); }
.xacct svg { width: 12px; height: 12px; fill: currentColor; display: block; }
.xacct:hover { background: var(--well); color: var(--ink); }
.card:not(.dark) .lp.heaven img { filter: drop-shadow(0 0 0.6px rgba(0,0,0,.55)); }
.seal { flex: none; display: block; }

/* close */
.x { width: 26px; height: 26px; flex: none; border: 0; border-radius: 13px; background: var(--well); color: var(--muted); display: inline-flex; align-items: center; justify-content: center; }
.x:hover { color: var(--ink); }
.x svg.i { width: 13px; height: 13px; stroke-width: 2.4; }

/* hero: who it is and the verdict, on a wash of the verdict's colour */
.hero { padding: 16px 16px 14px; display: flex; flex-direction: column; gap: 14px;
  background: linear-gradient(180deg, var(--tone-soft) 0%, var(--tone-soft) 34%, var(--card) 100%); }
.id { display: flex; align-items: center; gap: 9px; }
.who { flex: 1; min-width: 0; }
.name { font: 600 17px/21px var(--f-disp); letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sub { margin-top: 2px; display: flex; gap: 5px; align-items: center; font-size: 12.5px; line-height: 16px; color: var(--muted); white-space: nowrap; overflow: hidden; }
.sub .sym { font-weight: 600; color: var(--ink2); }
.sub .note { font-size: 12px; overflow: hidden; text-overflow: ellipsis; }
.sub .note.pick { color: var(--blue-ink); font-weight: 600; }
.quote { text-align: right; flex: none; font-variant-numeric: tabular-nums; }
.price { font: 600 17px/21px var(--f-disp); }
.chg { margin-top: 2px; font-size: 12.5px; font-weight: 600; }
.verdict { display: flex; gap: 12px; align-items: center; }
.vtext { flex: 1; min-width: 0; }
.vword { font: 700 21px/24px var(--f-disp); letter-spacing: -.015em; }
.vline { margin-top: 1px; min-height: 34px; font-size: 12.5px; line-height: 17px; color: var(--ink2); }
.lline .track { position: relative; height: 16px; }
.lline .rail { position: absolute; left: 8px; right: 8px; top: 7.5px; height: 1px; background: var(--dot); }
.lline .ld { position: absolute; top: 5px; width: 6px; height: 6px; margin-left: -3px; border-radius: 50%; background: var(--dot); }
.lline .lc { position: absolute; top: 1px; width: 14px; height: 14px; margin-left: -7px; border-radius: 50%; background: var(--card); border: 4px solid var(--tone); }
.lline .lf { position: absolute; top: 2px; margin-left: -6px; }
.lline .lf.cur { top: 0; margin-left: -8px; }
.lline .labels { margin-top: 5px; display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; color: var(--muted); white-space: nowrap; }
.lline .labels > span:first-child { overflow: hidden; text-overflow: ellipsis; }
.lline .labels b { color: var(--ink); font-weight: 600; }

/* tabs: a pill switcher; every panel is the same height so the card never grows */
.tabs { margin: 0 12px; display: flex; padding: 3px; border-radius: 18px; background: var(--well); }
.tab { flex: 1; height: 30px; border: 0; border-radius: 15px; font: 600 13px var(--f-text); background: transparent; color: var(--muted); }
.tab:hover { color: var(--ink); }
.tab[aria-selected="true"] { background: var(--seg); color: var(--ink); box-shadow: var(--seg-shadow); }
.tab .count { margin-left: 4px; font-weight: 500; color: var(--muted); }
.panel { height: 196px; padding: 14px 16px 0; display: flex; flex-direction: column; overflow: hidden; }
.panel.all { overflow-y: auto; }
.foot { padding: 8px 16px 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 11px; line-height: 14px; color: var(--muted); }
.foot a { color: var(--muted); text-decoration: none; }
.foot a:hover { color: var(--ink); text-decoration: underline; }
.foot .also { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.foot svg.i { width: 10px; height: 10px; }

/* overview */
.stats { display: flex; gap: 12px; }
.stat { flex: 1 1 auto; min-width: 0; }
.stat:last-child { flex: 0 0 auto; }
.stat b { display: block; font: 600 16.5px/20px var(--f-disp); letter-spacing: -0.01em; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat b.warn { color: var(--amber-ink); }
.stat span { display: block; margin-top: 1px; font-size: 11px; color: var(--muted); }
.spark { margin: 10px -4px 0; height: 40px; padding: 5px 12px 5px 10px; border-radius: 14px; background: var(--well); display: flex; align-items: center; gap: 8px; }
.spark .lab { font-size: 10.5px; font-weight: 600; color: var(--muted); flex: none; }
.spark svg { flex: 1; min-width: 0; height: 30px; display: block; overflow: visible; }
.spark .sl { fill: none; stroke: var(--green); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.spark .sa { fill: var(--green); opacity: .16; }
.spark .se { fill: var(--green); stroke: var(--well); stroke-width: 1.6; }
.spark.down .sl { stroke: var(--red); } .spark.down .sa, .spark.down .se { fill: var(--red); }
.spark .sk { flex: 1; height: 4px; }
.lines { margin-top: 10px; display: flex; flex-direction: column; gap: 2px; }
.ln { font-size: 12.5px; line-height: 18px; color: var(--ink2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ln.warn { color: var(--amber-ink); } .ln.bad { color: var(--red-ink); } .ln.soft { color: var(--muted); }
.ln a { color: inherit; text-decoration: underline; text-decoration-color: var(--dot); }
.bar { display: inline-block; width: 64px; height: 6px; margin: 0 6px; vertical-align: 1px; border-radius: 3px; background: var(--well); overflow: hidden; }
.bar i { display: block; height: 100%; border-radius: 3px; background: var(--ink); }
.tools { margin-top: auto; padding: 8px 0 10px; display: flex; gap: 5px; }
.tools .ghost { padding: 0 9px 0 8px; gap: 5px; min-width: 0; }
.tools .ghost span { overflow: hidden; text-overflow: ellipsis; }
.ghost { height: 30px; padding: 0 12px 0 10px; border: 0; border-radius: 15px; display: inline-flex; align-items: center; gap: 6px;
  font: 600 12.5px var(--f-text); color: var(--ink); background: var(--well); text-decoration: none; white-space: nowrap; }
.ghost svg.i { width: 13px; height: 13px; color: var(--muted); }
.ghost:hover { box-shadow: inset 0 0 0 1px var(--line); }

/* copies */
.colhead { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--muted); margin-bottom: 4px; }
.rows { list-style: none; }
.crow { display: flex; align-items: center; gap: 9px; width: calc(100% + 20px); height: 34px; margin: 0 -10px; padding: 0 10px; border: 0; border-radius: 17px;
  background: transparent; text-align: left; }
.crow:hover, .crow.on { background: var(--well); }
.crank { width: 22px; flex: none; display: inline-flex; justify-content: center; font: 700 13px var(--f-disp); color: var(--muted); }
.crank.copy { color: var(--amber-ink); }
.crank.sim { color: var(--muted); font-weight: 500; opacity: .75; }
.cname { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 13px; }
.cname b { font-weight: 600; }
.cmeta { font-size: 12px; color: var(--muted); }
.cmeta.warn { color: var(--amber-ink); }
.cliq { width: 54px; flex: none; text-align: right; font: 600 13.5px var(--f-disp); font-variant-numeric: tabular-nums; }
.pfoot { margin-top: auto; padding: 6px 0 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
.more { border: 0; background: none; font: 600 12.5px var(--f-text); color: var(--ink); display: inline-flex; align-items: center; gap: 4px; }
.more svg.i { width: 13px; height: 13px; color: var(--muted); }
.more.up svg.i { transform: rotate(180deg); }

/* safety */
.shead { display: flex; align-items: baseline; gap: 8px; }
.shead b { font: 700 21px/26px var(--f-disp); letter-spacing: -.015em; }
.shead b.bad { color: var(--red-ink); } .shead b.warn { color: var(--amber-ink); } .shead b.ok { color: var(--green-ink); } .shead b.wait { color: var(--muted); }
.shead span { font-size: 12.5px; color: var(--muted); }
.checks { list-style: none; margin-top: 12px; display: flex; flex-direction: column; gap: 8px; }
.ck { display: flex; gap: 9px; align-items: flex-start; font-size: 13px; line-height: 18px; }
.ck .t { padding-top: 2px; }
.panel:not(.all) .ck .t { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
.ck .ic { width: 22px; height: 22px; flex: none; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: var(--well); color: var(--muted); }
.ck .ic svg.i { width: 12px; height: 12px; stroke-width: 2.8; }
.ck.bad .ic { background: var(--soft-r); color: var(--red-ink); }
.ck.warn .ic { background: var(--soft-a); color: var(--amber-ink); }
.ck.ok .ic { background: var(--soft-g); color: var(--green-ink); }
.launcher { margin-top: 10px; font-size: 12px; line-height: 16px; color: var(--muted); }
.launcher a { color: inherit; text-decoration: underline; text-decoration-color: var(--dot); }
.launcher a:hover { color: var(--ink2); }
.src { margin-top: 8px; font-size: 11.5px; line-height: 16px; color: var(--muted); }

/* buy and sell */
.buy { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.trow { display: flex; justify-content: space-between; align-items: center; gap: 8px; min-height: 30px; }
.seg { display: inline-flex; flex: none; padding: 3px; border-radius: 15px; background: var(--well); }
.seg-b { height: 24px; padding: 0 14px; border: 0; border-radius: 12px; font: 600 12.5px var(--f-text); background: transparent; color: var(--muted); }
.seg-b:hover { color: var(--ink); }
.seg-b[aria-checked="true"], .seg-b[aria-pressed="true"] { background: var(--seg); color: var(--ink); box-shadow: var(--seg-shadow); }
.seg.sm .seg-b { height: 22px; padding: 0 10px; font-size: 12px; }
.payl { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); white-space: nowrap; }
.payl .bal { font-variant-numeric: tabular-nums; }
.payl .bal.low, .hint.low { color: var(--red-ink); }
.payb { height: 30px; max-width: 150px; padding: 0 8px 0 5px; border: 0; border-radius: 15px; background: var(--well); display: inline-flex; align-items: center; gap: 5px;
  font: 600 12.5px var(--f-text); color: var(--ink); }
.payb .ps { overflow: hidden; text-overflow: ellipsis; }
.payb svg.i { width: 13px; height: 13px; color: var(--muted); }
.payb:hover { box-shadow: inset 0 0 0 1px var(--line); }
.hint { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chips { margin-top: 9px; display: flex; gap: 6px; }
.chip { flex: 1; min-width: 0; height: 34px; border: 0; border-radius: 17px; background: var(--well); color: var(--ink); font: 600 14px var(--f-disp); font-variant-numeric: tabular-nums; }
.chip[aria-pressed="true"] { background: var(--btn); color: var(--btn-ink); }
.chip:disabled { opacity: .45; cursor: default; }
.chips .note { flex: 1; align-self: center; font-size: 12.5px; color: var(--muted); }
.other { flex: 1; min-width: 0; height: 34px; border: 0; border-radius: 17px; background: transparent; box-shadow: inset 0 0 0 1px var(--line);
  text-align: center; font: 600 14px var(--f-disp); color: var(--ink); outline: none; }
.other::placeholder { font: 400 13px var(--f-text); color: var(--muted); }
.other:focus { box-shadow: inset 0 0 0 1.5px var(--ink); }
.other.on { box-shadow: inset 0 0 0 1.5px var(--ink); }
.qrow { margin-top: 9px; display: flex; justify-content: space-between; gap: 8px; min-height: 17px; font-size: 12.5px; line-height: 17px; color: var(--ink2); }
.qrow > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qrow b { font-weight: 600; color: var(--ink); }
.qrow .r { flex: none; white-space: nowrap; color: var(--muted); }
.qrow .warn, .qrow .r.warn { color: var(--amber-ink); }
.wline { margin-top: 6px; display: flex; gap: 7px; align-items: center; font-size: 12.5px; line-height: 17px; color: var(--amber-ink); }
.wline::before { content: ""; width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--amber); }
.wline.bad { color: var(--red-ink); } .wline.bad::before { background: var(--red); }
.wline span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wallets { margin-top: 9px; display: flex; gap: 6px; }
.wpick { flex: 1; min-width: 0; height: 36px; border: 0; border-radius: 18px; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  font: 600 13px var(--f-text); color: var(--ink); background: var(--well); }
.wpick img { width: 16px; height: 16px; border-radius: 5px; }
.wpick:hover { box-shadow: inset 0 0 0 1px var(--line); }
.go { margin-top: auto; padding-top: 9px; }
.cta { width: 100%; height: 44px; border: 0; border-radius: 22px; background: var(--btn); color: var(--btn-ink); display: flex; align-items: center; justify-content: center; gap: 7px;
  font: 600 15px var(--f-disp); letter-spacing: -.005em; text-decoration: none; white-space: nowrap; overflow: hidden; }
.cta:hover { filter: brightness(1.08); }
.cta.amber { background: var(--amber); color: #2B1A00; }
.cta.quiet { background: var(--well); color: var(--ink); }
.cta.done { background: var(--soft-g); color: var(--green-ink); }
.cta:disabled { cursor: progress; }
.cta svg.i { width: 15px; height: 15px; stroke-width: 2.6; }
.small { margin-top: 5px; min-height: 15px; padding-bottom: 8px; text-align: center; font-size: 11.5px; line-height: 15px; color: var(--muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.small a, .linkish { color: inherit; text-decoration: underline; }
.linkish { border: 0; background: none; font: inherit; }
.small.warn { color: var(--amber-ink); } .small.ok { color: var(--green-ink); }
.trade-only { display: flex; flex-direction: column; gap: 8px; }
.trade-only .lead { font-size: 12.5px; line-height: 18px; color: var(--ink2); }
.trade-only .alts { display: flex; gap: 6px; flex-wrap: wrap; }

/* pay with: a sheet over the card */
.sheet { position: absolute; left: 0; right: 0; top: var(--sheet-top); bottom: 0; z-index: 3; display: flex; flex-direction: column;
  background: var(--card); border-radius: 26px 26px 0 0; box-shadow: var(--sheet-shadow); animation: ms-up 140ms ease-out; }
.sh-top { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px 10px; }
.sh-top b { font: 600 17px var(--f-disp); }
.search { margin: 0 16px; height: 38px; flex: none; display: flex; align-items: center; gap: 8px; padding: 0 14px; border-radius: 19px; background: var(--well); color: var(--muted); }
.search input { flex: 1; min-width: 0; border: 0; background: transparent; font: 400 13px var(--f-text); color: var(--ink); outline: none; }
.search input::placeholder { color: var(--muted); }
.search:focus-within { box-shadow: inset 0 0 0 1.5px var(--ink); }
.sh-cols { margin: 12px 16px 4px; display: flex; justify-content: space-between; font-size: 11.5px; color: var(--muted); }
.sh-cols span:last-child { margin-right: 28px; }
.plist { list-style: none; padding: 0 6px; flex: 1; min-height: 0; overflow-y: auto; }
.prow { width: 100%; height: 44px; display: flex; align-items: center; gap: 10px; padding: 0 10px; border: 0; border-radius: 22px; background: transparent; text-align: left; }
.prow:hover, .prow[aria-selected="true"] { background: var(--well); }
.pn { flex: 1; min-width: 0; }
.pn b { display: block; font: 600 14.5px/18px var(--f-disp); }
.pn span { display: block; font-size: 11.5px; line-height: 15px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pn span.warn { color: var(--amber-ink); }
.pb { text-align: right; font-variant-numeric: tabular-nums; flex: none; }
.pb b { display: block; font: 600 14px/18px var(--f-disp); }
.pb span { display: block; font-size: 11.5px; line-height: 15px; color: var(--muted); }
.pchk { width: 18px; flex: none; display: flex; justify-content: flex-end; }
.pchk svg.i { width: 15px; height: 15px; stroke-width: 2.8; }
.sh-empty { padding: 14px 16px; font-size: 12.5px; color: var(--muted); }
.sh-note { padding: 8px 16px 12px; font-size: 11.5px; line-height: 16px; color: var(--muted); }

/* states: loading and messages */
.skc { padding: 16px; }
.sk { background: var(--well); border-radius: 7px; animation: ms-pulse 1.2s ease-in-out infinite; }
.skrow { display: flex; gap: 11px; align-items: center; }
.slow { margin-top: 16px; font-size: 12.5px; color: var(--muted); }
.msgc { padding: 14px 14px 18px 16px; }
.mtop { display: flex; align-items: center; justify-content: space-between; }
.mtop span { font-size: 13px; font-weight: 600; color: var(--muted); }
.mbody { margin-top: 8px; display: flex; gap: 12px; align-items: flex-start; }
.mbody .mark { width: 40px; height: 40px; flex: none; }
.mt { font: 600 18px/23px var(--f-disp); letter-spacing: -.01em; }
.mx { margin-top: 3px; padding-right: 8px; font-size: 13px; line-height: 19px; color: var(--ink2); }
.mact { margin-top: 14px; height: 34px; padding: 0 18px; border: 0; border-radius: 17px; background: var(--btn); color: var(--btn-ink); font: 600 13.5px var(--f-disp); }

/* the trade panel under a post */
.card.term { --sheet-top: 56px; position: relative; width: auto; max-height: none; overflow: hidden; border-radius: 22px; box-shadow: 0 0 0 1px var(--line);
  padding: 14px 14px 10px; display: flex; flex-direction: column; gap: 10px; animation: none; }
.thead { display: flex; align-items: center; gap: 10px; }
.tname { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; font: 600 15px var(--f-disp); white-space: nowrap; overflow: hidden; }
.tname .nm { overflow: hidden; text-overflow: ellipsis; min-width: 4.5em; }
.tname .sym { font: 600 12.5px var(--f-text); color: var(--muted); }
.tname .vw { font: 600 12.5px var(--f-text); color: var(--tone-ink); min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.tprice { flex: none; font: 600 15px var(--f-disp); white-space: nowrap; font-variant-numeric: tabular-nums; }
.tprice span { font: 600 12px var(--f-text); }
.ch-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.ch-read { font-size: 12.5px; color: var(--ink2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  background: none; border: 0; padding: 0; margin: 0; font-family: inherit; text-align: left; cursor: pointer; min-width: 0; }
.ch-read:disabled { cursor: default; }
.ch-read:not(:disabled):hover b { text-decoration: underline dotted; text-underline-offset: 3px; }
.ch-read:focus-visible { outline: 2px solid var(--accent, currentColor); outline-offset: 2px; border-radius: 4px; }
.ch-read b { font: 600 13px var(--f-disp); color: var(--ink); }
.ch-box { position: relative; margin-top: 4px; height: 76px; }
.ch-box.loading { opacity: .45; }
.ch-box[data-empty] { background: var(--well); border-radius: 14px; }
.ch-svg { width: 100%; height: 100%; display: block; overflow: visible; }
.ch-line { fill: none; stroke: var(--green); stroke-width: 2; }
.ch-area { fill: var(--green); opacity: .14; }
.ch-svg.down .ch-line { stroke: var(--red); } .ch-svg.down .ch-area { fill: var(--red); }
.ch-x { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 3 3; }
.term .buy { flex: none; }
.term .go { margin-top: 0; }
.term .small { padding-bottom: 0; }
.term .foot { padding: 0; }
.term .swap { font-size: 11px; line-height: 14px; color: var(--muted); text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;

// On X: every confirmed $TICKER (X's cashtag link) and every pasted token address reads
// the same way, inline in the sentence: the token's coin, $SYM in the verdict's colour, and
// "(MC: $7.5K)" in grey once the market cap is known. No box or ring. Cashtag links only
// get attributes, a ::before (the coin) and an ::after (the market cap), so X's own nodes
// stay as they are and copying a post's text gives just its words. Plain-text tickers keep
// a highlight (CSS Custom Highlight API).
self.MS_PAGE_CSS = `
html { --ms-green: #19C37D; --ms-amber: #F7A928; --ms-blue: #3B6CFF; --ms-dot: #CBD5CE; --ms-coin: ${self.MS_PLACEHOLDER};
  --ms-t-orig: #0A7A4C; --ms-t-copy: #8F5A00; --ms-t-picked: #2449C8; --ms-t-unknown: #3A4740; --ms-t-muted: #6F7D75; --ms-t-ok: #0A7A4C; }
html[data-mintsight-theme="dark"], html[data-mintsight-theme="dim"] { --ms-green: #3EE6A0; --ms-amber: #FFBE4D; --ms-blue: #7C9CFF; --ms-dot: #37423B;
  --ms-t-orig: #3EE6A0; --ms-t-copy: #FFBE4D; --ms-t-picked: #7C9CFF; --ms-t-unknown: #BFCAC3; --ms-t-muted: #84938A; --ms-t-ok: #3EE6A0; }

::highlight(mintsight) { text-decoration: underline 2px var(--ms-dot); text-underline-offset: 3px; }
::highlight(mintsight-orig) { text-decoration: underline 2px var(--ms-green); text-underline-offset: 3px; }
::highlight(mintsight-copy) { text-decoration: underline 2px var(--ms-amber); text-underline-offset: 3px; }
::highlight(mintsight-picked) { text-decoration: underline 2px var(--ms-blue); text-underline-offset: 3px; }

a[data-ms-tone], .mintsight-chip {
  --ms-text: var(--ms-t-unknown);
  display: inline; white-space: nowrap; color: var(--ms-text) !important;
  font-family: 'Mintsight Figtree', Figtree, system-ui, -apple-system, sans-serif; font-weight: 700 !important; font-size: 15px; text-decoration: none !important; }
a[data-ms-tone] *, .mintsight-chip * { text-decoration: none !important; color: inherit !important; }
a[data-ms-tone]:hover, .mintsight-chip:hover { opacity: .82; }
a[data-ms-tone="orig"], .mintsight-chip.ms-orig { --ms-text: var(--ms-t-orig); }
a[data-ms-tone="copy"], .mintsight-chip.ms-copy { --ms-text: var(--ms-t-copy); }
a[data-ms-tone="picked"], .mintsight-chip.ms-picked { --ms-text: var(--ms-t-picked); }
/* The coin: always an empty box with a picture, so nothing shifts while the logo loads. */
a[data-ms-tone]::before { content: ""; display: inline-block; width: 18px; height: 18px; margin-right: 5px; vertical-align: -4px; border-radius: 50%;
  background: var(--ms-logo, var(--ms-coin)) center / cover no-repeat; }
/* The market cap, as on the card's Overview. Not part of the post's text. */
a[data-ms-mc]::after, .mintsight-chip[data-ms-mc]::after { content: attr(data-ms-mc); margin-left: 5px; font-weight: 500; color: var(--ms-t-muted); }

.mintsight-chip { cursor: pointer; user-select: none; }
.mintsight-chip .ms-chip-logo { display: inline-block; width: 18px; height: 18px; margin-right: 5px; vertical-align: -4px; border-radius: 50%; object-fit: cover;
  background: var(--ms-coin) center / cover no-repeat; }
.mintsight-chip img.ms-chip-logo { background: none; }
.mintsight-chip .ms-chip-check { display: inline-block; width: 18px; height: 18px; margin-right: 5px; vertical-align: -4px; border-radius: 50%; background: var(--ms-green);
  fill: none; stroke: #04331F; stroke-width: 3.2; stroke-linecap: round; stroke-linejoin: round; padding: 3.5px; box-sizing: border-box; }
.mintsight-chip.ms-copied { --ms-text: var(--ms-t-ok); }
.mintsight-chip.ms-copied::after { content: none; }
.mintsight-chip .ms-chip-addr { font-size: 0; user-select: text; }
/* Hovered, the chip shows what the post really says: the contract address the author pasted. */
.mintsight-chip:hover .ms-chip-label { display: none; }
.mintsight-chip:hover .ms-chip-addr { font-size: inherit; font-weight: 600; letter-spacing: -.01em; }
.mintsight-chip:hover[data-ms-mc]::after { content: none; }
/* It may wrap, so it opens right where the chip was and stays under the pointer. */
.mintsight-chip:hover { opacity: 1; white-space: normal; }
.mintsight-chip:hover .ms-chip-addr { word-break: break-all; }

/* X's own cashtag card, hidden while Mintsight's card handles the cashtag. */
html[data-mintsight-xcard="hide"] [data-base-ui-portal] > [data-side] { visibility: hidden !important; pointer-events: none !important; }
`;
