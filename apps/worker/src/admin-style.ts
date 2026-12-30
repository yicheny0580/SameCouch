export const adminStyles = `
:root {
  --ink: #172e39;
  --muted: #556c78;
  --paper: #fff;
  --subtle: #eef7f9;
  --line: #dce9ee;
  --edge: #7b909b;
  --accent: #007995;
  --on: #fff;
  --ok: #137354;
  --warning: #935218;
  --danger: #a62937;
  font: 400 14px/1.45 system-ui, sans-serif;
  color: var(--ink);
  background: var(--paper);
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --ink: #e8f5fa;
    --muted: #a6c0cc;
    --paper: #111f28;
    --subtle: #1b323e;
    --line: #293f4c;
    --edge: #6c8793;
    --accent: #68d8ec;
    --on: #062b38;
    --ok: #6edfb2;
    --warning: #ffbe84;
    --danger: #ff929c;
  }
}
* { box-sizing: border-box; min-width: 0 }
body { margin: auto; max-width: 968px; padding: 0 24px 64px; overflow-wrap: anywhere }
header, header strong, form, .edit, .actions, .remove div {
  display: flex;
  align-items: center;
  gap: 12px;
}
header {
  border-bottom: 1px solid var(--line);
  height: 68px;
  justify-content: space-between;
}
header strong { font-weight: 650; letter-spacing: -.03em; font-size: 16px; gap: 8px }
a, .quiet, .manage { color: var(--accent); text-decoration: none }
a:hover, .quiet:hover { text-decoration: underline }
h1, main > details > summary { font-weight: 620; letter-spacing: -.025em }
h1 { font-size: 27px; margin: 32px 0 18px }
p, ol { padding: 0; margin: 0; list-style: none }
[role=alert], [role=status] { margin-bottom: 18px; font-weight: 550 }
[role=status] { color: var(--ok) }
[role=alert], .remove summary { color: var(--danger) }
section, .invite, .review { margin-bottom: 24px }
form, .edit { align-items: end }
label { display: block; font-weight: 530; font-size: 13px }
label span, main > details > summary span { color: var(--muted); font-weight: 400 }
input, button {
  display: block;
  background: var(--paper);
  color: var(--ink);
  border: 1px solid var(--edge);
  border-radius: 7px;
  padding: 0 12px;
  height: 38px;
  font: 400 14px/1.3 system-ui, sans-serif;
}
input:not([type=hidden]) { margin-top: 6px; width: 100% }
input[type=date] { min-width: 166px }
input[type=hidden] { display: none }
button, summary { cursor: pointer; font-weight: 550 }
button:hover { border-color: currentColor }
.quiet { border: 0; background: transparent; padding: 0 5px }
.primary { color: var(--on); background: var(--accent); border-color: transparent }
.primary:hover, .remove button:hover { filter: brightness(.94); border-color: transparent }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
.invite form { display: grid; grid-template-columns: 1fr minmax(175px,25%) minmax(max-content,16%) }
.invite p, .review p { color: var(--muted); margin-top: 6px; font-size: 13px }
.review form, .review label { margin-top: 12px }
.review input { user-select: all; font-family: ui-monospace, monospace }
.reviewer-hint { align-self: center; color: var(--muted); font-size: 13px }
.columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 100px 145px 138px 80px;
  align-items: center;
  gap: 10px;
  padding: 14px 0;
  color: var(--muted);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.label { position: absolute; height: 1px; width: 1px; overflow: hidden; clip-path: inset(50%) }
.headings { font-size: 13px; padding-block: 10px; border-bottom: 1px solid var(--line) }
.member, .owner { border-bottom: 1px solid var(--line) }
.email { color: var(--ink); font-weight: 550 }
.email span { color: var(--muted); margin-left: 8px; font-size: 13px; font-weight: 400 }
.active { color: var(--ok) }
.expired { color: var(--warning) }
.manage { justify-self: end; font-weight: 550 }
.manage::after {
  content: "";
  display: inline-block;
  height: 6px;
  width: 6px;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
  margin: 0 2px 3px 9px;
}
.member[open] .manage::after { transform: rotate(225deg); margin-bottom: 0 }
.member > summary::-webkit-details-marker { display: none }
.member > summary:hover, .member[open] { background: var(--subtle); box-shadow: 8px 0 var(--subtle), -8px 0 var(--subtle) }
.controls { display: flex; flex-wrap: wrap; gap: 16px; padding: 0 0 18px; align-items: end }
.actions { flex-wrap: wrap; margin-left: auto; color: var(--muted) }
.edit { flex-wrap: wrap }
.remove { flex-basis: 100% }
.remove summary { width: fit-content; padding-block: 4px }
.remove div { flex-wrap: wrap; margin-top: 10px }
.remove button { background: var(--danger); color: var(--paper); border: 0 }
main > details > summary { font-size: 16px; padding-block: 5px }
.activity li {
  display: grid;
  grid-template-columns: 166px 175px 1fr;
  gap: 10px;
  border-bottom: 1px solid var(--line);
  padding: 10px 0;
}
.activity time { font-variant-numeric: tabular-nums; color: var(--muted) }
@media (max-width: 820px) {
  .columns { grid-template-columns: 1fr 86px 122px 122px 74px; font-size: 13px }
  .controls { display: grid }
  .actions { margin-left: 0 }
}
@media (max-width: 680px) {
  body { padding-inline: 16px }
  header { height: 58px }
  h1 { font-size: 24px; margin: 22px 0 14px }
  input { font-size: 16px }
  .invite form { grid-template-columns: 1fr auto }
  .invite label:first-of-type { grid-column: 1 / -1 }
  .headings { display: none }
  section[aria-label] { border-top: 1px solid var(--line) }
  .columns { grid-template-columns: 1fr auto; gap: 4px 10px }
  .email { font-size: 14px; grid-column-end: -1 }
  .manage { grid-column: 2; grid-row: 2 / 5; padding-block: 10px }
  .columns > span:not(.manage) { grid-column-start: 1 }
  .label { position: static; width: auto; height: auto; clip-path: none }
  .activity li { grid-template-columns: 1fr auto; gap: 4px; font-size: 13px }
  .activity time { grid-column: 2; grid-row: 1 }
  .activity bdi { grid-column: 1 / -1 }
}
@media (max-width: 390px) {
  .edit form { flex-wrap: wrap }
}
@media (max-width: 340px) {
  .invite form { grid-template-columns: 1fr }
  .actions > span { flex-basis: 100% }
}
`
