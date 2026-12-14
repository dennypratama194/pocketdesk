const QuillColor = {
  formats(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const max = Math.max(r, g, b) / 255;
    const min = Math.min(r, g, b) / 255;
    const d = max - min;
    const l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    let h = 0;
    if (d) {
      const [rr, gg, bb] = [r / 255, g / 255, b / 255];
      if (max === rr) h = (gg - bb) / d;
      else if (max === gg) h = (bb - rr) / d + 2;
      else h = (rr - gg) / d + 4;
    }
    const hue = (Math.round(h * 60) + 360) % 360;
    return [hex, `rgb(${r}, ${g}, ${b})`, `hsl(${hue}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`];
  },
};

if (typeof module !== "undefined") module.exports = QuillColor;
