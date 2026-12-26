// Each drawing is sized to stay legible next to a short event title.
const drawings = {
  dinner: `
    <path fill="#f8b59e" stroke="none" d="M5 33Q3 8 36 6T67 39 35 66 5 33"/>
    <g transform="rotate(-5 36 36)">
      <circle cx="36" cy="36" r="18.5" fill="#fff9ec"/>
      <circle cx="36" cy="36" r="13" stroke-width="1.6"/>
      <path d="M7 15v12q4 6 8 0V15m-4 0v42M63 57V16q-6 6-6 21l6 1"/>
      <path fill="#d4462f" stroke="none" d="M36 44C19 32 33 26 36 33c5-8 17 0 0 11Z"/>
    </g>`,
  coffee: `
    <path fill="#f7da84" stroke="none" d="M6 29Q11 3 40 6T65 41 27 65 6 29"/>
    <g transform="rotate(6 36 36)">
      <path d="M51 31c19-5 14 14-3 13M9 54q23 5 51 0"/>
      <path fill="#fff9ec" d="M12 27q22-1 40 0 0 25-19 25T12 27Z"/>
      <path d="M22 21c-6-6 5-8 1-14m9 13c-6-6 5-7 1-14m9 15c-6-6 5-7 1-12"/>
      <path fill="#d4462f" stroke="none" d="M32 44c-16-11-2-14 0-9 4-6 15-1 0 9Z"/>
    </g>`,
  walk: `
    <path fill="#d8e4bc" stroke="none" d="M4 39Q1 9 34 7T67 36 37 65 4 39"/>
    <path fill="#9fba83" d="M24 38C8 43 4 29 13 23c-1-16 20-19 23-4 12 2 9 20-3 18Z"/>
    <path d="M25 56l1-32m0 12-8-7m8 3 7-7M9 56q25 1 54-1"/>
    <g transform="rotate(-3 47 46)">
      <path fill="#fff9ec" d="M35 36h24v7H35Z"/>
      <path d="M39 43v12m16-12v12m-23-7h30"/>
    </g>
    <path d="m46 17 4 3 5-5m-3 11 3 2 5-4" stroke-width="2"/>
    <circle cx="13" cy="50" r="3" fill="#d4462f" stroke="none"/>`,
  museum: `
    <path fill="#bccff4" stroke="none" d="M6 34Q2 13 33 6T66 37 31 66 6 34"/>
    <g transform="rotate(-4 36 36)">
      <path fill="#fff9ec" d="m10 28 26-16 26 16Z"/>
      <circle cx="36" cy="22" r="3" fill="#d4462f" stroke="none"/>
      <path fill="#fff9ec" d="M16 32h6v18h-6Zm17 0h6v18h-6Zm17 0h6v18h-6Z"/>
      <path d="M13 32h46M13 51q22-1 46 0M9 56h54"/>
    </g>`,
  dessert: `
    <path fill="#f9c4b4" stroke="none" d="M5 32Q4 1 38 7T66 41 31 65 5 32"/>
    <g transform="rotate(5 36 36)">
      <path fill="#fff9ec" d="m12 37 34-15q10 3 13 13v16l-47 3Z"/>
      <path d="m12 37 47-2m-47 9 47-2M8 58q28 1 55-2"/>
      <path d="M39 21q-1-9 8-13"/>
      <circle cx="38" cy="23" r="6.5" fill="#d4462f"/>
    </g>`,
  drinks: `
    <path fill="#bccff4" stroke="none" d="M4 31Q7 5 39 6T66 43 32 66 4 31"/>
    <g transform="rotate(-6 36 36)">
      <circle cx="21" cy="22" r="10" fill="#f7da84"/>
      <path fill="#fff9ec" d="M18 23q16-1 36 0l-5 34H23Z"/>
      <path fill="#ed8061" stroke="none" d="M21 35q7-4 15 0t15-1l-3 22H24Z"/>
      <path d="m37 39 11-29 10 2"/>
      <path d="M29 40v.5m11 7v.5m-9 2v.5m13-10v.5" stroke="#fff9ec" stroke-width="3"/>
    </g>`,
  brunch: `
    <path fill="#f7da84" stroke="none" d="M5 39Q0 12 31 6T66 34 37 66 5 39"/>
    <g transform="rotate(10 36 36)">
      <path fill="#dda46b" d="M16 30C-2 13 32 8 36 14c13-8 36 4 20 16v25q-22 4-40 0Z"/>
      <path fill="#fff9ec" d="M21 37c3-4 1-14 12-15 8-1 7 6 14 8 11 5 3 19-8 18-13-1-25-1-18-11Z"/>
      <circle cx="36" cy="35" r="7.5" fill="#f9b837"/>
      <path d="m7 47-2 3m56-8 2-2m-1 10 3 1"/>
    </g>`
};

export function eventArt(type) {
  if (!Object.hasOwn(drawings, type)) return '';
  return `<svg class="event-art" viewBox="0 0 72 72" aria-hidden="true" fill="none"
    stroke="#202128" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round">${drawings[type]}</svg>`;
}
