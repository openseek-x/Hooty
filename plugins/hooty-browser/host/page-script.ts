// Only the host can evaluate these fixed operations. They run in an isolated world, not the site's JS realm.
// Do not expose credential controls in element values, names, or screenshots. A hidden field is never actionable.
export const SENSITIVE = `input[type="password" i],input[type="file" i],input[autocomplete~="one-time-code" i],input[autocomplete*="password" i],input[autocomplete*="cc-" i]`;
export const SENSITIVE_DOCUMENT = `JSON.stringify(Array.from(document.querySelectorAll('${SENSITIVE}')).some(el => el.type !== "file" && el.getClientRects().length))`;

/** Returns the page's title, URL and origin as JSON. */
export const META_EXPRESSION = `JSON.stringify({
  title: document.title || "",
  url: location.href,
  origin: location.origin === "null" ? "" : location.origin
})`;

// 只处理个人、命名环境里普通左键的默认导航。交给 Chromium 完成跳转，保留来源策略、下载和历史。
// 页面可能多次读取元数据，每个文档在独立世界中只注册一次。点击默认动作结束后恢复原属性。
export const PERSONAL_PAGE = `(() => {
 if (!globalThis.__hootyLinks) {
  globalThis.__hootyLinks = true;
  window.addEventListener('click', event => {
   if(!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
   const link = event.composedPath().find(node => node instanceof HTMLAnchorElement);
   if(!link || link.hasAttribute('download') || !['http:', 'https:'].includes(link.protocol)) return;
   const target = link.getAttribute('target');
   if((target ?? document.querySelector('base[target]')?.target)?.toLowerCase() !== '_blank') return;
   link.target = '_self';
   setTimeout(() => {
    if(link.target !== '_self') return;
    if(target === null) link.removeAttribute('target');
    else link.target = target;
   }, 0);
  });
 }
 return ${META_EXPRESSION};
})()`;

/** Returns the page's visible text as JSON, without the element list. */
export const TEXT_EXPRESSION = `JSON.stringify({
  title: document.title || "",
  url: location.href,
  origin: location.origin === "null" ? "" : location.origin,
  text: document.body ? document.body.innerText.slice(0,200001) : ""
})`;

/** Returns the interactive elements and fills `globalThis.__hooty.refs`. */
export const ELEMENTS_EXPRESSION = `(() => {
  const state = globalThis.__hooty ??= {refs:new Map(), ids:new WeakMap(), next:1};
  const refs = state.refs;
  refs.clear();
  const selector = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="menuitem"],[role="tab"],[contenteditable="true"]';
  const nodes = Array.from(document.querySelectorAll(selector));
  const elements = [];

  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") continue;
    if (elements.length >= 500) break;
    if (el.matches('${SENSITIVE},input[type="hidden" i]')) continue;
    if (!state.ids.has(el)) state.ids.set(el, String(state.next++));
    const ref = state.ids.get(el);
    refs.set(ref, el);
    const tag = el.tagName.toLowerCase();
    const type = tag === "input" && typeof el.type === "string" ? el.type.toLowerCase() : "";
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : tag === "select" ? "combobox" : tag === "textarea" ? "textbox" : tag === "input" ? (type === "checkbox" ? "checkbox" : type === "radio" ? "radio" : type === "submit" || type === "button" ? "button" : "textbox") : el.isContentEditable ? "textbox" : "");
    const rawName = el.getAttribute("aria-label") || el.innerText || (typeof el.value === "string" ? el.value : "") || el.getAttribute("title") || el.getAttribute("placeholder") || "";
    const name = String(rawName).replace(/\\s+/g, " ").trim().slice(0, 200);
    const value = "value" in el && typeof el.value === "string" ? el.value.slice(0, 200) : undefined;
    const checked = "checked" in el && typeof el.checked === "boolean" ? el.checked : undefined;
    const disabled = "disabled" in el && el.disabled === true;
    const href = tag === "a" && typeof el.href === "string" && /^https?:/.test(el.href) ? el.href.slice(0,2048) : undefined;
    elements.push({
      ref, tag, role, name, disabled,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      ...(value === undefined ? {} : { value }),
      ...(checked === undefined ? {} : { checked }),
      ...(href === undefined ? {} : { href })
    });
  }
  return JSON.stringify({ elements });
})()`;

/** Clicks the element by its ref through real mouse coordinates; answers `{x, y}` or `null`. */
export function clickExpression(ref: string): string {
	return `(() => {
  const el = globalThis.__hooty && globalThis.__hooty.refs && globalThis.__hooty.refs.get(${JSON.stringify(ref)});
  if (!el?.isConnected || el.disabled) return JSON.stringify(null);
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  if (!el.contains(document.elementFromPoint(x,y))) return JSON.stringify(null);
  return JSON.stringify({x,y,rect:{x:r.x,y:r.y,width:r.width,height:r.height}});
})()`;
}

/** Fills an input, textarea or contenteditable and fires input/change. */
export function fillExpression(ref: string, text: string): string {
	return `(() => {
  const el = globalThis.__hooty && globalThis.__hooty.refs && globalThis.__hooty.refs.get(${JSON.stringify(ref)});
  if (!el?.isConnected || el.disabled || el.readOnly || el.matches('${SENSITIVE}')) return JSON.stringify("missing");
  el.focus();
  if (el.isContentEditable) {
    el.innerText = ${JSON.stringify(text)};
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(text)} }));
  } else if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button','submit','reset','image','hidden','checkbox','radio'].includes(el.type))) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value") && Object.getOwnPropertyDescriptor(proto, "value").set;
    if (setter) setter.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else return JSON.stringify("missing");
  return JSON.stringify("ok");
})()`;
}

/** Selects an option of a select element and fires input/change. */
export function selectExpression(ref: string, value: string): string {
	return `(() => {
  const el = globalThis.__hooty && globalThis.__hooty.refs && globalThis.__hooty.refs.get(${JSON.stringify(ref)});
  if (!el?.isConnected || el.disabled || !(el instanceof HTMLSelectElement)) return JSON.stringify("missing");
  el.focus();
  el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return JSON.stringify("ok");
})()`;
}

/** Sets a checkbox or radio to `checked` and fires input/change. */
export function checkExpression(ref: string, checked: boolean): string {
	return `(() => {
  const el = globalThis.__hooty && globalThis.__hooty.refs && globalThis.__hooty.refs.get(${JSON.stringify(ref)});
  if (!el?.isConnected || el.disabled || !["checkbox","radio"].includes(el.type)) return JSON.stringify("missing");
  if (el.checked !== ${checked ? "true" : "false"}) el.click();
  return JSON.stringify("ok");
})()`;
}

/** Scrolls the page by `dx`, `dy`. */
export function scrollExpression(dx: number, dy: number): string {
	return `(() => { window.scrollBy(${Math.trunc(dx)}, ${Math.trunc(dy)}); return JSON.stringify("ok"); })()`;
}
