const ASCII_TO_DEVA: Record<string, string> = {
  '0': '०',
  '1': '१',
  '2': '२',
  '3': '३',
  '4': '४',
  '5': '५',
  '6': '६',
  '7': '७',
  '8': '८',
  '9': '९',
};

const DEVA_TO_ASCII: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

export function toDevaDigitsStr(input: string): string {
  return String(input || '').replace(/[0-9]/g, ch => ASCII_TO_DEVA[ch] || ch);
}

export function toAsciiDigitsStr(input: string): string {
  return String(input || '').replace(/[०-९]/g, ch => DEVA_TO_ASCII[ch] || ch);
}

export interface PdfFilenameValidationResult {
  valid: boolean;
  canonicalName: string;
  lawTitle: string;
  amendmentLabel: string;
  issueDateBs: string;
  errors: string[];
}

export function normalizeBsIssueDate(raw: string): string {
  const ascii = toAsciiDigitsStr(String(raw || '').trim())
    .replace(/[./]/g, '-')
    .replace(/\s+/g, '');
  const m = ascii.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return toDevaDigitsStr(String(raw || '').trim());
  const y = m[1];
  const mo = m[2].padStart(2, '0');
  const d = m[3].padStart(2, '0');
  return toDevaDigitsStr(`${y}-${mo}-${d}`);
}

export function composeNepaliPdfFilename(params: {
  lawTitle: string;
  amendmentLabel: string;
  issueDateBs: string;
}): string {
  const rawTitle = toDevaDigitsStr(String(params.lawTitle || '').trim()).replace(/\.pdf$/i, '').trim();
  const amend = toDevaDigitsStr(String(params.amendmentLabel || '').trim())
    .replace(/^[()]+|[()]+$/g, '')
    .trim();
  const date = normalizeBsIssueDate(params.issueDateBs);

  if (!rawTitle && !amend && !date) return '';

  let titlePart = rawTitle;
  if (amend) {
    // Place amendment inside parentheses nicely before ऐन/नियमावली/निर्देशिका/etc. if suffix matches, or append cleanly
    const suffixMatch = rawTitle.match(
      /^(.+?)\s+((?:संविधान|संहिता|ऐन|नियमावली|नियमहरू|निर्देशिका|अध्यादेश|कार्यविधि|गठन आदेश|आदेश).*)$/
    );
    if (suffixMatch) {
      titlePart = `${suffixMatch[1].trim()} (${amend}) ${suffixMatch[2].trim()}`;
    } else {
      titlePart = `${rawTitle} (${amend})`;
    }
  }

  return `${titlePart}${date ? `,${date}` : ''}.pdf`;
}

/**
 * Validates Nepali PDF filename adhering to:
 * - Devanagari Nepali script
 * - Amendment number/label e.g. "(आठौँ संसोधन २०५६)" or "(छैठौँ संशोधन)"
 * - Comma `,` followed by Nepali BS issue date e.g. ",२०५७-०३-०७.pdf"
 * Example: जग्गा नापजाँच (आठौँ संसोधन २०५६) ऐन २०१९,२०५७-०३-०७.pdf
 */
export function validateNepaliSubmissionFilename(rawFilename: string): PdfFilenameValidationResult {
  const errors: string[] = [];
  let clean = String(rawFilename || '')
    .normalize('NFC')
    .replace(/[\r\n\t\0]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) {
    return {
      valid: false,
      canonicalName: '',
      lawTitle: '',
      amendmentLabel: '',
      issueDateBs: '',
      errors: ['PDF को नाम अनिवार्य छ।'],
    };
  }

  if (clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
    errors.push('PDF नाममा "/", "\\" वा ".." प्रयोग गर्न पाइँदैन।');
  }

  if (!/\.pdf$/i.test(clean)) {
    clean = `${clean}.pdf`;
  } else {
    clean = clean.replace(/\.pdf$/i, '.pdf');
  }

  const baseWithoutExt = clean.slice(0, -4).trim();
  if (baseWithoutExt.length < 6) {
    errors.push('PDF नाम अत्यन्त छोटो छ।');
  }
  if (clean.length > 260) {
    errors.push('PDF नाम २६० अक्षरभन्दा कम हुनुपर्छ।');
  }

  // Must contain Nepali Devanagari characters
  const devaMatches = baseWithoutExt.match(/[\u0900-\u097F]/g) || [];
  if (devaMatches.length < 4) {
    errors.push('PDF नाम शुद्ध नेपाली देवनागरी अक्षरमा हुनुपर्छ।');
  }
  if (/[A-Za-z]/.test(baseWithoutExt)) {
    errors.push('PDF नाममा अङ्ग्रेजी अक्षर प्रयोग नगरी नेपाली देवनागरीमा मात्र लेख्नुहोस्।');
  }

  // Must have comma followed by BS issue date (YYYY-MM-DD)
  const commaIdx = baseWithoutExt.lastIndexOf(',');
  let issueDateBs = '';
  let titleSection = baseWithoutExt;

  if (commaIdx === -1) {
    errors.push('नामको अन्त्यमा अल्पविराम (,) र जारी मिति (जस्तै: ,२०५७-०३-०७.pdf) अनिवार्य राख्नुहोस्।');
  } else {
    titleSection = baseWithoutExt.slice(0, commaIdx).trim();
    const rawDatePart = baseWithoutExt.slice(commaIdx + 1).trim();
    const asciiDate = toAsciiDigitsStr(rawDatePart);
    const dm = asciiDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!dm) {
      errors.push('अल्पविराम (,) पछि सही जारी मिति ढाँचा (जस्तै: २०५७-०३-०७) राख्नुहोस्।');
    } else {
      const year = parseInt(dm[1], 10);
      const month = parseInt(dm[2], 10);
      const day = parseInt(dm[3], 10);
      if (year < 1990 || year > 2150 || month < 1 || month > 12 || day < 1 || day > 32) {
        errors.push('जारी मिति वि.सं. साल-महिना-गते मिलेन (जस्तै: २०५७-०३-०७)।');
      } else {
        issueDateBs = normalizeBsIssueDate(asciiDate);
      }
    }
  }

  // Must include संशोधन / संसोधन details
  let amendmentLabel = '';
  const parenMatches = Array.from(titleSection.matchAll(/\(([^()]{2,120})\)/g));
  const amendmentParen = parenMatches.find(m =>
    /(संशोधन|संसोधन|संस्करण|पहिलो|दोस्रो|तेस्रो|चौथो|पाँचौँ|छैठौँ|छैटौँ|सातौँ|आठौँ|नवौँ|दशौँ|एघारौँ|बाह्रौँ)/.test(
      m[1]
    )
  );
  if (amendmentParen) {
    amendmentLabel = amendmentParen[1].trim();
  } else if (/(संशोधन|संसोधन)/.test(titleSection)) {
    amendmentLabel = 'संशोधन';
  } else {
    errors.push(
      'PDF नाममा संशोधन नम्बर/विवरण कोष्ठकमा राख्नुहोस् (जस्तै: (छैठौँ संशोधन) वा (आठौँ संसोधन २०५६))।'
    );
  }

  const canonicalName =
    issueDateBs && titleSection
      ? `${toDevaDigitsStr(titleSection)},${issueDateBs}.pdf`
      : toDevaDigitsStr(clean);

  return {
    valid: errors.length === 0,
    canonicalName,
    lawTitle: toDevaDigitsStr(titleSection),
    amendmentLabel: toDevaDigitsStr(amendmentLabel),
    issueDateBs,
    errors,
  };
}
