// Builds index.html from the REAL layout rules in lib/quickToggles.js.  bun designs/round-4/build.js
import {COMPACT_NAMES, tileLayout, SIZE_LAYOUT, visibleItems} from '../../lib/quickToggles.js';
import {writeFileSync} from 'node:fs';

const DIM = {mini: [255, 120], small: [190, 190], medium: [395, 190]};
const P = {
  wifi: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.3" r="1" fill="currentColor"/>',
  bluetooth: '<path d="M7 7l10 10-5 4V3l5 4L7 17"/>',
  dnd: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>',
  dark: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  nightlight: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/>',
  keepawake: '<path d="M4 8h13v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM17 9h2a2 2 0 0 1 0 5h-2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6"/>',
  power: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
};
const NAME = {wifi: 'Wi‑Fi', bluetooth: 'Bluetooth', dnd: 'Do Not Disturb', dark: 'Dark Style', nightlight: 'Night Light',
  keepawake: 'Keep Awake', mic: 'Microphone', sound: 'Sound', power: 'Power Mode'};
const STATE = {wifi: [1, 'Okey?'], bluetooth: [1, '2 devices'], dnd: [0, 'Off'], dark: [1, 'Dark'], nightlight: [0, 'Off'],
  keepawake: [0, 'Off'], mic: [0, 'On'], sound: [0, 'On'], power: [1, 'Balanced']};
