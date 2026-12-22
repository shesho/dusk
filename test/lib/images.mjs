// Generated raster fixtures, so the repository carries no binary test data.
import { encode } from './png.mjs';
import { LOGOS } from '../fixtures/logos.mjs';

const clear = [0, 0, 0, 0];

// A photo-like picture: graded sky, a sun, a dark ridge and a white boat.
const photo = encode(240, 160, (x, y) => {
  const ridge = 105 + 18 * Math.sin(x / 23) + 7 * Math.sin(x / 7);
  if ((x - 180) ** 2 + (y - 45) ** 2 < 400) return [255, 244, 190, 255];
  if (x > 40 && x < 90 && y > 135 && y < 147) return [250, 250, 250, 255];
  if (y > ridge) return [30 + (y % 9), 52 + (x % 13), 40, 255];
  return [110 + Math.floor(y), 170 + Math.floor(y / 3), 235 - Math.floor(y / 2), 255];
});

const ring = (colour) => (x, y) => {
  const d = Math.hypot(x - 15.5, y - 15.5);
  return (d > 7 && d < 13) || (Math.abs(x - 15.5) < 2 && y > 9 && y < 22) ? colour : clear;
};

// Pictures that text is laid over.
const scene = (shade) => encode(160, 90, (x, y) => {
  const v = shade + ((x * 7 + y * 3) % 9);
  return [v, v, v, 255];
});

// A light, colourful window background.
const wall = (dim) => encode(320, 200, (x, y) => [130 + x / 4, 225 - y / 8, 225 + x / 12, 255].map((v, i) => (i < 3 ? Math.round(v * dim) : v)));

export const IMAGES = {
  ...LOGOS,
  'wall-light.png': wall(1),
  'wall-dark.png': wall(0.15),
  'icon-nv.png': encode(40, 40, (x, y) => ((x > 6 && x < 34 && y > 6 && y < 34) && !(x > 10 && x < 30 && y > 14 && y < 30) ? [68, 71, 70, 255] : clear)),
  'scene-light.png': scene(238),
  'scene-dark.png': scene(28),
  // a light ribbon across the top, nothing below: what is under the lower part is the page itself
  'scene-ribbon.png': encode(160, 90, (x, y) => (y < 30 ? [250, 220, 235, 255] : clear)),
  'photo.png': photo,
  'icon-dark.png': encode(32, 32, ring([17, 17, 17, 255])),
  'icon-navy.png': encode(32, 32, ring([11, 30, 80, 255])),
  'icon-cdn.png': encode(32, 32, ring([20, 20, 24, 255])),
  'icon-color.png': encode(32, 32, ring([230, 60, 40, 255])),
  'icon-light.png': encode(32, 32, ring([240, 240, 240, 255])),
  // A black disc with a white mark reads on any ground.
  'icon-two-tone.png': encode(32, 32, (x, y) => {
    if (Math.abs(x - 15.5) < 4 && Math.abs(y - 15.5) < 8) return [255, 255, 255, 255];
    return Math.hypot(x - 15.5, y - 15.5) < 15 ? [0, 0, 0, 255] : clear;
  }),
  // Opaque and dark: a tiny picture, not an icon.
  'thumb-dark.png': encode(40, 40, (x, y) => [20 + x, 18 + y, 30, 255]),
  // Dark lettering on transparency.
  'wordmark.png': encode(120, 28, (x, y) =>
    y > 6 && y < 22 && x % 14 < 9 && (x % 14 < 3 || y < 10 || y > 18) ? [25, 25, 35, 255] : clear),
  // Long strips of 32 px icons, shown one at a time through small windows: dark ones with a few in colour, mid greys.
  'strip.png': encode(1600, 32, (x, y) => ring(x >> 5 === 3 ? [66, 133, 244, 255] : [68, 71, 70, 255])(x % 32, y)),
  'strip-grey.png': encode(1600, 32, (x, y) => ring([95, 99, 104, 255])(x % 32, y)),
  // Big dark transparent art is an illustration, not an icon.
  'art-dark.png': encode(320, 200, (x, y) => (Math.hypot(x - 160, y - 100) < 80 ? [30, 20, 20, 255] : clear)),
};

export const SVG_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#111" d="M4 5h16v3H4zm0 6h16v3H4zm0 6h16v3H4z"/></svg>`;
