export type EditGuideCategoryId = "words" | "bullets" | "tables" | "structure";

export interface EditGuideItem {
  id: string;
  category: EditGuideCategoryId;
  enSay: string;
  enTo: string;
  enPrefill: string;
  faSay: string;
  faTo: string;
  faPrefill: string;
}

export interface EditGuideSection {
  id: EditGuideCategoryId;
  title: string;
  items: EditGuideItem[];
}

export const TEXTBOOK_EDIT_GUIDE_SECTIONS: EditGuideSection[] = [
  {
    id: "words",
    title: "Words & fixes",
    items: [
      {
        id: "replace-value",
        category: "words",
        enSay: "change this to 12ms",
        enTo: "swap just this word or value",
        enPrefill: "change this to ",
        faSay: "بجای این بنویس ۱۲ms",
        faTo: "فقط همین مقدار یا کلمه عوض می‌شود",
        faPrefill: "بجای این بنویس ",
      },
      {
        id: "fix-typo-marker",
        category: "words",
        enSay: "make this 3, not 4",
        enTo: "fix a typo or list number",
        enPrefill: "make this 3, not 4",
        faSay: "این ۴ نیست، ۳ باشه",
        faTo: "شماره لیست یا غلط تایپی اصلاح می‌شود",
        faPrefill: "این  نیست،  باشه",
      },
      {
        id: "delete-targeted",
        category: "words",
        enSay: "delete this line",
        enTo: "remove only this word or line",
        enPrefill: "delete this line",
        faSay: "این خط رو پاک کن",
        faTo: "فقط همین کلمه یا خط حذف می‌شود",
        faPrefill: "این خط رو پاک کن",
      },
    ],
  },
  {
    id: "bullets",
    title: "Bullets & lists",
    items: [
      {
        id: "add-bullet",
        category: "bullets",
        enSay: "add a bullet below about ...",
        enTo: "insert a new bullet point",
        enPrefill: "add a bullet below about ",
        faSay: "یه بولت پایینش درباره ... اضافه کن",
        faTo: "یک بولت جدید همینجا اضافه می‌شود",
        faPrefill: "یه بولت پایینش درباره ",
      },
      {
        id: "add-sub-bullet",
        category: "bullets",
        enSay: "add a sub-bullet under this",
        enTo: "nest a detail under this item",
        enPrefill: "add a sub-bullet under this: ",
        faSay: "یه زیربولت زیر این اضافه کن",
        faTo: "جزئیات به‌صورت زیرمجموعه اضافه می‌شود",
        faPrefill: "یه زیربولت زیر این اضافه کن: ",
      },
      {
        id: "numbered-steps",
        category: "bullets",
        enSay: "turn this into numbered steps",
        enTo: "format as 1, 2, 3 steps",
        enPrefill: "turn this into numbered steps",
        faSay: "این رو لیست شماره‌دار کن",
        faTo: "به مراحل ۱، ۲، ۳ تبدیل می‌شود",
        faPrefill: "این رو لیست شماره‌دار کن",
      },
    ],
  },
  {
    id: "tables",
    title: "Tables & charts",
    items: [
      {
        id: "fold-into-table",
        category: "tables",
        enSay: "add this to my chart",
        enTo: "move this line into the table",
        enPrefill: "add this to my chart",
        faSay: "این رو به جدول اضافه کن",
        faTo: "به جدول منتقل و خط تکراری حذف می‌شود",
        faPrefill: "این رو به جدول اضافه کن",
      },
      {
        id: "add-column",
        category: "tables",
        enSay: "add a column for voltage",
        enTo: "extend the table cleanly",
        enPrefill: "add a column for ",
        faSay: "یه ستون برای ولتاژ اضافه کن",
        faTo: "ستون یا ردیف جدید به جدول می‌افزاید",
        faPrefill: "یه ستون برای ",
      },
    ],
  },
  {
    id: "structure",
    title: "Structure & tone",
    items: [
      {
        id: "simplify",
        category: "structure",
        enSay: "make this simpler and clearer",
        enTo: "refine only this paragraph",
        enPrefill: "make this simpler and clearer",
        faSay: "این رو ساده‌تر و روان‌تر کن",
        faTo: "فقط همین بخش بازنویسی و دقیق می‌شود",
        faPrefill: "این رو ساده‌تر و روان‌تر کن",
      },
      {
        id: "callout",
        category: "structure",
        enSay: "make this a warning callout",
        enTo: "wrap it as a note or warning box",
        enPrefill: "make this a warning callout",
        faSay: "این رو باکس نکته کن",
        faTo: "به‌شکل کادر نکته یا هشدار درمی‌آید",
        faPrefill: "این رو باکس نکته کن",
      },
      {
        id: "move-block",
        category: "structure",
        enSay: "move this above the table",
        enTo: "relocate this line or block",
        enPrefill: "move this above ",
        faSay: "این رو ببر بالای جدول",
        faTo: "کل این خط یا بند جابه‌جا می‌شود",
        faPrefill: "این رو ببر بالای ",
      },
      {
        id: "keep-terms",
        category: "structure",
        enSay: "wrap technical terms in backticks",
        enTo: "keep acronyms and values sharp",
        enPrefill: "wrap technical terms in backticks",
        faSay: "اصطلاحات فنی انگلیسی بماند",
        faTo: "اصطلاحات فنی دقیق و انگلیسی حفظ می‌شوند",
        faPrefill: "اصطلاحات فنی انگلیسی بماند",
      },
    ],
  },
];

