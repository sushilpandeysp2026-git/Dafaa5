import type { GroundingSource } from '../types.js';

export interface LiveWebSearchItem {
  title: string;
  uri: string;
  snippet: string;
  sourceEngine: 'duckduckgo' | 'bing' | 'wikipedia';
}

export interface LiveWebSearchResult {
  items: LiveWebSearchItem[];
  groundingSources: GroundingSource[];
  searchQueries: string[];
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function decodeHtmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTags(raw: string): string {
  return decodeHtmlEntities(String(raw || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDuckDuckGoHref(rawHref: string): string {
  const decoded = decodeHtmlEntities(String(rawHref || '').trim());
  if (!decoded) return '';
  let fullUrl = decoded;
  if (fullUrl.startsWith('//')) {
    fullUrl = `https:${fullUrl}`;
  } else if (fullUrl.startsWith('/')) {
    fullUrl = `https://duckduckgo.com${fullUrl}`;
  }
  try {
    const parsed = new URL(fullUrl);
    if (parsed.hostname.includes('duckduckgo.com')) {
      const uddg = parsed.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) {
        return uddg;
      }
      if (parsed.pathname.includes('/y.js')) {
        return '';
      }
    }
    return /^https?:\/\//i.test(parsed.toString()) ? parsed.toString() : '';
  } catch {
    return /^https?:\/\//i.test(fullUrl) ? fullUrl : '';
  }
}

function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

async function searchDuckDuckGoHtml(query: string, timeoutMs = 6000): Promise<LiveWebSearchItem[]> {
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'ne,en-US;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const html = await res.text();
    if (!html || html.length < 500) return [];

    const items: LiveWebSearchItem[] = [];
    const blockRegex =
      /<div[^>]*class="[^"]*results_links[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
    let m: RegExpExecArray | null;
    while ((m = blockRegex.exec(html)) !== null && items.length < 8) {
      const block = m[1];
      const linkMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const uri = resolveDuckDuckGoHref(linkMatch[1]);
      const title = stripTags(linkMatch[2]);
      if (!uri || !title) continue;
      const snippetMatch = block.match(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
        || block.match(/<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';
      items.push({ title, uri, snippet, sourceEngine: 'duckduckgo' });
    }

    // Fallback flat regex if layout classes differ slightly
    if (items.length === 0) {
      const flatRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let fm: RegExpExecArray | null;
      while ((fm = flatRegex.exec(html)) !== null && items.length < 8) {
        const uri = resolveDuckDuckGoHref(fm[1]);
        const title = stripTags(fm[2]);
        if (uri && title) {
          items.push({ title, uri, snippet: '', sourceEngine: 'duckduckgo' });
        }
      }
    }
    return items;
  } catch {
    return [];
  }
}

async function searchBingHtml(query: string, timeoutMs = 6000): Promise<LiveWebSearchItem[]> {
  try {
    const url = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=ne`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'ne,en-US;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const html = await res.text();
    if (!html || html.length < 1000) return [];

    const items: LiveWebSearchItem[] = [];
    const liRegex = /<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let m: RegExpExecArray | null;
    while ((m = liRegex.exec(html)) !== null && items.length < 8) {
      const block = m[1];
      const linkMatch =
        block.match(/<h2[^>]*>\s*<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i) ||
        block.match(/<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const uri = decodeHtmlEntities(linkMatch[1]);
      const title = stripTags(linkMatch[2]);
      if (!uri || !title || uri.includes('bing.com/ck/')) continue;
      const snipMatch =
        block.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i) ||
        block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const snippet = snipMatch ? stripTags(snipMatch[1]) : '';
      items.push({ title, uri, snippet, sourceEngine: 'bing' });
    }
    return items;
  } catch {
    return [];
  }
}

async function searchWikipediaApi(
  query: string,
  lang: 'ne' | 'en',
  timeoutMs = 5000
): Promise<LiveWebSearchItem[]> {
  try {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&srlimit=3&format=json&utf8=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'DafaLegalPortal/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const data: any = await res.json();
    const list = Array.isArray(data?.query?.search) ? data.query.search : [];
    return list.map((row: any) => {
      const title = String(row?.title || '').trim();
      const snippet = stripTags(String(row?.snippet || ''));
      const uri = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
      return {
        title: `${title} (Wikipedia ${lang === 'ne' ? 'नेपाली' : 'EN'})`,
        uri,
        snippet,
        sourceEngine: 'wikipedia' as const,
      };
    });
  } catch {
    return [];
  }
}

function isOfficialNepalLegalHost(uri: string): number {
  const lower = uri.toLowerCase();
  if (
    lower.includes('lawcommission.gov.np') ||
    lower.includes('dop.gov.np') ||
    lower.includes('supremecourt.gov.np') ||
    lower.includes('molcpa.gov.np') ||
    lower.includes('dos.gov.np') ||
    lower.includes('dolma.gov.np')
  ) {
    return 3;
  }
  if (lower.includes('.gov.np')) return 2;
  if (lower.includes('.org.np') || lower.includes('wikipedia.org')) return 1;
  return 0;
}

/**
 * Performs live outbound web search across DuckDuckGo, Bing, and Wikipedia
 * so external internet queries always retrieve genuine clickable web sources
 * even if Gemini's built-in googleSearch grounding quota is temporarily limited.
 */
export async function searchLiveWebSources(
  rawQuery: string,
  maxResults = 6
): Promise<LiveWebSearchResult> {
  const cleanQuery = String(rawQuery || '').replace(/\s+/g, ' ').trim();
  if (!cleanQuery) {
    return { items: [], groundingSources: [], searchQueries: [] };
  }

  const hasDevanagari = /[\u0900-\u097F]/.test(cleanQuery);
  const legalFocusedQuery =
    hasDevanagari || /nepal|ऐन|नियम|कानुन|अध्यादेश|अदालत|राजपत्र|सरकार/i.test(cleanQuery)
      ? cleanQuery
      : `${cleanQuery} Nepal`;

  const searchQueries = [legalFocusedQuery];

  const [ddgPrimary, bingPrimary, wikiNe, wikiEn] = await Promise.all([
    searchDuckDuckGoHtml(legalFocusedQuery, 6500),
    searchBingHtml(legalFocusedQuery, 6500),
    searchWikipediaApi(cleanQuery, 'ne', 4500),
    searchWikipediaApi(cleanQuery, 'en', 4500),
  ]);

  let combined = [...ddgPrimary, ...bingPrimary, ...wikiNe, ...wikiEn];

  // If query yielded very few results, retry with broader Nepali or trimmed 4-word query
  if (combined.length < 2) {
    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    const broadQuery = hasDevanagari
      ? `${tokens.slice(0, 5).join(' ')} नेपाल`
      : tokens.length > 4
      ? tokens.slice(0, 4).join(' ')
      : `${cleanQuery} law`;
    if (broadQuery && broadQuery !== legalFocusedQuery) {
      searchQueries.push(broadQuery);
      const [ddg2, bing2, wikiNe2, wikiEn2] = await Promise.all([
        searchDuckDuckGoHtml(broadQuery, 5500),
        searchBingHtml(broadQuery, 5500),
        searchWikipediaApi(broadQuery, 'ne', 4000),
        searchWikipediaApi(broadQuery, 'en', 4000),
      ]);
      combined = [...combined, ...ddg2, ...bing2, ...wikiNe2, ...wikiEn2];
    }
  }

  const seenUrls = new Set<string>();
  const deduped: LiveWebSearchItem[] = [];
  for (const item of combined) {
    if (!item.uri || !item.title) continue;
    const norm = normalizeUrlForDedup(item.uri);
    if (seenUrls.has(norm)) continue;
    seenUrls.add(norm);
    deduped.push(item);
  }

  deduped.sort((a, b) => {
    const scoreDiff = isOfficialNepalLegalHost(b.uri) - isOfficialNepalLegalHost(a.uri);
    if (scoreDiff !== 0) return scoreDiff;
    const engRank = (e: LiveWebSearchItem['sourceEngine']) =>
      e === 'duckduckgo' ? 3 : e === 'bing' ? 2 : 1;
    return engRank(b.sourceEngine) - engRank(a.sourceEngine);
  });

  const finalItems = deduped.slice(0, maxResults);
  const groundingSources: GroundingSource[] = finalItems.map(item => ({
    uri: item.uri,
    title: item.title,
  }));

  return {
    items: finalItems,
    groundingSources,
    searchQueries,
  };
}
