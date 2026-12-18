const fs = require('fs');
const path = require('path');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
  ImageRun, PageBreak, Table, TableRow, TableCell, WidthType, BorderStyle
} = require('../invigilatorApp/node_modules/docx');

const outputDir = path.join(__dirname, '..', 'test-documents');
fs.mkdirSync(outputDir, { recursive: true });

const navy = '1B263B';
const olive = '3B5323';
// Word requires a raster fallback for embedded SVG. The SVG remains the primary
// image and is what the application importer reads.
const pngFallback = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WllyUsAAAAASUVORK5CYII=', 'base64');

function heading(text, level = HeadingLevel.HEADING_1) {
  return new Paragraph({ heading: level, children: [new TextRun({ text, bold: true, color: navy })] });
}

function normal(text, bold = false) {
  return new Paragraph({ spacing: { after: 90 }, children: [new TextRun({ text, bold })] });
}

function svgBuffer(markup) { return Buffer.from(markup, 'utf8'); }

const compassSvg = svgBuffer(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320">
<rect width="640" height="320" fill="#f8fafc"/><rect x="20" y="20" width="600" height="280" rx="12" fill="#ffffff" stroke="#1b263b" stroke-width="4"/>
<circle cx="210" cy="160" r="88" fill="#edf4e8" stroke="#3b5323" stroke-width="5"/><path d="M210 68 L235 160 L210 252 L185 160 Z" fill="#dc2626"/><path d="M210 92 L224 160 L210 228 L196 160 Z" fill="#1b263b"/>
<text x="202" y="57" font-family="Arial" font-weight="bold" font-size="26">N</text><text x="303" y="168" font-family="Arial" font-weight="bold" font-size="26">E</text><text x="202" y="285" font-family="Arial" font-weight="bold" font-size="26">S</text><text x="102" y="168" font-family="Arial" font-weight="bold" font-size="26">W</text>
<text x="350" y="130" font-family="Arial" font-size="24" fill="#1b263b">Red tip points North.</text><text x="350" y="172" font-family="Arial" font-size="24" fill="#1b263b">Use this diagram for Q3.</text></svg>`);

const shapeSvg = svgBuffer(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="260" viewBox="0 0 640 260">
<rect width="640" height="260" fill="#f8fafc"/><rect x="20" y="20" width="600" height="220" rx="12" fill="#ffffff" stroke="#1b263b" stroke-width="4"/>
<g fill="#3b5323" stroke="#1b263b" stroke-width="3"><rect x="95" y="95" width="70" height="70"/><circle cx="290" cy="130" r="38"/><path d="M460 90 L505 168 L415 168 Z"/></g>
<text x="105" y="205" font-family="Arial" font-weight="bold" font-size="22">Square</text><text x="255" y="205" font-family="Arial" font-weight="bold" font-size="22">Circle</text><text x="430" y="205" font-family="Arial" font-weight="bold" font-size="22">Triangle</text></svg>`);

async function createCandidates() {
  const rows = [
    ['145699Z', 'Aarav Sharma', 'Lieutenant', 'Test Training Wing'],
    ['JC543031A', 'Meera Singh', 'Captain', 'Test Training Wing'],
    ['145700Y', 'Kabir Verma', 'Havildar', 'Test Training Wing'],
    ['JC543032B', 'Riya Nair', 'Naib Subedar', 'Test Training Wing'],
    ['145701X', 'Dev Patel', 'Major', 'Test Training Wing']
  ];
  const doc = new Document({ sections: [{ children: [
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'TEST ONLY — FAKE CANDIDATE LIST', bold: true, size: 34, color: navy })] }),
    normal('For application testing only. These names and service IDs are fictional.'),
    normal('Import format: Army Number, Name, Rank, Unit', true),
    ...rows.map(row => normal(row.join(', ')))
  ] }] });
  fs.writeFileSync(path.join(outputDir, 'Test_Candidates.docx'), await Packer.toBuffer(doc));
}

function q(text, options, answer, image) {
  const blocks = [normal(text), ...(image ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: image, type: 'svg', fallback: { data: pngFallback, type: 'png' }, transformation: { width: 480, height: image === compassSvg ? 240 : 195 } })] })] : [])];
  options.forEach(option => blocks.push(normal(option)));
  blocks.push(normal(`Correct Answer: ${answer}`, true));
  return blocks;
}

async function createQuestions() {
  const children = [
    new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'TEST ONLY — MIXED QUESTION PAPER', bold: true, size: 34, color: navy })] }),
    normal('Contains MCQ, True/False, image-MCQ, and image True/False questions. For import and UI testing only.'),
    new Paragraph(''),
    ...q('1. Which number is a prime number? [1 mark]', ['A. 21', 'B. 29', 'C. 35', 'D. 39'], 'B'),
    ...q('2. Which action best protects a confidential examination password? [1 mark]', ['A. Share it in a group chat', 'B. Write it on a public noticeboard', 'C. Keep it private and use a strong unique password', 'D. Reuse it on every website'], 'C'),
    ...q('3. True or False: A secure exam session should be bound to one candidate terminal. [1 mark]', ['True', 'False'], 'True'),
    ...q('4. True or False: It is safe to disclose the correct answer key to candidates before an exam. [1 mark]', ['True', 'False'], 'False'),
    ...q('5. Refer to the compass diagram. Which direction does the red tip indicate? [2 marks]', ['A. East', 'B. North', 'C. South', 'D. West'], 'B', compassSvg),
    ...q('6. Refer to the shapes diagram. True or False: The triangle has three sides. [1 mark]', ['True', 'False'], 'True', shapeSvg),
    ...q('7. Refer to the shapes diagram. Which shape is round? [1 mark]', ['A. Square', 'B. Circle', 'C. Triangle', 'D. None of these'], 'B', shapeSvg)
  ];
  const doc = new Document({ sections: [{ children }] });
  fs.writeFileSync(path.join(outputDir, 'Test_Mixed_Question_Paper.docx'), await Packer.toBuffer(doc));
}

Promise.all([createCandidates(), createQuestions()]).then(() => console.log(outputDir));