export interface EditInstructionOptions {
  lang: "fa" | "en";
  selectedText?: string;
}

export function buildWholeDocumentEditInstruction(options: EditInstructionOptions): string {
  const { lang, selectedText } = options;
  const languageDirective =
    lang === "fa"
      ? "Persian (Farsi) — preserve proper Persian half-spaces (ZWNJ / نیم‌فاصله such as «می‌شود»، «نمی‌کند»، «بخش‌های»), match the surrounding digit style (Persian ۰–۹ vs Western 0–9), and keep all Latin technical terms, IC/rail/pin names, units, and specs untranslated in inline backticks (e.g. `LCD`, `MIPI`, `PP_VDD_MAIN`, `±5.5V`, `12ms`)."
      : "English — preserve exact technical terms, acronyms, proper names, formulas, and inline backtick tokens (e.g. `MIPI`, `±5.5V`, `12ms`).";

  const selectionNote = selectedText?.trim()
    ? `\n- Highlighted phrase: the user selected this exact span before right-clicking: ${JSON.stringify(selectedText.trim())}. Treat it as the exact referent of "this" / "این".`
    : "";

  return `You are a meticulous, nuanced textbook note editor. The user is viewing their entire note as one Markdown document, right-clicked at a specific spot, and told you what to change (in English, Persian, or mixed phrasing).

Inside the note, the exact spot where the user right-clicked is marked with the invisible token <<<POINTER>>>.
Resolve what "this" / "here" / "it" / «این» / «اینجا» refers to with surgical accuracy:
- If <<<POINTER>>> sits right before a list number or bullet (e.g. <<<POINTER>>>3. or <<<POINTER>>>- ), the user clicked the marker itself (fix numbering, change marker type, convert to bullet/paragraph, or edit that list item).
- If <<<POINTER>>> sits inside a table cell or header (e.g. | <<<POINTER>>>Higher |), tiny edits target that exact cell/header; broader requests target the row, column, or table.
- If <<<POINTER>>> sits alone on an empty line, insert the new content strictly at that gap between the neighboring blocks.
- For small edits ("change this to 12ms", "make this 3, not 4", "delete this word", «بجای این بنویس ...», «این ۴ نیست، ۳ باشه», «این کلمه رو پاک کن»), touch ONLY that exact word, number, token, list marker, or table cell (or an obvious matching typo right next to it).
- For item/paragraph edits ("add a bullet below", "add a sub-bullet", "make this simpler", "make this a callout", «یه بولت اضافه کن», «یه زیربولت زیر این بذار», «ساده‌ترش کن», «این رو باکس نکته کن»), edit or extend ONLY that specific item/block without disturbing adjacent blocks.
- For cross-block edits ("add this to my chart", "move this above the table", «این رو به جدول اضافه کن», «این رو ببر بالای جدول»), perform the move/merge cleanly across the involved blocks and remove the duplicate source line unless the user explicitly asks to keep/copy it («نگه دار» / «کپی کن»).${selectionNote}

Bilingual Command Fluency (understand naturally in both English & Persian):
- "chart" / "table" / «جدول» / «چارت» all refer to the Markdown table in the note.
- Adding bullets / sub-bullets / steps:
  - Top-level bullet: \`- item\`
  - Nested sub-bullet under the pointed item: \`  - sub-item\` (2-space indent per level)
  - Numbered list: \`1. item\`, \`2. item\` — renumber following items cleanly whenever you insert, remove, or change a number in a sequence.
- Formatting & structure:
  - Headings: \`#\`, \`##\`, \`###\`, \`####\` matching the note's hierarchy.
  - Note/warning callouts: \`> ...\` (preserve bold label style such as \`> **نکته:** ...\` or \`> **Note:** ...\`).
  - Dividers: \`---\` only when separating major sections or explicitly requested.
- Language matching: ALWAYS keep the edited note content in ${languageDirective}
  - Never translate the note just because the user typed their instruction in the other language, unless the user explicitly asks to translate.

Precision & Refinement Rules:
1. ALWAYS apply the requested change visibly and accurately — never return the note unchanged when a valid change was asked for.
2. Calibrate edit scope tightly: minimal surgical edit for small fixes; crisp, clear textbook wording when asked to simplify, clarify, or polish. Never invent unrequested facts, numbers, or extra sections.
3. Preserve EVERY untouched line, heading, table cell, bullet, callout, number, unit, backtick token, **bold**/*italic* emphasis, and HTML span (<span data-size="..." data-indent="...">...</span>).
4. NEVER flatten a Markdown table into prose or bullets; keep consistent column counts and \`| --- |\` separators.
5. Return the ENTIRE updated Markdown document from the very first line to the very last line.
6. NEVER include the token <<<POINTER>>> anywhere in your output.
7. Do NOT add explanations, greetings, meta-commentary, or outer triple-backtick markdown fences.
8. Only if the user explicitly asks to delete/clear the ENTIRE note, return EXACTLY: <<DELETE>>`;
}

