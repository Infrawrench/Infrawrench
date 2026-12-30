// Reproducible vector artwork for the ticket and the two bursts behind it.
// Everything stays sharp at print and retina resolutions.
function sequence(count, render) {
  return Array.from({ length: count }, (_, i) => render(i)).join("");
}
function random(seed) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
}
const pi = Math.PI;
const n = (x) => Number(x.toFixed(2));
const star = "M0 -1 Q.08 -.1 1 0 Q.08 .1 0 1 Q-.08 .1 -1 0 Q-.08 -.1 0 -1Z";
const sparkle = (x, y, s, fill = "currentColor", rotation = 0) =>
  `<path d="${star}" transform="translate(${x} ${y}) rotate(${rotation}) scale(${s})" fill="${fill}"/>`;

export function ticket() {
  const randomFloat = random(56);
  const ink = "#271630";
  const outline =
    "M27 4H466a18 18 0 0 0 36 0H613q23 0 23 23v110a23 23 0 0 0 0 46v110q0 23 -23 23H502a18 18 0 0 0 -36 0H27Q4 316 4 293V183a23 23 0 0 0 0 -46V27Q4 4 27 4Z";
  const code = sequence(86, (i) => {
    const x = i * 2.39;
    if (i % 3 === 1 && randomFloat() < 0.45) return "";
    return `<path d="M${n(x)} 0v66" stroke-width="${n(0.8 + randomFloat() * 2.2)}"/>`;
  });
  const waves = sequence(
    56,
    (i) =>
      `<path d="M-25 ${20 + i * 6} Q135 ${297 - i * 3} 276 ${54 + i * 5} T560 ${210 - i * 3} T755 242"/>`,
  );
  const rosette = sequence(48, (i) => `<ellipse rx="31" ry="65" transform="rotate(${i * 3.75})"/>`);
  const pinholes = sequence(
    26,
    (i) => `<circle cx="484" cy="${35 + i * 10}" r="2.25" fill="black"/>`,
  );
  const tear = sequence(
    26,
    (i) =>
      `<circle cx="484" cy="${35 + i * 10}" r="2.75" fill="none" stroke="#ffefbf" stroke-width=".8"/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320" font-family="Arial, Helvetica, sans-serif" color="${ink}" fill="${ink}">
 <defs>
  <linearGradient id="foil" x1="0" y1="0" x2=".98" y2=".9">
   <stop stop-color="#ffb95f"/><stop offset=".23" stop-color="#ffeab4"/>
   <stop offset=".47" stop-color="#ffca77"/><stop offset=".78" stop-color="#ffb04a"/><stop offset="1" stop-color="#ffe397"/>
  </linearGradient>
  <linearGradient id="shine" x1="0" y1=".25" x2=".88" y2=".35">
    <stop stop-color="#fff5bd" stop-opacity="0"/><stop offset=".66" stop-color="#fff8d6" stop-opacity=".05"/><stop offset=".88" stop-color="#fff6d8" stop-opacity=".38"/><stop offset=".97" stop-color="#ffefc0" stop-opacity=".11"/>
  </linearGradient>
  <mask id="cut"><path fill="#fff" d="${outline}"/>${pinholes}</mask>
  <filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".7" numOctaves="3" stitchTiles="stitch"/></filter>
 </defs>
 <g mask="url(#cut)">
  <rect width="640" height="320" fill="url(#foil)"/>
  <rect width="640" height="320" fill="url(#shine)"/>
  <g fill="none" stroke="#a55519" opacity=".33" stroke-width=".58">${waves}</g>
  <path fill="none" stroke="#fff7c7" stroke-width="4" d="${outline}"/>
  <path fill="none" stroke="currentColor" opacity=".66" stroke-width="1.7" d="M40 18H456Q464 34 484 34T512 18H609Q622 18 622 31V126Q584 158 622 194V289Q622 302 609 302H512Q503 286 484 286T456 302H31Q18 302 18 289V194Q56 158 18 126V31Q18 18 31 18Z"/>
  <path stroke="currentColor" stroke-width="1.3" d="M46 78H451 M46 248H451" opacity=".6"/>
  ${tear}
  <g font-size="17.8" font-weight="700" letter-spacing="2.2">
    ${sparkle(60, 50, 15)}
    <text x="87" y="57">NEW YEAR’S GIVEAWAY</text>
    ${sparkle(435, 50, 15)}
  </g>
  <g font-weight="800" letter-spacing="-8">
    <text x="47" y="187" font-size="126" textLength="266" lengthAdjust="spacingAndGlyphs">$200</text>
  </g>
  <text x="55" y="230" font-size="28" font-weight="700" letter-spacing="-.7">ChatGPT Pro</text>
  <g transform="translate(392 163)">
    <g fill="none" stroke="currentColor" opacity=".7" stroke-width=".65">${rosette}</g>
    <circle r="44" fill="#ffcc79" stroke="currentColor" stroke-width="1.4"/>
    <circle r="38" fill="${ink}"/>
    ${sparkle(-3, 3, 28, "#ffd78b")}
    ${sparkle(15, -15, 8, "#ffd78b")}
  </g>
  <g font-family="monospace" font-size="16" letter-spacing="1.4" font-weight="700">
   <text x="48" y="281">INFRAWRENCH</text>
   <text x="189" y="281" font-family="Arial" font-size="20">×</text>
   <text x="218" y="281">OMBUD</text>
   <text x="446" y="281" text-anchor="end">ADMIT ONE</text>
  </g>
  <g transform="translate(575 57) rotate(90)" stroke="currentColor">${code}</g>
  <text transform="translate(603 160) rotate(90)" text-anchor="middle" font-family="monospace" font-weight="700" font-size="14" letter-spacing="3.5">NY • 2026 • 001</text>
  <rect width="640" height="320" opacity=".205" filter="url(#grain)" style="mix-blend-mode:multiply"/>
 </g>
 </svg>`;
}

export function fireworks() {
  const r = random(412);
  function burst(cx, cy, size, count, colors) {
    return `<g transform="translate(${cx} ${cy})">${sequence(count, (i) => {
      const a = (2 * pi * (i + r() * 0.82)) / count;
      const length = (0.52 + r() * 0.55) * size;
      const start = length * (r() * 0.28 + 0.07);
      const x = (t) => n(t * Math.cos(a));
      const y = (t) => n(t * Math.sin(a) + t * t * 0.00078);
      const color = colors[i % colors.length];
      const width = n(0.72 + r() * 1.95);
      const point = () =>
        `<circle fill="${color}" cx="${x(length)}" cy="${y(length)}" r="${n(0.55 + r() * 2.25)}"/>`;
      const arc = `<path fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" opacity="${n(0.4 + r() * 0.55)}" stroke-dasharray="${r() < 0.32 ? "1 8" : n(length * 0.41) + " 6 3 10 6 4 5 13"}" d="M${x(start)} ${y(start)} Q${x((start + length) * 0.5)} ${n(Math.sin(a) * (start + length) * 0.5)} ${x(length)} ${y(length)}"/>`;
      return arc + point();
    })}</g>`;
  }
  const palette = ["#f9bc6b", "#fbdf98", "#e7adff", "#cd81ff", "#fb8bba", "#fef5e7"];
  const confetti = sequence(55, (i) => {
    const a = i * 2.3999632;
    const rad = 230 + r() * 130;
    const x = n(439 + rad * 1.08 * Math.cos(a));
    const y = n(342 + rad * 0.86 * Math.sin(a));
    const c = palette[i % 6];
    if (i % 3 === 0) return sparkle(x, y, n(r() * 14 + 5), c, n(r() * 36 - 18));
    return `<path d="M0 0 q4 4 0 13 l5 1 q5 -7 1 -13Z" fill="${c}" transform="translate(${x} ${y}) rotate(${n(r() * 360)}) scale(${n(0.45 + r() * 0.92)})"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 886 700">
 ${burst(595, 175, 172, 72, ["#ddc0ff", "#a066ff", "#764ae4", "#f8d8ff", "#c37cff"])}
 ${burst(222, 467, 143, 57, ["#ffc65a", "#e6639e", "#ff9354", "#ffd49f"])}
 ${burst(708, 457, 98, 37, ["#efa2ec", "#d277db", "#905fff"])}
 ${sequence(236, (i) => `<circle cx="${n(32 + r() * 815)}" cy="${n(r() * 700)}" r="${n(0.36 + r() * 1.52)}" opacity="${n(0.15 + r() * 0.66)}" fill="${palette[i % 6]}"/>`)}
 ${confetti}
 ${sparkle(265, 118, 25, "#ffc779", 10)}
 ${sparkle(786, 360, 20, "#ffde94", -16)}
 ${sparkle(536, 534, 24, "#d7a6ff", 7)}
 </svg>`;
}
