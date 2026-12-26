// Fixed isolated-world operation. No markup injection, selection changes or synthetic key events. Combine adjacent
// inline text (a word may be split by emphasis); don't search hidden controls, embedded documents or field values.
export function findExpression(query: string, index: number): string {
	const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return `(() => {
  const query = ${JSON.stringify(literal)};
  const requested = ${JSON.stringify(index)};
  const empty = JSON.stringify({index:0,total:0,truncated:false});
  const sheet = globalThis.__hootyFindSheet;
  if (sheet) {
    CSS.highlights.delete('hooty-match');
    CSS.highlights.delete('hooty-current');
    if (!query) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet);
      delete globalThis.__hootyFindSheet;
    }
  }
  if (!query || !document.body) return empty;
  const matches = [];
  const pattern = new RegExp(query,"giu");
  let text = '', spans = [], truncated = false, nodes = 0, budget = 500000, block;
  function flush() {
    let pos = 0;
    for (const match of text.matchAll(pattern)) {
      if (matches.length === 500) { truncated=true; break; }
      const end = match.index + match[0].length;
      while (spans[pos].end <= match.index) pos++;
      const range = new Range();
      range.setStart(spans[pos].node,match.index - spans[pos].start);
      while (spans[pos].end < end) pos++;
      range.setEnd(spans[pos].node,end - spans[pos].start);
      if (range.getClientRects().length) matches.push(range);
    }
    spans = []; text = '';
  }
  const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);
  for(let node=walker.nextNode();node;node=walker.nextNode()) {
    if (++nodes > 30000 || budget <= 0 || truncated) {truncated=true;break;}
    if(node.nodeType === Node.ELEMENT_NODE) {if (node.tagName === 'BR') flush(); continue;}
    const parent=node.parentElement;
    if (!parent || !node.length || parent.closest('script,style,noscript,iframe,textarea,select,input,[hidden]') || parent.isContentEditable) continue;
    if (!parent.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
    let root=parent;
    while(root.parentElement && /^(inline|contents)$/.test(getComputedStyle(root).display)) root = root.parentElement;
    if (root !== block) {flush();block=root;}
    const value=node.data.slice(0,budget);
    if (value.length < node.length) truncated=true;
    budget -= value.length;
    spans.push({node,start:text.length,end:text.length+value.length});text+=value;
  }
  flush();
  const total=matches.length;
  if (!total) return JSON.stringify({index:0,total,truncated});
  const index=((requested % total) + total) % total;
  const active=matches[index];
  if (!sheet) {
    const style=new CSSStyleSheet();
    style.replaceSync('::highlight(hooty-match){background:#ffe278;color:#17130a}::highlight(hooty-current){background:#ff932f;color:#191208}');
    document.adoptedStyleSheets=[...document.adoptedStyleSheets,style];
    globalThis.__hootyFindSheet=style;
  }
  CSS.highlights.set('hooty-match',new Highlight(...matches));
  const current=new Highlight(active);current.priority=1;
  CSS.highlights.set('hooty-current',current);
  const box=active.getBoundingClientRect();
  if(box.top<0 || box.bottom>innerHeight || box.left<0 || box.right>innerWidth) {
    active.startContainer.parentElement.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const rect=active.getBoundingClientRect();
    window.scrollBy({top:rect.top-innerHeight/2,behavior:'instant'});
  }
  return JSON.stringify({index,total,truncated});
 })()`;
}
