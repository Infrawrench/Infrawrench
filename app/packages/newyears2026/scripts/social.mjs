// Regenerate the link preview with node scripts/social.mjs and librsvg.
import { execFileSync } from "node:child_process";
import { fireworks, ticket } from "./illustration.mjs";

const panel = (art, width, height) =>
  art.replace("<svg ", `<svg width="${width}" height="${height}" `);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs>
  <radialGradient id="sky" cx=".72" cy=".48" r=".64"><stop stop-color="#412861"/><stop offset="1" stop-color="#110d1c"/></radialGradient>
</defs>
<rect width="1200" height="630" fill="url(#sky)"/>
<g transform="translate(418 -5)">${panel(fireworks(), 830, 656)}</g>
<g transform="translate(604 240) rotate(-12) scale(.94)"><rect y="7" x="9" width="538" height="263" rx="18" fill="#a46132"/>${panel(ticket(), 555, 277.5)}</g>
<g font-family="Arial,Helvetica,sans-serif" font-weight="700" fill="#fff">
<text x="72" y="90" font-size="30" letter-spacing="-1">Infrawrench  <tspan fill="#c7adf8">×</tspan>  Ombud</text>
<text x="72" y="220" fill="#ffcc82" font-size="19" letter-spacing="3.7">NEW YEAR’S GIVEAWAY</text>
<text x="67" y="318" font-size="73" letter-spacing="-4">Win a month of</text>
<text x="67" y="400" font-size="78" letter-spacing="-4" fill="#ceb7ff">ChatGPT Pro<tspan fill="#ffcf83">.</tspan></text>
<text x="72" y="536" font-weight="400" font-size="26" fill="#e7def4">Enter by January 6, 2027</text>
</g></svg>`;
execFileSync("rsvg-convert", ["--output", "public/social.png"], { input: svg });
