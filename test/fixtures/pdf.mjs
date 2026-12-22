// A small two-page PDF: dense text, a grey heading, a highlight, colour squares and a dark box with white text.
// Page units are PDF points on a 400x500 page, origin bottom left.
export const PAGE = { width: 400, height: 500 };

const lines = Array.from({ length: 24 }, (_, i) => `(Dense paragraph line with many small glyphs, wrapping the measure MMMM WWWW ${i}) '`).join(' ');

const content = [
  '1 1 1 rg 0 0 400 500 re f',
  `0 0 0 rg BT /F1 9 Tf 10.5 TL 20 488 Td ${lines} ET`,
  'BT /F1 18 Tf 20 205 Td (Black heading text) Tj ET',
  '0.2 0.2 0.2 rg BT /F1 14 Tf 20 180 Td (Dark grey heading) Tj ET',
  '1 0.95 0.6 rg 20 140 200 24 re f',
  '0.9 0.1 0.1 rg 20 40 80 70 re f',
  '0.1 0.3 0.9 rg 120 40 80 70 re f',
  '0.15 0.15 0.15 rg 230 40 150 110 re f',
  '1 1 1 rg BT /F1 12 Tf 250 90 Td (White on dark box) Tj ET',
].join('\n');

export function makePdf() {
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R 3 0 R]/Count 2>>',
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE.width} ${PAGE.height}]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>`,
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj${o}endobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
