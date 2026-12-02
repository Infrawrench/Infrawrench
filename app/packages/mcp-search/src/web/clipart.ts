// Hand-drawn clip art, as inline SVG: a waving wrench, a smiling beige
// computer, an UNDER CONSTRUCTION barrier, a spinning globe and the blinking
// NEW! starburst every page in 1998 had. All of it is ours and all of it is
// decoration (aria-hidden), apart from the NEW badge, which says "New".

import { unsafeRaw } from "./html";

export const wrenchBuddy =
  unsafeRaw(`<svg class="clip" width="90" height="120" viewBox="0 0 90 120" aria-hidden="true">
  <path d="M30 6 q-14 6 -12 22 q2 12 14 16 l0 58 q0 12 13 12 q13 0 13 -12 l0 -58 q12 -4 14 -16 q2 -16 -12 -22 l0 18 q0 6 -6 6 l-18 0 q-6 0 -6 -6z"
        fill="#c9ced6" stroke="#4a4f57" stroke-width="3" stroke-linejoin="round"/>
  <path d="M38 50 l0 50" stroke="#e9ecf0" stroke-width="3" stroke-linecap="round"/>
  <circle cx="38" cy="58" r="6" fill="#fff" stroke="#222" stroke-width="2"/><circle cx="39.5" cy="59" r="2.6" fill="#222"/>
  <circle cx="53" cy="58" r="6" fill="#fff" stroke="#222" stroke-width="2"/><circle cx="54.5" cy="59" r="2.6" fill="#222"/>
  <path d="M38 72 q7.5 7 15 0" stroke="#222" stroke-width="2.5" fill="none" stroke-linecap="round"/>
  <circle cx="34" cy="69" r="2.6" fill="#ff9aa8"/><circle cx="57" cy="69" r="2.6" fill="#ff9aa8"/>
  <path d="M32 82 q-12 2 -18 12" stroke="#4a4f57" stroke-width="3" fill="none" stroke-linecap="round"/>
  <g class="wave"><path d="M58 82 q12 -4 16 -16" stroke="#4a4f57" stroke-width="3" fill="none" stroke-linecap="round"/>
  <circle cx="75" cy="63" r="5" fill="#fff" stroke="#4a4f57" stroke-width="2.5"/></g>
</svg>`);

export const happyComputer =
  unsafeRaw(`<svg class="clip" width="104" height="100" viewBox="0 0 104 100" aria-hidden="true">
  <rect x="10" y="6" width="84" height="64" rx="6" fill="#e8dcc0" stroke="#7a6d50" stroke-width="3"/>
  <rect x="20" y="14" width="64" height="44" rx="4" fill="#1d4f2e" stroke="#555" stroke-width="2"/>
  <circle cx="40" cy="32" r="4" fill="#7dff9a"/><circle cx="64" cy="32" r="4" fill="#7dff9a"/>
  <path d="M38 44 q14 10 28 0" stroke="#7dff9a" stroke-width="3" fill="none" stroke-linecap="round"/>
  <rect x="72" y="61" width="12" height="4" fill="#3c3"/>
  <rect x="38" y="70" width="28" height="8" fill="#d8ccb0" stroke="#7a6d50" stroke-width="2"/>
  <rect x="6" y="80" width="92" height="16" rx="3" fill="#e8dcc0" stroke="#7a6d50" stroke-width="3"/>
  <path d="M14 86 h76 M14 91 h76" stroke="#b5a888" stroke-width="2" stroke-dasharray="5 2"/>
</svg>`);

export const underConstruction =
  unsafeRaw(`<svg class="clip" width="150" height="58" viewBox="0 0 150 58" aria-hidden="true">
  <defs><pattern id="stripes" width="16" height="16" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="8" height="16" fill="#111"/><rect x="8" width="8" height="16" fill="#ffd200"/></pattern></defs>
  <rect x="4" y="4" width="142" height="14" fill="url(#stripes)" stroke="#111" stroke-width="2"/>
  <rect x="4" y="20" width="142" height="22" fill="#ffd200" stroke="#111" stroke-width="2"/>
  <text x="75" y="36" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-size="11" font-weight="bold" fill="#111" textLength="130" lengthAdjust="spacingAndGlyphs">UNDER CONSTRUCTION</text>
  <rect x="16" y="42" width="6" height="14" fill="#666"/><rect x="128" y="42" width="6" height="14" fill="#666"/>
</svg>`);

export const globe =
  unsafeRaw(`<svg class="clip spin-wrap" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
  <circle cx="20" cy="20" r="17" fill="#3d8bfd" stroke="#123" stroke-width="2"/>
  <g class="spin"><path d="M10 12 q6 -4 10 2 q-2 6 -8 6 q-4 -2 -2 -8z M22 22 q6 -2 8 4 q-4 6 -8 4 q-2 -4 0 -8z" fill="#4c4"/></g>
  <ellipse cx="20" cy="20" rx="8" ry="17" fill="none" stroke="#123" stroke-width="1"/>
  <path d="M3 20 h34" stroke="#123" stroke-width="1"/>
</svg>`);

/** The 90s NEW! starburst, blinking (unless the visitor asks for less motion). */
export const newBadge =
  unsafeRaw(`<svg class="new" width="42" height="26" viewBox="0 0 42 26" role="img" aria-label="New">
  <polygon points="21,0 25,6 33,2 31,9 41,10 34,15 40,21 31,20 30,26 23,21 16,26 15,19 6,22 9,15 1,11 10,9 8,2 17,6"
    class="burst"/>
  <text x="21" y="17" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-size="9" font-weight="bold" class="word">NEW!</text>
</svg>`);

export const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<circle cx="13" cy="13" r="9" fill="#fff" stroke="#1a3cc8" stroke-width="4"/>
<path d="M20 20 l9 9" stroke="#c81a1a" stroke-width="5" stroke-linecap="round"/></svg>`;

/** Status lamp: green (answering), amber (sign-in required), red (not answering). */
export function lamp(state: "up" | "auth" | "down") {
  const color = state === "up" ? "#22b14c" : state === "auth" ? "#f2a900" : "#d92020";
  return unsafeRaw(
    `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill="${color}" stroke="#333" stroke-width="1"/><circle cx="4.5" cy="4.5" r="1.5" fill="#fff" opacity=".7"/></svg>`,
  );
}
