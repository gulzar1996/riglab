// Minimum edit cost, favoring more stationary letters when costs tie.
export function align(from: string, to: string) {
  const edit = Math.max(from.length, to.length) + 1;
  const cost = Array.from({ length: from.length + 1 }, (_, i) => [i * edit]);
  for (let j = 1; j <= to.length; j++) cost[0][j] = j * edit;
  for (let i = 1; i <= from.length; i++) {
    for (let j = 1; j <= to.length; j++) {
      cost[i][j] =
        from[i - 1] === to[j - 1]
          ? cost[i - 1][j - 1] - 1
          : edit + Math.min(cost[i - 1][j - 1], cost[i - 1][j], cost[i][j - 1]);
    }
  }
  const pairs: [string, string][] = [];
  let i = from.length,
    j = to.length;
  while (i || j) {
    const best = cost[i][j];
    if (
      i &&
      j &&
      (from[i - 1] === to[j - 1] || best === cost[i - 1][j - 1] + edit)
    )
      pairs.push([from[--i], to[--j]]);
    else if (i && best === cost[i - 1][j] + edit) pairs.push([from[--i], ""]);
    else pairs.push(["", to[--j]]);
  }
  return pairs.reverse();
}

// Measure the real text so kerning and responsive font sizes match at both ends.
function measure(title: HTMLElement) {
  const rect = title.getBoundingClientRect();
  const range = document.createRange();
  const node = title.firstChild!;
  let offset = 0;
  const lines = title
    .textContent!.toUpperCase()
    .split("\n")
    .map((word) => {
      const x = Array.from(word, () => {
        range.setStart(node, offset++);
        range.setEnd(node, offset);
        return range.getBoundingClientRect().left - rect.left;
      });
      x.push(range.getBoundingClientRect().right - rect.left);
      offset++;
      return { word, x };
    });
  const style = getComputedStyle(title);
  return {
    rect,
    lines,
    size: parseFloat(style.fontSize),
    height: parseFloat(style.lineHeight),
  };
}

export function createTicker(title: HTMLElement) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let layer: HTMLElement | undefined;
  function finish() {
    layer?.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    layer?.remove();
    layer = undefined;
    title.style.opacity = "";
  }
  window.addEventListener("resize", finish);
  reduced.addEventListener("change", finish);

  return (label: string, long: boolean, animate: boolean) => {
    const text = label.replace(" ", "\n");
    if (title.textContent === text) return;
    finish();
    const before =
      animate && !reduced.matches && title.textContent && title.offsetWidth
        ? measure(title)
        : undefined;
    title.textContent = text;
    title.classList.toggle("long", long);
    if (!before) return;

    const after = measure(title);
    const overlay = document.createElement("div");
    overlay.className = "ticker" + (long ? " long" : "");
    overlay.setAttribute("aria-hidden", "true");
    layer = overlay;
    title.after(overlay);
    title.style.opacity = "0";
    const animations: Animation[] = [];
    const rows = Math.max(before.lines.length, after.lines.length);
    for (let row = 0; row < rows; row++) {
      const blank = { word: "", x: [after.rect.width / 2] };
      const a = before.lines[row] ?? blank,
        b = after.lines[row] ?? blank;
      const pairs = align(a.word, b.word);
      let i = 0,
        j = 0;
      pairs.forEach(([old, next], index) => {
        const cell = document.createElement("div");
        overlay.append(cell);
        const timing: KeyframeAnimationOptions = {
          duration: 450,
          easing: "cubic-bezier(.22,.65,.32,1)",
          fill: "both",
        };
        const size = before.size / after.size;
        const widthFrom = old ? a.x[i + 1] - a.x[i] : 0;
        const widthTo = next ? b.x[j + 1] - b.x[j] : 0;
        const position = (x: number, y: number, scale: number) =>
          `translate(${x}px, ${y}px) scaleY(${scale})`;
        animations.push(
          cell.animate(
            [
              {
                transform: position(
                  a.x[i],
                  before.rect.top - after.rect.top + before.height * row,
                  size,
                ),
              },
              { transform: position(b.x[j], after.height * row, 1) },
            ],
            timing,
          ),
        );
        if (old) i++;
        if (next) j++;

        // Both glyphs must fit the same moving column, even for I → W.
        const strip = document.createElement("div");
        cell.append(strip);
        function glyph(letter: string, width: number) {
          const line = document.createElement("div");
          line.className = "ticker-glyph";
          strip.append(line);
          if (!letter) return;
          line.textContent = letter;
          animations.push(
            line.animate(
              [
                { transform: `scaleX(${widthFrom / width})` },
                { transform: `scaleX(${widthTo / width})` },
              ],
              timing,
            ),
          );
        }
        glyph(old, widthFrom / size);
        if (old === next) return;
        glyph(next, widthTo);
        const delay = index * 6;
        animations.push(
          strip.animate(
            [{ transform: "translateY(0)" }, { transform: "translateY(-50%)" }],
            { ...timing, delay, duration: 450 - delay },
          ),
        );
      });
    }
    Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (layer === overlay) finish();
    });
  };
}
