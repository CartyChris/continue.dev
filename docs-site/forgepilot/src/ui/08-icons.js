/* Line icons, drawn on a 24 by 24 grid. One path each. */
const iconPaths = {
  send: "M12 20V5M5.5 11.5 12 5l6.5 6.5",
  stop: "M7 7h10v10H7z",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  menu: "M4 7h16M4 12h16M4 17h16",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  apply: "M12 3v11M7.5 9.5 12 14l4.5-4.5M4 20h16",
  insert: "M4 5h16M4 19h16M4 12h9M16.5 9l-3 3 3 3",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  refresh:
    "M20 5v5h-5M4 19v-5h5M19 10a7.5 7.5 0 0 0-13-3M5 14a7.5 7.5 0 0 0 13 3",
  undo: "M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11H9",
  play: "M7 4.5v15l12-7.5z",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  file: "M6 3h8l4 4v14H6zM14 3v5h4",
  folder: "M3 6h6l2 2.5h10V19H3z",
  search: "M4 10.5a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M15.5 15.5 21 21",
  image: "M3 5h18v14H3zM7 10h.01M3 17l5.5-5 4 3.5L16 12l5 5",
  mic: "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21",
  share: "M12 15V3.5M8 7l4-3.5L16 7M7 11H5v10h14V11h-2",
  download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M4 17v3h16v-3",
  upload: "M12 15V4M7.5 8.5 12 4l4.5 4.5M4 17v3h16v-3",
  pin: "M9 4h6l-1 6 3.5 4h-11L10 10zM12 14v6.5",
  check: "M5 12.5 10 17.5 19.5 7",
  chevron: "M9 5.5 15.5 12 9 18.5",
  branch:
    "M7 8v8M5 5.5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M5 18.5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 5.5a2 2 0 1 0 4 0 2 2 0 1 0-4 0M17 8c0 5-4 5-9.5 8",
  gear: "M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0M5.5 12a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1",
  lock: "M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3",
};
/** icon("send") is a 20px picture in the colour of the text around it. */
function icon(name) {
  if (!Object.hasOwn(iconPaths, name)) throw new Error(`No icon "${name}"`);
  const part = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes))
      node.setAttribute(key, value);
    return node;
  };
  const svg = part("svg", {
    class: "icon",
    viewBox: "0 0 24 24",
    width: "20",
    height: "20",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.append(part("path", { d: iconPaths[name] }));
  return svg;
}
