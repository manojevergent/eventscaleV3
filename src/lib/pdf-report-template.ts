import type { jsPDF } from "jspdf";

// EventScale standard report PDF template — Evergent branded cover, section
// headings, metric cards, tables, header/footer, matching the standard report.

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 72;
const CONTENT_W = 468;
const CONTENT_RIGHT = MARGIN_X + CONTENT_W;
const CONTENT_TOP = 90;
const FOOTER_LINE_Y = 742.9;
const FOOTER_TEXT_Y = 758;
const MAX_CONTENT_Y = 720;

const BLUE: [number, number, number] = [47, 84, 150];
const CARD_BORDER: [number, number, number] = [180, 198, 231];
const TABLE_HEADER: [number, number, number] = [217, 226, 243];
const GREY: [number, number, number] = [89, 89, 89];
const FOOTER_GREY: [number, number, number] = [127, 127, 127];
const BLACK: [number, number, number] = [0, 0, 0];
const WHITE: [number, number, number] = [255, 255, 255];

const FONT = "helvetica";
const CARD_W = 151;
const CARD_H = 74.1;
const CARD_X = [72, 231, 390];
const CARD_GAP_Y = 8.1;
const TABLE_HEADER_H = 33.4;
const TABLE_ROW_H = 20.65;

export interface ReportMetricCard {
  label: string;
  value: string;
  sub?: string;
}

export interface ReportTableColumn {
  header: string;
  width: number;
  align?: "left" | "center" | "right";
}

export interface ReportTemplateOptions {
  title: string;
  dateRange: string;
  subtitle: string;
  generatedAt: Date;
  logoDataUrl: string;
  watermarkDataUrl: string;
  confidential?: string;
  distributionNotice?: string;
}

function fitFontSize(doc: jsPDF, text: string, maxWidth: number, start: number, min = 7): number {
  let size = start;
  doc.setFontSize(size);
  while (size > min && doc.getTextWidth(text) > maxWidth) {
    size -= 0.5;
    doc.setFontSize(size);
  }
  return size;
}

function truncateText(doc: jsPDF, text: string, maxWidth: number): string {
  const clean = String(text ?? "");
  if (doc.getTextWidth(clean) <= maxWidth) return clean;
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.getTextWidth(clean.slice(0, mid) + "…") <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return clean.slice(0, Math.max(1, lo)) + "…";
}

export class ReportTemplate {
  private doc: jsPDF;
  private opts: ReportTemplateOptions;
  private y = CONTENT_TOP;
  private pageCount = 0;

  constructor(doc: jsPDF, opts: ReportTemplateOptions) {
    this.doc = doc;
    this.opts = opts;
    this.drawCover();
  }

  private setFill(c: [number, number, number]) {
    this.doc.setFillColor(c[0], c[1], c[2]);
  }

  private setDraw(c: [number, number, number]) {
    this.doc.setDrawColor(c[0], c[1], c[2]);
  }

  private setText(c: [number, number, number]) {
    this.doc.setTextColor(c[0], c[1], c[2]);
  }

  private drawCover() {
    const doc = this.doc;
    this.pageCount = 1;
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, PAGE_W, PAGE_H, "F");

    // Faint connected-icons illustration from the standard cover.
    doc.addImage(this.opts.watermarkDataUrl, "JPEG", 191.76, 0, 383.4, 255);
    // Evergent logo.
    doc.addImage(this.opts.logoDataUrl, "JPEG", 72, 196.08, 246.72, 57);

    // Title, wrapped and fitted into two lines.
    doc.setFont(FONT, "bold");
    let titleSize = 32;
    let titleLines: string[] = [];
    for (; titleSize >= 20; titleSize -= 1) {
      doc.setFontSize(titleSize);
      const lines = doc.splitTextToSize(this.opts.title, CONTENT_W) as string[];
      if (lines.length <= 2) {
        titleLines = lines;
        break;
      }
      titleLines = lines;
    }
    doc.setFontSize(titleSize);
    this.setText(BLUE);
    const titleLineHeight = titleSize * 1.15;
    const titleStartY = 314;
    titleLines.slice(0, 2).forEach((line, i) => {
      doc.text(line, MARGIN_X, titleStartY + i * titleLineHeight);
    });

    // Subtitle.
    doc.setFont(FONT, "normal");
    doc.setFontSize(14);
    this.setText(GREY);
    const subLines = (doc.splitTextToSize(this.opts.subtitle, CONTENT_W) as string[]).slice(0, 2);
    subLines.forEach((line, i) => {
      doc.text(line, MARGIN_X, 395 + i * 17);
    });

    // Report date.
    doc.setFontSize(14);
    this.setText(BLUE);
    doc.text(
      this.opts.generatedAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
      MARGIN_X,
      423 + Math.max(0, subLines.length - 1) * 17
    );

