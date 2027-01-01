/**
 * What a search engine reads about this service and a person does not see: the sitemap, and the page's facts as
 * structured data (1 January 2027). Google Search Console that day held a sitemap for dap.solutions and for DAP Foundry
 * and none for Bellwether, and the page carried no structured data, so a search engine had only its words to go by.
 *
 * Nothing is typed twice. The description is the page's own, the price is the live setting's, and the places come from
 * the source registry, so none of them can say something the service does not do.
 */

import { enabledSources } from './sources.js';

/** The firm, by the id its own site gives it, so a search engine joins the two. */
const FIRM = { '@type': 'Organization', '@id': 'https://dap.solutions/#organization', name: 'Dartmouth Advisory Partners', url: 'https://dap.solutions/' };
const PLACES = { CA: 'Canada', US: 'United States', UK: 'United Kingdom', EU: 'European Union' };

/**
 * One page, so one address. No date: the page changes with the record, and a date typed here would soon be wrong.
 *
 * @param {string} home the page's canonical address
 */
export function sitemapXml(home) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${home}</loc></url>\n</urlset>\n`;
}

/**
 * @param {{ home: string, description: string, price?: string | null }} page the page's address and its own
 *   description, and the price of a call while calls are priced, as "$0.01"
 */
export function pageData({ home, description, price = null }) {
  const active = enabledSources();
  const amount = /^\$(\d+(?:\.\d+)?)$/.exec(price ?? '')?.[1];
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    '@id': `${home}#service`,
    name: 'DAP Bellwether',
    url: home,
    description,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Any',
    inLanguage: 'en-CA',
    areaServed: Object.keys(PLACES)
      .filter((j) => active.some((s) => s.jurisdiction === j))
      .map((j) => ({ '@type': 'Place', name: PLACES[j] })),
    provider: FIRM,
    isPartOf: { '@type': 'WebSite', '@id': 'https://dap.solutions/#website', url: 'https://dap.solutions/' },
    ...(amount ? { offers: { '@type': 'Offer', price: amount, priceCurrency: 'USD', description: 'One call to a data tool, paid in USDC on Base' } } : {}),
  };
}

/** JSON for a script element: no "<" can end it early. */
export const dataBlock = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