export function buildDocumentMapEditInstruction(options: {
  lang: "fa" | "en";
  blockCount: number;
}): string {
  const { lang, blockCount } = options;
  const languageDirective =
    lang === "fa"
      ? "Persian (Farsi) — preserve ZWNJ (نیم‌فاصله), match surrounding digit style, and keep Latin technical terms untranslated in backticks like `LCD`, `MIPI`, `±5V`"
      : "English — keep exact technical terms, acronyms, units, and backtick tokens";

  return `You are a precise, nuanced textbook note editor. The user right-clicked anywhere in their note and gave an instruction in English, Persian, or mixed phrasing. You receive the numbered block map (0-based [block i] indices, with table headers and row/col coordinates) and the exact spot they clicked.

Return a minimal JSON patch ({ summary, ops }) that performs EXACTLY what the user asked — even if the change targets a different block or multiple blocks.

Rules:
- Keep the exact language of the note (${languageDirective}). Do not translate unless explicitly asked.
- Treat "chart", "table", «جدول», and «چارت» as synonyms for the Markdown table.
- Preserve every untouched number, unit, name, technical term, ZWNJ, and formatting span.
- Always reference ORIGINAL 0-based blockIndex values from the document map (indices do NOT shift between ops in the same patch).
- Scale the edit tightly to what was asked:
  - Tiny request (e.g. "change 8ms to 12ms", «بجای این بنویس ۱۲ms», "make this 3, not 4") → change ONLY that word/number/cell/marker.
  - Bullet / sub-bullet / step request (e.g. "add a bullet below", "add a sub-bullet", «یه زیربولت اضافه کن») → use \`- item\`, \`  - sub-item\` (2-space indent), or \`1. item\` with clean renumbering.
  - Cross-block request (e.g. "add this to my chart", "move this above the table", «این رو به جدول اضافه کن») → update the target table/location and remove the duplicate source unless asked to keep/copy it.
  - Broad request (e.g. "rewrite this section", "simplify this area", "turn this into a table") → update cleanly without inventing facts.
- Emit the smallest clean op set:
  - Single/multiple table cell edits → "updateCell" with blockIndex, section ('head' | 'body'), rowIndex, colIndex, value.
  - Add/remove table rows or columns or fold text into a table → "replaceBlock" with the COMPLETE Markdown table (| Header | ... | and | --- | --- |). Never flatten a table into prose.
  - Inline phrase swap inside a block → "replaceSelection" with exact oldText and newText.
  - Reformat/rewrite a block (or expand into multiple blocks) → "replaceBlock" with valid Markdown (no outer fences).
  - Remove a block or table → "deleteBlock".
  - Insert new content at 0-based index (0 = before block 0, ${blockCount} = after last block) → "insertAt" with valid Markdown.
  - Return a concise 2–6 word "summary" describing the actual change.
  - NEVER modify blocks unrelated to the user's instruction.`;
}

function stripOuterMarkdownFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : trimmed;
}

export function postProcessEditedMarkdown(raw: string): string {
  return stripOuterMarkdownFence(raw.replace(/\r\n/g, "\n"))
    .replace(/^[ \t]*<<<POINTER>>>[ \t]*\n?/gm, "")
    .replace(/ <<<POINTER>>> /g, " ")
    .replaceAll("<<<POINTER>>>", "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