    // Confidentiality block.
    doc.setFont(FONT, "bold");
    doc.setFontSize(11);
    this.setText(BLUE);
    doc.text(this.opts.confidential || "Confidential Information", MARGIN_X, 666);
    doc.setFont(FONT, "normal");
    doc.setFontSize(9.6);
    doc.text(
      this.opts.distributionNotice || "DO NOT DISTRIBUTE WITHOUT PRIOR PERMISSION FROM EVERGENT",
      MARGIN_X,
      680
    );

    // Cover copyright.
    doc.setFontSize(10);
    this.setText(BLACK);
    const year = this.opts.generatedAt.getFullYear();
    doc.text(`Copyright © ${year} Evergent Technologies, Inc., All Rights Reserved`, MARGIN_X, 740);
  }

  /** Add a content page with the standard running header. */
  addContentPage() {
    const doc = this.doc;
    doc.addPage("letter", "portrait");
    this.pageCount = doc.getNumberOfPages();
    doc.addImage(this.opts.logoDataUrl, "JPEG", 72, 36, 140.04, 32.28);

    // Running title (right aligned, fitted).
    doc.setFont(FONT, "normal");
    fitFontSize(doc, this.opts.title, 240, 10, 7.5);
    this.setText(BLACK);
    const headerTitle = truncateText(doc, this.opts.title, 240);
    doc.text(headerTitle, 541, 64, { align: "right" });

    // Header divider.
    this.setDraw(FOOTER_GREY);
    doc.setLineWidth(0.6);
    doc.line(MARGIN_X, 74.2, 541, 74.2);
    this.y = CONTENT_TOP;
  }

  private ensureSpace(height: number) {
    if (this.y + height > MAX_CONTENT_Y) {
      this.addContentPage();
    }
  }

  private ensureContentPage() {
    if (this.pageCount <= 1 || this.doc.getNumberOfPages() <= 1) this.addContentPage();
  }

  get cursorY() {
    return this.y;
  }

  set cursorY(v: number) {
    this.y = v;
  }

  addSpacer(h: number) {
    this.y += h;
  }

  addSectionTitle(number: number, title: string, subtitle?: string) {
    this.ensureContentPage();
    this.ensureSpace(subtitle ? 52 : 36);
    const doc = this.doc;
    doc.setFont(FONT, "bold");
    const heading = `${number}. ${title}`;
    fitFontSize(doc, heading, CONTENT_W, 28, 20);
    this.setText(BLUE);
    doc.text(truncateText(doc, heading, CONTENT_W), MARGIN_X, this.y + 22);
    if (subtitle) {
      doc.setFont(FONT, "normal");
      doc.setFontSize(10.5);
      this.setText(GREY);
      doc.text(truncateText(doc, subtitle, CONTENT_W), MARGIN_X, this.y + 38);
      this.y += 46;
    } else {
      this.y += 28;
    }
  }

  addParagraph(text: string, opts?: { size?: number; color?: [number, number, number]; bold?: boolean }) {
    const doc = this.doc;
    this.ensureContentPage();
    doc.setFont(FONT, opts?.bold ? "bold" : "normal");
    const size = opts?.size || 10.5;
    doc.setFontSize(size);
    this.setText(opts?.color || GREY);
    const lines = doc.splitTextToSize(text, CONTENT_W) as string[];
    const lineH = size * 1.35;
    this.ensureSpace(lines.length * lineH + 4);
    for (const line of lines) {
      if (this.y + lineH > MAX_CONTENT_Y) this.addContentPage();
      doc.text(line, MARGIN_X, this.y + size);
      this.y += lineH;
    }
  }

  addMetricCards(cards: ReportMetricCard[]) {
    const doc = this.doc;
    const rows = Math.ceil(cards.length / 3);
    this.ensureContentPage();
    this.ensureSpace(rows * CARD_H + Math.max(0, rows - 1) * CARD_GAP_Y + 4);
    cards.forEach((card, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const x = CARD_X[col];
      const top = this.y + row * (CARD_H + CARD_GAP_Y);

      // Card body + border.
      this.setFill(WHITE);
      this.setDraw(CARD_BORDER);
      doc.setLineWidth(0.84);
      doc.rect(x, top, CARD_W, CARD_H, "FD");
      // Top accent bar.
      this.setFill(BLUE);
      doc.rect(x, top, CARD_W, 3, "F");

      // Label.
      doc.setFont(FONT, "bold");
      doc.setFontSize(8.5);
      this.setText(GREY);
      doc.text(truncateText(doc, card.label.toUpperCase(), CARD_W - 17), x + 8.5, top + 17);

      // Value.
      doc.setFont(FONT, "bold");
      const value = String(card.value || "—");
      const size = fitFontSize(doc, value, CARD_W - 17, 20, 10);
      doc.setFontSize(size);
      this.setText(BLUE);
      doc.text(truncateText(doc, value, CARD_W - 17), x + 8.5, top + 42);

      // Supporting text.
      if (card.sub) {
        doc.setFont(FONT, "normal");
        doc.setFontSize(8.5);
        this.setText(GREY);
        doc.text(truncateText(doc, card.sub, CARD_W - 17), x + 8.5, top + 65.4);
      }
    });
    this.y += rows * CARD_H + Math.max(0, rows - 1) * CARD_GAP_Y;
  }

  addTable(columns: ReportTableColumn[], rows: string[][], emptyText = "No data available for this reporting period.") {
    const doc = this.doc;
    this.ensureContentPage();
    if (!rows.length) {
      this.addParagraph(emptyText);
      return;
    }

    const totalWeight = columns.reduce((s, c) => s + Math.max(0.01, c.width), 0);
    const widths = columns.map((c) => (Math.max(0.01, c.width) / totalWeight) * CONTENT_W);
    const xs: number[] = [];
    let cursor = MARGIN_X;
    for (const w of widths) {
      xs.push(cursor);
      cursor += w;
    }
    const alignOf = (i: number) => columns[i].align || "left";

    const drawHeader = () => {
      const top = this.y;
      this.setFill(TABLE_HEADER);
      this.setDraw(BLACK);
      doc.setLineWidth(0.6);
      doc.rect(MARGIN_X, top, CONTENT_W, TABLE_HEADER_H, "FD");

      doc.setFont(FONT, "bold");
      doc.setFontSize(10);
      this.setText(BLACK);
      columns.forEach((col, i) => {
        const maxW = widths[i] - 8;
        doc.setFontSize(10);
        let lines = doc.splitTextToSize(col.header, maxW) as string[];
        if (lines.length > 2) {
          lines = lines.slice(0, 2);
          lines[1] = truncateText(doc, lines[1] + "…", maxW);
        }
        const align = alignOf(i);
        const cx =
          align === "right" ? xs[i] + widths[i] - 4 : align === "center" ? xs[i] + widths[i] / 2 : xs[i] + 4;
        const lineH = 11;
        const startY =
          lines.length === 1 ? top + TABLE_HEADER_H / 2 + 3.5 : top + TABLE_HEADER_H / 2 - 2.5;
        lines.forEach((line, li) => {
          doc.text(truncateText(doc, line, maxW), cx, startY + li * lineH, { align });
        });
      });
      this.y += TABLE_HEADER_H;
    };

    let segmentTop = this.y;
    drawHeader();

    for (const row of rows) {
      if (this.y + TABLE_ROW_H > MAX_CONTENT_Y) {
        // Close the current table segment before continuing on a new page.
        this.setDraw(BLACK);
        doc.setLineWidth(0.6);
        doc.line(MARGIN_X, segmentTop, MARGIN_X, this.y);
        doc.line(CONTENT_RIGHT, segmentTop, CONTENT_RIGHT, this.y);
        doc.line(MARGIN_X, this.y, CONTENT_RIGHT, this.y);
        this.addContentPage();
        segmentTop = this.y;
        drawHeader();
      }
      const top = this.y;
      this.setDraw(BLACK);
      doc.setLineWidth(0.6);
      doc.line(MARGIN_X, top + TABLE_ROW_H, CONTENT_RIGHT, top + TABLE_ROW_H);

      doc.setFont(FONT, "normal");
      doc.setFontSize(10);
      this.setText(BLACK);
      columns.forEach((_, i) => {
        const raw = String(row[i] ?? "");
        const maxW = widths[i] - 8;
        const text = truncateText(doc, raw, maxW);
        const align = alignOf(i);
        const cx =
          align === "right" ? xs[i] + widths[i] - 4 : align === "center" ? xs[i] + widths[i] / 2 : xs[i] + 4;
        doc.text(text, cx, top + TABLE_ROW_H / 2 + 3.5, { align });
      });
      this.y += TABLE_ROW_H;
    }

    // Outer left/right/bottom border for the final table segment.
    this.setDraw(BLACK);
    doc.setLineWidth(0.6);
    doc.line(MARGIN_X, segmentTop, MARGIN_X, this.y);
    doc.line(CONTENT_RIGHT, segmentTop, CONTENT_RIGHT, this.y);
    doc.line(MARGIN_X, this.y, CONTENT_RIGHT, this.y);
  }

  finalize(): Buffer {
    const doc = this.doc;
    const total = doc.getNumberOfPages();
    const year = this.opts.generatedAt.getFullYear();
    for (let p = 2; p <= total; p++) {
      doc.setPage(p);
      this.setDraw(FOOTER_GREY);
      doc.setLineWidth(0.6);
      doc.line(MARGIN_X, FOOTER_LINE_Y, 541, FOOTER_LINE_Y);

      doc.setFont(FONT, "normal");
      doc.setFontSize(10);
      this.setText(BLACK);
      doc.text(`Copyright © ${year} Evergent Technologies, Inc., Confidential Information`, MARGIN_X, FOOTER_TEXT_Y);
      doc.text(`Page ${p} of ${total}`, 541, FOOTER_TEXT_Y, { align: "right" });
    }
    return Buffer.from(doc.output("arraybuffer") as ArrayBuffer);
  }
}

export { PAGE_W, PAGE_H };
