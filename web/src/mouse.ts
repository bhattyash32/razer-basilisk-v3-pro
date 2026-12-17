// Top-down drawing of the Basilisk V3 Pro (white edition) without logos: an original vector drawing whose outline and
// button positions follow a top-down product photo. Shared by the Buttons view (button parts + callouts) and the
// Lighting view (zone preview). Shapes are drawn in "photo" units and placed into the 800×580 viewBox by SHAPE_TX.
// Every button is its own shape (data-part="<button id>") so it can be highlighted on hover and select.

export const VIEW = { w: 800, h: 580 };
const SHAPE_TX = 'translate(68.5 30) scale(0.85)'; // photo (x, y) → viewBox (68.5 + .85x, 30 + .85y)

const BODY = `M386,12 L392,36 L437,36 L441,2 C470,8 500,28 516,60 C534,98 545,150 550,215 C556,290 559,370 551,445
  C542,515 500,572 430,589 C412,592 392,592 372,589 C305,578 262,535 245,470 C232,420 224,355 228,305
  C231,272 240,250 262,236 C268,192 274,138 286,102 C298,66 332,30 386,12 Z`;

/** Button id → leader target (viewBox units), callout column and callout y. Order chosen so no leader lines cross. */
export interface Spot { id: number; x: number; y: number; side: 'l' | 'r'; ly: number }
export const SPOTS: Spot[] = [
  { id: 0x34, x: 393, y: 157.5, side: 'l', ly: 70 },
  { id: 0x01, x: 357.5, y: 183, side: 'l', ly: 160 },
  { id: 0x0f, x: 311.5, y: 218.5, side: 'l', ly: 250 },
  { id: 0x05, x: 301.5, y: 276.5, side: 'l', ly: 340 },
  { id: 0x04, x: 294.5, y: 324, side: 'l', ly: 430 },
  { id: 0x0e, x: 422, y: 553, side: 'l', ly: 548 },
  { id: 0x09, x: 422, y: 96.5, side: 'r', ly: 52 },
  { id: 0x02, x: 485, y: 149, side: 'r', ly: 124 },
  { id: 0x35, x: 451, y: 157.5, side: 'r', ly: 196 },
  { id: 0x03, x: 422, y: 157.5, side: 'r', ly: 268 },
  { id: 0x0a, x: 422, y: 207.5, side: 'r', ly: 340 },
  { id: 0x6a, x: 419.5, y: 225.5, side: 'r', ly: 412 },
  { id: 0x60, x: 419.5, y: 258, side: 'r', ly: 484 },
];
export const COL = { l: 205, r: 595 };
const ELBOW = { l: 240, r: 560 };

export interface ZoneLook { color: string; spectrum: boolean; level: number } // level 0..1

let svgCount = 0;

