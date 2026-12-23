# TimeWren guides

English articles live in `content/guides/en` and German articles in `content/guides/de`. Use the filename as the public slug. Pair articles on the same topic in `translatedSlugs` in `src/lib/brands/timewren-guides.ts` even when the worked examples differ. Leave standalone guides unpaired. The indexes, RSS feeds, canonical links, hreflang, Article data and sitemap read the same content.

Use quoted title, description, date, updated and related fields. List related slugs in the same language, separated by commas. End with a level-two FAQ or Häufige Fragen and level-three questions. Use one ProductLink for contextual pricing. The shared footer provides the Cloud trial link with the article slug as `kilde`. CalculatorLink renders its text without a link when the calculator is absent from the marketing route list for that language.

Before publishing guides that use CalculatorLink, ship the calculator routes first (PR #1480). Check the rendered article links in both languages. English targets start with `/calculators/` and German targets with `/de/calculators/`. The hourly rate calculator takes monthly expenses and income, so divide annual amounts by 12.

For editorial checks, run `npx vitest run src/lib/timewren-guides`. Check the published HTML on both screen sizes, including any wide tables and the final registration link. Review VAT and privacy examples against the linked official sources before changing their scope.
