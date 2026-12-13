export interface ProductPriceResult {
  price: number;
  currency: string;
  pageTitle?: string;
}

export interface NewsItem {
  title: string;
  link: string;
  pubDate?: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .trim();
}

export async function fetchProductPrice(url: string): Promise<ProductPriceResult | null> {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  try {
    const res = await fetch(parsed.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language": "en-IN,en;q=0.9",
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const html = await res.text();

    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = titleMatch ? decodeXmlEntities(titleMatch[1]).slice(0, 120) : undefined;

    // 1. Meta tags (OpenGraph / schema.org)
    const metaPriceMatch =
      html.match(/<meta[^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([\d,]+(?:\.\d+)?)["']/i) ??
      html.match(/itemprop=["']price["'][^>]+content=["']([\d,]+(?:\.\d+)?)["']/i);
    if (metaPriceMatch) {
      const val = Number(metaPriceMatch[1].replace(/,/g, ""));
      if (Number.isFinite(val) && val > 0) {
        const currMatch = html.match(/<meta[^>]+(?:property|name)=["'](?:product:price:currency|og:price:currency)["'][^>]+content=["']([A-Z]{3})["']/i);
        return { price: val, currency: currMatch?.[1] || "INR", pageTitle };
      }
    }

    // 2. JSON-LD offers.price
    const jsonLdMatch = html.match(/"price"\s*:\s*"?([\d,]+(?:\.\d+)?)"?/i);
    if (jsonLdMatch) {
      const val = Number(jsonLdMatch[1].replace(/,/g, ""));
      if (Number.isFinite(val) && val > 0) {
        const currMatch = html.match(/"priceCurrency"\s*:\s*"([A-Z]{3})"/i);
        return { price: val, currency: currMatch?.[1] || "INR", pageTitle };
      }
    }

    // 3. Common visible currency patterns (₹ / Rs. / INR / $)
    const visibleInr = html.match(/(?:₹|Rs\.?\s*|INR\s*)([\d,]{2,}(?:\.\d{1,2})?)/i);
    if (visibleInr) {
      const val = Number(visibleInr[1].replace(/,/g, ""));
      if (Number.isFinite(val) && val > 0) {
        return { price: val, currency: "INR", pageTitle };
      }
    }

    const visibleUsd = html.match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
    if (visibleUsd) {
      const val = Number(visibleUsd[1].replace(/,/g, ""));
      if (Number.isFinite(val) && val > 0) {
        return { price: val, currency: "USD", pageTitle };
      }
    }

    return null;
  } catch {
    return null;
  }
}

export async function fetchNewsHeadlines(topic: string, limit = 5): Promise<NewsItem[]> {
  const cleanTopic = topic.trim();
  if (!cleanTopic) return [];
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
    cleanTopic
  )}&hl=en-IN&gl=IN&ceid=IN:en`;

  try {
    const res = await fetch(rssUrl, {
      headers: { "User-Agent": "KittyAssistant/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const xml = await res.text();

    const items: NewsItem[] = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
      const block = match[1];
      const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
      const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
      const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
      if (titleMatch && linkMatch) {
        items.push({
          title: decodeXmlEntities(titleMatch[1]),
          link: decodeXmlEntities(linkMatch[1]),
          pubDate: dateMatch ? decodeXmlEntities(dateMatch[1]) : undefined,
        });
      }
    }
    return items;
  } catch {
    return [];
  }
}

export async function generateExpenseChartImage(params: {
  title: string;
  categories: Array<{ label: string; amount: number }>;
  currency?: string;
}): Promise<Buffer | null> {
  if (params.categories.length === 0) return null;
  const labels = params.categories.map((c) => c.label.slice(0, 18));
  const data = params.categories.map((c) => Math.round(c.amount * 100) / 100);
  const currency = params.currency || "INR";

  const chartConfig = {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: `Spending (${currency})`,
          data,
          backgroundColor: [
            "#4f46e5",
            "#0ea5e9",
            "#10b981",
            "#f59e0b",
            "#ef4444",
            "#8b5cf6",
          ],
          borderRadius: 6,
        },
      ],
    },
    options: {
      plugins: {
        title: {
          display: true,
          text: params.title,
          font: { size: 16 },
        },
        legend: { display: false },
      },
      scales: {
        y: { beginAtZero: true },
      },
    },
  };

  try {
    const res = await fetch("https://quickchart.io/chart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        width: 720,
        height: 420,
        backgroundColor: "#ffffff",
        format: "png",
        chart: chartConfig,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}
