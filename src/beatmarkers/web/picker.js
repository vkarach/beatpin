// Firefox cannot style a native dropdown, so mouse and keyboard get this list; touch keeps the system picker.
const touch = matchMedia("(pointer: coarse)");
const menu = document.createElement("div");
menu.className = "pop menu";
menu.popover = "manual";
menu.setAttribute("role", "listbox");
document.body.append(menu);

let owner = null;
let typed = "", typedAt = 0;

const isOpen = () => menu.matches(":popover-open");
const items = () => [...menu.children];

function close() {
  menu.hidePopover();
  owner.focus();
}

function choose(value) {
  const changed = owner.value !== value;
  owner.value = value;
  close();
  if (!changed) return;
  owner.dispatchEvent(new Event("input", { bubbles: true }));
  owner.dispatchEvent(new Event("change", { bubbles: true }));
}

function open(select) {
  owner = select;
  menu.setAttribute("aria-label", select.getAttribute("aria-label") || select.labels[0]?.firstChild.textContent.trim() || "");
  menu.replaceChildren(...[...select.options].map((o) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", o.selected);
    b.tabIndex = -1;
    b.value = o.value;
    if (o.dataset.swatch) {
      const dot = document.createElement("i");
      dot.style.background = o.dataset.swatch;
      b.append(dot);
    }
    b.append(o.text);
    return b;
  }));
  menu.showPopover();
  const r = select.getBoundingClientRect();
  const below = innerHeight - r.bottom - 12, above = r.top - 12;
  const up = below < Math.min(menu.scrollHeight, 220) && above > below;
  menu.style.minWidth = r.width + "px";
  menu.style.maxHeight = (up ? above : below) + "px";
  menu.classList.toggle("scrolls", menu.scrollHeight > menu.clientHeight);
  menu.style.left = Math.min(r.left, innerWidth - menu.offsetWidth - 8) + "px";
  menu.style.top = up ? "auto" : r.bottom + 4 + "px";
  menu.style.bottom = up ? innerHeight - r.top + 4 + "px" : "auto";
  (items().find((b) => b.value === select.value) ?? items()[0]).focus();
}

menu.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) choose(b.value);
});
menu.addEventListener("pointermove", (e) => e.target.closest("button")?.focus({ preventScroll: true }));
menu.addEventListener("pointerleave", () => items().find((x) => x.value === owner.value)?.focus({ preventScroll: true }));
menu.addEventListener("keydown", (e) => {
  e.stopPropagation();
  const list = items(), at = list.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
  if (to !== undefined) {
    e.preventDefault();
    list[Math.max(0, Math.min(list.length - 1, to))].focus();
  } else if (e.key === "Tab" || e.key === "Escape") {
    e.preventDefault();
    close();
  } else if (e.key.length === 1 && e.key !== " ") {
    typed = e.timeStamp - typedAt < 700 ? typed + e.key.toLowerCase() : e.key.toLowerCase();
    typedAt = e.timeStamp;
    list.find((b) => b.textContent.toLowerCase().startsWith(typed))?.focus();
  }
});
addEventListener("resize", () => { if (isOpen()) close(); });
addEventListener("pointerdown", (e) => {
  if (isOpen() && !menu.contains(e.target) && e.target !== owner) menu.hidePopover();
}, true);

export function usePicker(select) {
  select.setAttribute("aria-haspopup", "listbox");
  select.addEventListener("mousedown", (e) => {
    if (touch.matches || e.button !== 0) return;
    e.preventDefault();
    select.focus();
  });
  select.addEventListener("click", () => {
    if (touch.matches) return;
    if (isOpen() && owner === select) close();
    else open(select);
  });
  select.addEventListener("keydown", (e) => {
    const opens = e.key === "Enter" || e.key === " " || e.key === "F4" || (e.altKey && e.key === "ArrowDown");
    if (!opens) return;
    e.preventDefault();
    e.stopPropagation();
    open(select);
  });
}
