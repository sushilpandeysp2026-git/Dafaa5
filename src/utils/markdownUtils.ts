import type { LegalRow, DocumentSummary, StoredDafaSummaryRecord } from '../types.js';
import { toPhysicalPdfPage } from './pdfPageMap.js';
import {
  isAnusuchiRow,
  formatAnusuchiIdOnly,
  formatAnusuchiTitleClean,
  canonicalPdfKey,
} from './urlUtils.js';
import {
  buildCanonicalDafaLookupIndex,
  findBestDafaRecordForRow,
} from './summaryDocIds.js';

export interface LegalMarkdownDoc {
  id: string;
  filename: string;
  title: string;
  folderName: string;
  pdfPath: string;
  markdownContent: string;
  totalSections: number;
  totalSchedules: number;
  toc: Array<{
    id: string;
    title: string;
    page: string;
    type: string;
    summaryText?: string;
  }>;
}

/**
 * Converts English digits to Devanagari numerals
 */
export function toDeva(n: number | string): string {
  if (n === null || n === undefined || n === '') return '';
  return n.toString().replace(/[0-9]/g, d => '०१२३४५६७८९'[parseInt(d, 10)]);
}

/**
 * Converts Devanagari numerals to English digits
 */
export function devaToNum(s: string | number): number {
  if (!s) return 1;
  let str = s.toString();
  try {
    if (str.includes('%')) {
      str = decodeURIComponent(str);
    }
  } catch {
    // keep raw string if malformed URI sequence
  }
  const ascii = str.replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)));
  const match = ascii.match(/[0-9]+/);
  return match ? Math.max(1, parseInt(match[0], 10)) : 1;
}

/**
 * Generates structured Markdown text for any legal document given its summary and row entries
 */
