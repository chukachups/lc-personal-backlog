(() => {
  "use strict";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function inline(parent, text) {
    const tokens = /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let end = 0;
    for (const match of text.matchAll(tokens)) {
      parent.append(text.slice(end, match.index));
      if (match[5]) {
        const link = el("a", "", match[4]);
        link.href = match[5];
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        parent.append(link);
      } else {
        parent.append(el(match[1] ? "strong" : match[2] ? "em" : "code", "", match[1] || match[2] || match[3]));
      }
      end = match.index + match[0].length;
    }
    parent.append(text.slice(end));
  }

  const listLine = /^(\s*)([-*]|\d+\.)\s+(.+)$/;
  const tableDivider = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
  const cells = line => line.trim().replace(/^\||\|$/g, "").split("|").map(value => value.trim());

  function renderList(lines, start, parent) {
    const first = listLine.exec(lines[start]);
    const ordered = /^\d/.test(first[2]);
    const depth = first[1].length;
    const list = el(ordered ? "ol" : "ul");
    if (ordered) list.start = Number.parseInt(first[2], 10);
    parent.append(list);
    let i = start;
    let item;
    while (i < lines.length) {
      const match = listLine.exec(lines[i]);
      if (!match || match[1].length < depth) break;
      if (match[1].length > depth && item && depth < 24) {
        i = renderList(lines, i, item);
      } else {
        if (ordered !== /^\d/.test(match[2])) break;
        item = el("li");
        inline(item, match[3]);
        list.append(item);
        i++;
      }
    }
    return i;
  }

  function renderMarkdown(text) {
    const content = el("div", "markdown");
    const lines = text.split(/\r?\n/);
    let i = 0;
    let paragraph;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        paragraph = null;
        i++;
        continue;
      }
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      if (heading) {
        const node = el("h4");
        inline(node, heading[1]);
        content.append(node);
      } else if (line.includes("|") && tableDivider.test(lines[i + 1] || "")) {
        const table = el("table");
        const head = table.createTHead().insertRow();
        for (const cell of cells(line)) {
          const node = el("th");
          node.scope = "col";
          inline(node, cell);
          head.append(node);
        }
        const body = table.createTBody();
        i += 2;
        while (i < lines.length && lines[i].includes("|")) {
          const row = body.insertRow();
          for (const cell of cells(lines[i])) inline(row.insertCell(), cell);
          i++;
        }
        content.append(table);
        paragraph = null;
        continue;
      } else if (listLine.test(line)) {
        i = renderList(lines, i, content);
        paragraph = null;
        continue;
      } else {
        if (!paragraph) {
          paragraph = el("p");
          content.append(paragraph);
        } else paragraph.append(el("br"));
        inline(paragraph, line);
        i++;
        continue;
      }
      paragraph = null;
      i++;
    }
    return content;
  }

  function formatSelection(area, before, after, placeholder) {
    const {selectionStart: start, selectionEnd: end, value} = area;
    const selected = value.slice(start, end) || placeholder;
    const prefix = before.startsWith("\n") && (start === 0 || value[start - 1] === "\n") ? before.slice(1) : before;
    area.focus();
    // insertText keeps the native undo stack where supported.
    if (!document.execCommand("insertText", false, prefix + selected + after)) {
      area.setRangeText(prefix + selected + after, start, end, "end");
      area.dispatchEvent(new Event("input", {bubbles: true}));
    }
    if (start === end) area.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
  }

  globalThis.PersonalJournal = {el, renderMarkdown, formatSelection};
})();
