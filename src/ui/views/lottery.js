// Placeholder — filled in by a later task.
import { html, setHTML } from '../dom.js';
export async function render(el, ctx) {
  setHTML(el, html`<div class="page-head"><h1>lottery</h1><div class="sub">${(ctx.params || []).join('/') || 'start'}</div></div>`);
}