export function generateMarkdownForDoc(
  doc: DocumentSummary,
  rows: LegalRow[],
  cachedDafaMap?: Map<string, StoredDafaSummaryRecord>
): LegalMarkdownDoc {
  const directRows = rows.filter(r => r.pdf_path === doc.path || r.pdf_name === doc.filename);
  let docRows = directRows;
  if (docRows.length === 0) {
    const targetCanon = canonicalPdfKey(doc.filename || doc.path);
    const seenKeys = new Set<string>();
    docRows = [];
    for (const r of rows) {
      if (targetCanon && canonicalPdfKey(r.pdf_name || r.pdf_path) === targetCanon) {
        const dedupKey = `${r.section_id || ''}||${r.anusuchi_id || ''}||${r.title_page || ''}||${r.anusuchi_print_page || ''}`;
        if (!seenKeys.has(dedupKey)) {
          seenKeys.add(dedupKey);
          docRows.push(r);
        }
      }
    }
  }
  
  const sections = docRows.filter(r => r.section_id && r.title_name && !isAnusuchiRow(r));
  const schedules = docRows.filter(r => r.anusuchi_id && r.anusuchi_title);
  const canonicalIndex =
    cachedDafaMap && cachedDafaMap.size > 0
      ? buildCanonicalDafaLookupIndex(cachedDafaMap.values())
      : undefined;

  const cleanDocTitle = doc.filename.replace(/\.pdf$/i, '');
  const isConst = doc.filename.includes('संबिधान') || doc.filename.includes('संविधान');

  const toc: Array<{ id: string; title: string; page: string; type: string; summaryText?: string }> = [];

  let md = '';
  md += `# ${cleanDocTitle}\n\n`;
  md += `> **कानूनी दस्तावेज विवरण (Legal Document Metadata)**\n`;
  md += `> - **📁 मूल फोल्डर:** ${doc.folderName}\n`;
  if (doc.subfolderName) {
    md += `> - **📂 सब-फोल्डर:** ${doc.subfolderName}\n`;
  }
  md += `> - **📄 मूल PDF फाइल:** \`${doc.filename}\`\n`;
  md += `> - **🔗 स्रोत:** नेपाली कानुनी दस्तावेजहरूको सङ्गालो\n`;
  md += `> - **📊 प्रमाणीकरण:** कुल ${toDeva(sections.length)} धारा/दफा/बुँदा र ${toDeva(schedules.length)} अनुसूचीहरू\n\n`;
  md += `---\n\n`;

  // Table of Contents
  md += `## विषय-सूची (Table of Contents)\n\n`;
  if (sections.length > 0) {
    md += `### मुख्य प्रावधानहरू (${toDeva(sections.length)} वटा)\n`;
    sections.forEach((s, idx) => {
      const pageStr = s.title_page ? ` [पृष्ठ ${s.title_page}]` : '';
      const typeLabel = s.type || (isConst ? 'धारा' : 'दफा');
      const itemTitle = s.title_name || `${typeLabel} ${s.section_id}`;
      const dafaRec = findBestDafaRecordForRow(s, cachedDafaMap, canonicalIndex);
      const sumText = [
        dafaRec?.summaryNepali || '',
        ...(Array.isArray(dafaRec?.keyObligations) ? dafaRec.keyObligations : []),
        dafaRec?.updafaSummary || '',
        ...(Array.isArray(dafaRec?.updafaItems)
          ? dafaRec.updafaItems.map(u => `${u.label || ''} ${u.title || ''} ${u.summaryNepali || ''}`.trim())
          : []),
      ]
        .filter(Boolean)
        .join(' ');
      const secAnchor = `sec-${idx + 1}`;
      md += `${idx + 1}. [${itemTitle}](#${secAnchor})${pageStr}\n`;
      
      toc.push({
        id: secAnchor,
        title: itemTitle,
        page: s.title_page || '1',
        type: typeLabel,
        summaryText: sumText || undefined,
      });
    });
    md += `\n`;
  }

  if (schedules.length > 0) {
    md += `### अनुसूचीहरू (${toDeva(schedules.length)} वटा)\n`;
    schedules.forEach((sch, idx) => {
      const aid = formatAnusuchiIdOnly(sch.anusuchi_id);
      const atitle = formatAnusuchiTitleClean(sch.anusuchi_title);
      const pageStr = sch.anusuchi_print_page ? ` [पृष्ठ ${sch.anusuchi_print_page}]` : '';
      const itemTitle = `${aid}: ${atitle}`;
      const schRec = findBestDafaRecordForRow(sch, cachedDafaMap, canonicalIndex);
      const sumText = [
        schRec?.summaryNepali || '',
        ...(Array.isArray(schRec?.keyObligations) ? schRec.keyObligations : []),
        schRec?.updafaSummary || '',
        ...(Array.isArray(schRec?.updafaItems)
          ? schRec.updafaItems.map(u => `${u.label || ''} ${u.title || ''} ${u.summaryNepali || ''}`.trim())
          : []),
      ]
        .filter(Boolean)
        .join(' ');
      const schAnchor = `sch-${idx + 1}`;
      md += `${idx + 1}. [${itemTitle}](#${schAnchor})${pageStr}\n`;

      toc.push({
        id: schAnchor,
        title: itemTitle,
        page: sch.anusuchi_print_page || '1',
        type: 'अनुसूची',
        summaryText: sumText || undefined,
      });
    });
    md += `\n`;
  }

  md += `---\n\n`;

  // Body content: Sections
  if (sections.length > 0) {
    md += `## कानूनी दफा/धारा तथा प्रावधान विवरण\n\n`;
    sections.forEach((s, idx) => {
      const typeLabel = s.type || (isConst ? 'धारा' : 'दफा');
      const secAnchor = `sec-${idx + 1}`;
      md += `<a id="${secAnchor}"></a>\n`;
      md += `### ${s.title_name || `${typeLabel} ${s.section_id}`}\n\n`;
      md += `| विवरण | कानूनी जानकारी |\n`;
      md += `| :--- | :--- |\n`;
      md += `| **प्रकार (Type)** | \`${typeLabel}\` |\n`;
      md += `| **क्रम संख्या (ID)** | **${s.section_id}** |\n`;
      if (s.title_page) {
        const asciiPage = devaToNum(s.title_page);
        const physicalPage = toPhysicalPdfPage(doc.path, asciiPage);
        const pageLabel =
          physicalPage !== asciiPage
            ? `पृष्ठ ${s.title_page} (PDF पृष्ठ ${toDeva(physicalPage)})`
            : `पृष्ठ ${s.title_page}`;
        const syncHint = encodeURIComponent(`${s.section_id} ${s.title_name || ''}`.trim());
        md += `| **मूल PDF पृष्ठ (Page)** | **${pageLabel}** [🔗 PDF सिंक गर्नुहोस्](sync://${asciiPage}?q=${syncHint}) |\n`;
      }
      md += `\n`;

      const dafaSummary = findBestDafaRecordForRow(s, cachedDafaMap, canonicalIndex);
      const summaryText = dafaSummary?.summaryNepali?.trim() || '';
      const updafaText = dafaSummary?.updafaSummary?.trim() || '';
      const updafaItems = Array.isArray(dafaSummary?.updafaItems) ? dafaSummary.updafaItems : [];
      if (summaryText || updafaText || updafaItems.length > 0) {
        const obligationsText =
          dafaSummary?.keyObligations && dafaSummary.keyObligations.length > 0
            ? '\n> ' + dafaSummary.keyObligations.filter(Boolean).map(item => `• ${item.trim()}`).join('\n> ')
            : '';
        md += `> **नोट/विवरण:** ${summaryText || 'उपदफा सारांश तल उपलब्ध छ।'}${obligationsText}\n`;
        if (updafaText) {
          md += `>\n> **उपदफा सारांश:** ${updafaText.replace(/\n+/g, '\n> ')}\n`;
        }
        if (updafaItems.length > 0) {
          md += `>\n> **उपदफा बुँदागत विवरण:**\n`;
          for (const u of updafaItems) {
            const titlePart = u.title ? ` **${u.title}:**` : '';
            md += `> - **${u.label}**${titlePart} ${u.summaryNepali}\n`;
          }
        }
        md += `\n`;
      } else {
        md += `> **नोट/विवरण:**\n\n`;
      }
    });
  }

  // Schedules
  if (schedules.length > 0) {
    md += `---\n\n`;
    md += `## अनुसूचीहरू (Schedules)\n\n`;
    schedules.forEach((sch, idx) => {
      const aid = formatAnusuchiIdOnly(sch.anusuchi_id);
      const atitle = formatAnusuchiTitleClean(sch.anusuchi_title);
      const schAnchor = `sch-${idx + 1}`;
      md += `<a id="${schAnchor}"></a>\n`;
      md += `### ${aid}: ${atitle}\n\n`;
      md += `| विवरण | अनुसूची जानकारी |\n`;
      md += `| :--- | :--- |\n`;
      md += `| **अनुसूची नम्बर** | **${aid}** |\n`;
      md += `| **शीर्षक** | ${atitle} |\n`;
      if (sch.anusuchi_print_page) {
        const asciiPage = devaToNum(sch.anusuchi_print_page);
        const physicalPage = toPhysicalPdfPage(doc.path, asciiPage);
        const pageLabel =
          physicalPage !== asciiPage
            ? `पृष्ठ ${sch.anusuchi_print_page} (PDF पृष्ठ ${toDeva(physicalPage)})`
            : `पृष्ठ ${sch.anusuchi_print_page}`;
        const syncHint = encodeURIComponent(`${aid} ${atitle || ''}`.trim());
        md += `| **PDF पृष्ठ (Print Page)** | **${pageLabel}** [🔗 PDF सिंक गर्नुहोस्](sync://${asciiPage}?q=${syncHint}) |\n`;
      }
      md += `\n`;
      const schSummary = findBestDafaRecordForRow(sch, cachedDafaMap, canonicalIndex);
      const schUpText = schSummary?.updafaSummary?.trim() || '';
      const schUpItems = Array.isArray(schSummary?.updafaItems) ? schSummary.updafaItems : [];
      if (schSummary?.summaryNepali?.trim() || schUpText || schUpItems.length > 0) {
        md += `> **नोट/विवरण:** ${schSummary?.summaryNepali?.trim() || 'उपदफा विवरण तल उपलब्ध छ।'}\n`;
        if (schUpText) {
          md += `>\n> **उपदफा सारांश:** ${schUpText.replace(/\n+/g, '\n> ')}\n`;
        }
        if (schUpItems.length > 0) {
          md += `>\n> **उपदफा बुँदागत विवरण:**\n`;
          for (const u of schUpItems) {
            const titlePart = u.title ? ` **${u.title}:**` : '';
            md += `> - **${u.label}**${titlePart} ${u.summaryNepali}\n`;
          }
        }
        md += `\n`;
      }
    });
  }

  md += `---\n\n`;
  md += `**स्रोत, चेतावनी तथा अस्वीकरण (Source, Warning & Disclaimer):**\n\n`;
  md += `- **स्रोत:** नेपाल कानून आयोग (**lawcommission.gov.np**), नेपाल राजपत्र (**dop.gov.np**) तथा सर्वोच्च अदालत (**supremecourt.gov.np**)।\n`;
  md += `- **अस्वीकरण:** यस प्लेटफर्ममा उपलब्ध कानूनी दस्तावेज तथा सारांशहरू केवल शैक्षिक तथा अध्ययन प्रयोजनका लागि मात्र हुन्। आधिकारिक कानूनी प्रयोजनका लागि मूल सरकारी स्रोत वा नेपाल राजपत्र नै मान्य हुनेछ।\n`;
  md += `- **चेतावनी:** कृपया यी सरकारी तथा कानूनी दस्तावेजहरूको गलत प्रयोग, अनधिकृत फेरबदल, कीर्ते वा व्यावसायिक दुरुपयोग नगर्नुहोला।\n`;

  return {
    id: doc.path,
    filename: doc.filename,
    title: cleanDocTitle,
    folderName: doc.folderName,
    pdfPath: doc.path,
    markdownContent: md,
    totalSections: sections.length,
    totalSchedules: schedules.length,
    toc,
  };
}
