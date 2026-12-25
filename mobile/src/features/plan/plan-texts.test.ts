import da from '~/translations/da.json';
import de from '~/translations/de.json';
import en from '~/translations/en.json';
import es from '~/translations/es.json';

// Privat har højst 10 aktive kunder, og fakturering er med i alle planer (plan-caps.ts på web).
it.each([['da', da], ['de', de], ['en', en], ['es', es]])('lover kun det, Privat indeholder (%s)', (_language, texts) => {
  const { clients } = texts.plan.features;
  for (const text of [texts.billing.plans.privat.body, clients.title]) {
    expect(text).toContain('10');
    expect(text).not.toMatch(/ubegræns|unlimited|unbegrenzt|ilimitad/i);
  }
  for (const text of [texts.billing.plans.privat.body, texts.plan.intro])
    expect(text).not.toMatch(/uden faktur|without teams|no invoic|ohne rechnung|sin factur/i);
  expect(texts.plan.badge).toBe(texts.billing.plans.privat.title);
});
