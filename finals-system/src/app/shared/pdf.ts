// Minimal PDF writer for the teacher's monthly report: A4 pages, Helvetica
// text, filled rectangles (bars, table shading). No external library.
// Text is limited to the standard Latin character set; anything else is
// replaced so the file always opens.

type Rgb = [number, number, number];

interface Page {
  ops: string[];
}

export const PDF_COLORS: Record<string, Rgb> = {
  text: [0.07, 0.09, 0.2],
  muted: [0.42, 0.46, 0.58],
  brand: [0.18, 0.27, 0.76],
  present: [0.09, 0.64, 0.29],
  late: [0.85, 0.47, 0.02],
  absent: [0.86, 0.15, 0.15],
  excused: [0.49, 0.36, 0.86],
  none: [0.8, 0.82, 0.88],
  shade: [0.95, 0.96, 0.98],
  white: [1, 1, 1]
};

export class SimplePdf {

  readonly width = 595;
  readonly height = 842;
  readonly margin = 42;

  private pages: Page[] = [];
  // Distance from the top of the current page.
  y = 0;

  constructor() {
    this.addPage();
  }

  addPage(): void {
    this.pages.push({ ops: [] });
    this.y = this.margin;
  }

  // Starts a new page when fewer than `needed` points remain.
  ensure(needed: number): void {
    if (this.y + needed > this.height - this.margin) this.addPage();
  }

  private get ops(): string[] {
    return this.pages[this.pages.length - 1].ops;
  }

  private static clean(text: string): string {
    return text
      .replace(/[–—]/g, '-')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/•/g, '-')
      .replace(/→/g, '->')
      .replace(/[^\x20-\x7E]/g, '?')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  // Approximate Helvetica width (good enough for wrapping and right-aligning).
  static textWidth(text: string, size: number, bold = false): number {
    let units = 0;
    for (const ch of text) {
      if ('il.,:;|!\'()[]'.includes(ch)) units += 0.28;
      else if ('mwMW@'.includes(ch)) units += 0.85;
      else if (ch === ' ') units += 0.28;
      else if (/[A-Z0-9%]/.test(ch)) units += 0.64;
      else units += 0.52;
    }
    return units * size * (bold ? 1.06 : 1);
  }

  text(x: number, y: number, text: string, size = 10, bold = false, color: Rgb = PDF_COLORS['text']): void {
    const py = this.height - y;
    this.ops.push(`BT ${color.join(' ')} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${py.toFixed(2)} Td (${SimplePdf.clean(text)}) Tj ET`);
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb): void {
    if (w <= 0 || h <= 0) return;
    const py = this.height - y - h;
    this.ops.push(`${color.join(' ')} rg ${x.toFixed(2)} ${py.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  // Wrapped paragraph at the current position; moves `y` down.
  paragraph(text: string, size = 10, color: Rgb = PDF_COLORS['text'], indent = 0, bold = false): void {
    const maxWidth = this.width - this.margin * 2 - indent;
    const words = text.split(/\s+/);
    let line = '';
    const flush = () => {
      this.ensure(size + 4);
      this.text(this.margin + indent, this.y + size, line, size, bold, color);
      this.y += size + 4;
      line = '';
    };
    for (const word of words) {
      const next = line ? line + ' ' + word : word;
      if (SimplePdf.textWidth(next, size, bold) > maxWidth && line) flush();
      line = line ? line + ' ' + word : word;
    }
    if (line) flush();
  }

  heading(text: string, size = 13): void {
    this.ensure(size + 18);
    this.y += 8;
    this.text(this.margin, this.y + size, text, size, true, PDF_COLORS['brand']);
    this.y += size + 8;
  }

  // Builds the file and returns it as a Blob.
  toBlob(): Blob {

    const objects: string[] = [];
    const add = (body: string) => { objects.push(body); return objects.length; };

    const fontRegular = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pagesId = objects.length + 1;
    objects.push(''); // placeholder for the page tree

    const pageIds: number[] = [];
    this.pages.forEach((page, i) => {
      const footer = `BT ${PDF_COLORS['muted'].join(' ')} rg /F1 8 Tf ${this.margin} 24 Td (Page ${i + 1} of ${this.pages.length}) Tj ET`;
      const stream = [...page.ops, footer].join('\n');
      const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.width} ${this.height}] ` +
        `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentId} 0 R >>`));
    });

    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
    const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF`;

    return new Blob([out], { type: 'application/pdf' });
  }

}