const ALL = Object.keys(NAME);
const svg = id => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[id]}</svg>`;

function widget(size, ids, tint) {
  const [w, h] = DIM[size];
  const shown = visibleItems(ids, size);
  const tl = tileLayout(size, shown.length, w, h);
  const tileHtml = shown.map(id => {
    const [on, st] = STATE[id];
    const disc = `<span class="disc" style="width:${tl.disc}px;height:${tl.disc}px"><span style="width:${tl.icon}px;height:${tl.icon}px;display:block">${svg(id)}</span></span>`;
    const text = tl.mode === 'icon' ? '' : tl.mode === 'stack' ? `<span class="lbl"><b>${(tl.mode === 'row' || tl.mode === 'stack') && COMPACT_NAMES[id] ? COMPACT_NAMES[id] : NAME[id]}</b></span>`
      : `<span class="lbl"><b>${(tl.mode === 'row' || tl.mode === 'stack') && COMPACT_NAMES[id] ? COMPACT_NAMES[id] : NAME[id]}</b><i>${st}</i></span>`;
    return `<div class="tile ${tl.mode} ${on ? 'on' : ''}">${disc}${text}</div>`;
  });
  const rowsHtml = Array.from({length: tl.rows}, (_, r) => `<div class="r">${tileHtml.slice(r * tl.columns, (r + 1) * tl.columns).join('')}</div>`).join('');
  return `<div class="widget ${tint ? 'tint' : ''}" style="width:${w}px;height:${h}px"><div class="grid" style="grid-template-rows:repeat(${tl.rows},1fr)">${rowsHtml}</div></div>
  <div class="cap">${size} ${w}×${h} · ${shown.length} tiles · mode <b>${tl.mode}</b> · disc ${tl.disc}px</div>`;
}
const cell = (s, ids, t) => `<div class="cellw">${widget(s, ids, t)}</div>`;
const set = n => ALL.slice(0, n);
const sect = (t, items) => `<div class="sec">${t}</div><div class="sects">${items.join('')}</div>`;

const html = `<!doctype html><meta charset="utf-8"><title>Quick Toggles · round 4</title><style>
*{box-sizing:border-box;margin:0}
body{font-family:"Adwaita Sans",Cantarell,sans-serif;color:#fff;padding:36px 44px 70px;background:
 radial-gradient(1200px 600px at 78% 8%,#f3a35c,transparent 55%),radial-gradient(900px 700px at 12% 85%,#0e5a63,transparent 60%),
 linear-gradient(160deg,#28424a,#1d2b33 55%,#121a1f);background-attachment:fixed}
h1{font-size:22px;margin-bottom:4px}p{opacity:.75;font-size:14px;max-width:780px;line-height:1.5}
.sec{font-size:12px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;opacity:.6;margin:34px 0 12px}
.sects{display:flex;gap:15px;flex-wrap:wrap;align-items:flex-start}.cap{font-size:12px;opacity:.6;margin-top:7px}
.widget{border-radius:22px;overflow:hidden;background:rgba(255,255,255,.13);backdrop-filter:blur(22px) saturate(1.7);
 box-shadow:inset 0 0 0 1px rgba(255,255,255,.16),inset 0 1px 0 rgba(255,255,255,.28)}
.widget.tint{background:linear-gradient(#2a2a2d,#161618);backdrop-filter:none}
.grid{display:grid;gap:10px;padding:12px;height:100%}.r{display:flex;gap:10px;min-height:0}.r>.tile{flex:1 1 0}
.tile{display:flex;align-items:center;justify-content:center;border-radius:14px;cursor:pointer;min-width:0;transition:background .15s}
.tile:active .disc{transform:scale(.94)}
.disc{flex:none;display:grid;place-items:center;border-radius:50%;box-shadow:inset 0 0 0 1.5px rgba(255,255,255,.55);transition:transform .15s}
.tile.on .disc{background:#fff;color:#1d2b33;box-shadow:none}
body.accent .tile.on .disc{background:var(--acc);color:var(--accic)}
.ctl{display:flex;gap:14px;align-items:center;margin:18px 0 0;font-size:14px}.sw{width:26px;height:26px;border-radius:50%;border:2px solid transparent;cursor:pointer}.sw.sel{border-color:#fff}
.lbl{display:flex;flex-direction:column;min-width:0}.lbl b{font-weight:800;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.88}
.lbl i{font-style:normal;font-weight:500;font-size:13px;opacity:.7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tile.on .lbl b{opacity:1}.tile.on .lbl i{opacity:.9}
.tile.row,.tile.card{box-shadow:inset 0 0 0 1px rgba(255,255,255,.14)}
.tile.row.on,.tile.card.on{background:rgba(255,255,255,.09)}
body.accent .tile.row.on,body.accent .tile.card.on{background:color-mix(in srgb,var(--acc) 20%,transparent)}
.tile.row:hover,.tile.card:hover{background:rgba(255,255,255,.1)}.tile.on:hover{background:rgba(255,255,255,.14)!important}body.accent .tile.on:hover{background:color-mix(in srgb,var(--acc) 26%,transparent)!important}
.tile.row{justify-content:flex-start;gap:12px;padding:0 10px}
.tile.card{flex-direction:column;align-items:flex-start;justify-content:space-between;padding:12px;border-radius:18px}
.tile.card .lbl b{font-size:17px}.tile.card .lbl i{font-size:14px}
.tile.stack{flex-direction:column;gap:5px;overflow:hidden}.tile.stack .lbl b{font-size:13px;text-align:center;max-width:100%}
.tile.icon:hover,.tile.stack:hover{background:rgba(255,255,255,.08)}
</style><h1>Quick Toggles · round 4 — layout by real tile size</h1>
<div class="ctl"><label><input type="checkbox" id="acc"> Use accent color</label>
${[['#3584e4','Blue'],['#2190a4','Teal'],['#3a944a','Green'],['#c88800','Yellow'],['#ed5b00','Orange'],['#e62d42','Red'],['#d56199','Pink'],['#9141ac','Purple'],['#6f8396','Slate']].map(([c,n]) => `<span class="sw" title="${n}" data-c="${c}" style="background:${c}"></span>`).join('')}</div>
<script>
const b=document.body,r=document.documentElement.style;
function set(c){r.setProperty('--acc',c);const [R,G,B]=[1,3,5].map(i=>parseInt(c.substr(i,2),16));r.setProperty('--accic',(.299*R+.587*G+.114*B)>160?'rgba(0,0,0,.85)':'#fff');document.querySelectorAll('.sw').forEach(s=>s.classList.toggle('sel',s.dataset.c===c))}
document.getElementById('acc').onchange=e=>b.classList.toggle('accent',e.target.checked);
document.querySelectorAll('.sw').forEach(s=>s.onclick=()=>{set(s.dataset.c);document.getElementById('acc').checked=true;b.classList.add('accent')});
set('#3584e4');
<\/script>
<p>Generated from <code>lib/quickToggles.js → tileLayout()</code>, the same function the widget uses. Click a tile to see press feedback. Re-generate: <code>bun designs/round-4/build.js</code>.</p>
${sect('Mini 2×1 — icons spread over the whole row', [1,2,3,4].map(n => cell('mini', set(n))))}
${sect('Small 1×1 — disc + name', [1,2,3,4].map(n => cell('small', set(n))))}
${sect('Medium 2×1 — 1–2 tiles = big cards, 3–4 = rows', [1,2,3,4].map(n => cell('medium', set(n))))}
${sect('Tinted widget', [cell('medium', set(2), true), cell('medium', set(4), true), cell('mini', set(4), true)])}
`;
writeFileSync(new URL('./index.html', import.meta.url), html);
console.log('ok');
