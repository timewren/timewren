import Link from "next/link";
import { getMarketingUrl } from "@/lib/config";
import { BLOG_POSTS } from "@/lib/marketing/blog-posts";

export type Crumb = { name: string; path: string };

/**
 * Synlig sti plus den tilsvarende BreadcrumbList, så de to ikke kan komme ud
 * af trit. Forsiden er altid første led; sidste led er siden selv.
 */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  const trail = [{ name: "Forside", path: "/" }, ...items];
  const base = getMarketingUrl();
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: new URL(c.path, base).href,
    })),
  };
  return (
    <nav aria-label="Brødkrummer" className="text-sm text-tt-graa">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: statisk JSON-LD
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <ol className="flex flex-wrap gap-x-2 gap-y-1">
        {trail.map((c, i) => (
          <li key={c.path} className="flex gap-x-2">
            {i > 0 && <span aria-hidden="true">/</span>}
            {i < trail.length - 1 ? (
              <Link
                href={c.path}
                className="text-tt-gran underline underline-offset-2"
              >
                {c.name}
              </Link>
            ) : (
              <span aria-current="page">{c.name}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function BlogBreadcrumbs({ slug }: { slug: string }) {
  const post = BLOG_POSTS.find((p) => p.slug === slug);
  if (!post) throw new Error(`Ukendt blogindlæg: ${slug}`);
  return (
    <Breadcrumbs
      items={[
        { name: "Blog", path: "/blog" },
        { name: post.title, path: `/blog/${slug}` },
      ]}
    />
  );
}