/** Mouse drawing. `zones` lights the wheel, logo area and underglow; `spots` makes buttons interactive with leader lines. */
export function mouseSvg(opts: { zones?: { wheel: ZoneLook; logo: ZoneLook; under: ZoneLook }; spots?: { selected: number | null } } = {}): string {
  // Gradient/filter ids must be unique per drawing: a url(#id) that resolves into a hidden drawing renders nothing.
  const u = `m${++svgCount}`;
  const z = opts.zones;
  const lit = (l?: ZoneLook) => !!l && l.level > 0;
  const paint = (l: ZoneLook) => (l.spectrum ? `url(#spectrum-${u})` : l.color);
  const op = (l: ZoneLook) => 0.35 + 0.65 * l.level;
  const sel = opts.spots?.selected ?? null;
  const p = (id: number) => (opts.spots ? `data-part="${id}"${id === sel ? ' data-sel="1"' : ''}` : '');

  const ribs = Array.from({ length: 14 }, (_, i) => `M401,${101 + i * 7} h30`).join(' ');
  const leaders = opts.spots ? SPOTS.map((s) => {
    const ax = COL[s.side], bx = ELBOW[s.side];
    const on = sel === s.id;
    return `<g class="lead${on ? ' sel' : ''}" data-lead="${s.id}">
      <path d="M${ax},${s.ly} L${bx},${s.ly} L${s.x},${s.y}" />
      <circle cx="${s.x}" cy="${s.y}" r="${on ? 5 : 3.5}" />
    </g>`;
  }).join('') : '';

  return `<svg viewBox="0 0 ${VIEW.w} ${VIEW.h}" class="mouse-svg${opts.spots ? ' has-parts' : ''}" aria-hidden="true">
    <defs>
      <radialGradient id="shell-${u}" cx=".45" cy=".25" r=".9">
        <stop offset="0" stop-color="var(--m-shell-hi)" /><stop offset=".6" stop-color="var(--m-shell)" /><stop offset="1" stop-color="var(--m-shell-lo)" />
      </radialGradient>
      <linearGradient id="spectrum-${u}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#ff3b3b" /><stop offset=".2" stop-color="#ffb000" /><stop offset=".4" stop-color="#3bff6a" />
        <stop offset=".6" stop-color="#22d3ee" /><stop offset=".8" stop-color="#6d5cff" /><stop offset="1" stop-color="#ff3bd4" />
        <animateTransform attributeName="gradientTransform" type="rotate" from="0 .5 .5" to="360 .5 .5" dur="6s" repeatCount="indefinite" />
      </linearGradient>
      <pattern id="grip-${u}" width="6" height="6" patternUnits="userSpaceOnUse">
        <rect width="6" height="6" fill="var(--m-grip)" /><circle cx="3" cy="3" r="1.1" fill="var(--m-grip-dot)" />
      </pattern>
      <filter id="glow-${u}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="16" /></filter>
      <filter id="soft-${u}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5" /></filter>
      <filter id="shadow-${u}" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="16" stdDeviation="18" flood-color="#000" flood-opacity=".6" /></filter>
    </defs>
    <g transform="${SHAPE_TX}">
      ${lit(z?.under) ? `<path d="${BODY}" fill="none" stroke="${paint(z!.under)}" stroke-width="34" opacity="${op(z!.under)}" filter="url(#glow-${u})" />` : ''}
      <!-- body: textured side grips show wherever the shell doesn't cover -->
      <path d="${BODY}" fill="url(#grip-${u})" stroke="var(--m-edge)" stroke-width="2" filter="url(#shadow-${u})" />
      <!-- palm shell -->
      <path fill="url(#shell-${u})" d="M300,364 L548,206 C530,240 505,270 500,300 C498,360 505,420 520,460 C524,490 515,520 500,540
        C470,570 440,588 410,590 C380,590 340,578 318,552 C305,535 300,515 305,495 C315,465 318,430 312,400 C308,385 302,372 300,364 Z" />
      <path class="trim" d="M298,360 C310,400 318,440 308,495 C302,520 306,540 318,552" />
      <path class="trim" d="M548,206 C530,240 505,270 500,300 C498,360 505,420 520,460 C524,490 515,520 500,540" />
      <!-- logo area (no logo): lights up in the lighting preview -->
      ${lit(z?.logo) ? `<ellipse cx="416" cy="478" rx="34" ry="26" fill="${paint(z!.logo)}" opacity="${op(z!.logo)}" filter="url(#soft-${u})" />` : ''}
      <ellipse cx="416" cy="478" rx="24" ry="17" class="logo-area" ${lit(z?.logo) ? `fill="${paint(z!.logo)}" opacity="${op(z!.logo)}"` : ''} />
      <!-- black diagonal band and wheel channel -->
      <path class="black" d="M296,346 L546,188 L552,206 L300,366 Z" />
      <path class="black" d="M392,30 L437,30 L437,264 L392,292 Z" />
      <!-- click panels -->
      <path ${p(0x01)} class="part panel" fill="url(#shell-${u})" d="M386,12 L392,36 L392,288 L298,346 C291,300 286,250 286,200 C286,150 292,108 306,76 C326,42 352,22 386,12 Z" />
      <path ${p(0x02)} class="part panel" fill="url(#shell-${u})" d="M441,2 C470,8 500,28 516,60 C531,94 541,140 545,190 L437,262 L437,36 Z" />
      <!-- scroll wheel -->
      ${lit(z?.wheel) ? `<rect x="392" y="90" width="48" height="115" rx="14" fill="${paint(z!.wheel)}" opacity="${op(z!.wheel)}" filter="url(#soft-${u})" />` : ''}
      <g ${p(0x03)} class="part wheel">
        <rect x="398" y="95" width="36" height="105" rx="9" ${lit(z?.wheel) ? `fill="${paint(z!.wheel)}" opacity="${op(z!.wheel)}"` : ''} />
        <path class="ribs" d="${ribs}" />
      </g>
      <path ${p(0x09)} class="part arrow on-dark" d="M406,82 L416,72 L426,82" />
      <path ${p(0x0a)} class="part arrow on-dark" d="M409,204 L416,211 L423,204" />
      <path ${p(0x34)} class="part arrow" d="M384,138 L374,150 L384,162" />
      <path ${p(0x35)} class="part arrow" d="M445,138 L455,150 L445,162" />
      <!-- the two buttons behind the wheel -->
      <rect ${p(0x6a)} class="part small" x="400" y="218" width="27" height="25" rx="5" />
      <rect ${p(0x60)} class="part small" x="400" y="256" width="27" height="25" rx="5" />
      <!-- left side: clutch at the front, then forward (button 5) and back (button 4) -->
      <path ${p(0x0f)} class="part side clutch" d="M286,204 Q283,222 287,242" />
      <path ${p(0x05)} class="part side" d="M277,266 Q272,290 273,314" />
      <path ${p(0x04)} class="part side" d="M269,324 Q264,348 266,372" />
      ${opts.spots ? `<g ${p(0x0e)} class="part under"><circle cx="416" cy="615" r="15" /><circle cx="416" cy="615" r="6" class="under-dot" /></g>` : ''}
    </g>
    ${opts.spots ? `<text x="442" y="557" class="svg-note">on the underside</text>` : ''}
    ${leaders}
  </svg>`;
}
