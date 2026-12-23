import { Download } from "lucide-react";
import Link from "next/link";
import {
  TEMPLATES,
  type Template,
  type TemplateKey,
} from "@/lib/marketing/templates";
import { mk } from "./mk";

/** Skabelonerne som en liste med ét klik pr. fil. Ingen login, ingen mail. */
export function TemplateDownloads({
  keys,
  showPages = false,
}: {
  keys: TemplateKey[];
  /** Link til siden med eksempel og vejledning (kun på /skabeloner). */
  showPages?: boolean;
}) {
  return (
    <ul className="divide-y divide-tt-streg rounded-[14px] border border-tt-streg bg-tt-papir">
      {keys.map((key) => {
        const t: Template = TEMPLATES[key];
        return (
          <li
            key={key}
            className="flex flex-wrap items-center justify-between gap-4 p-5"
          >
            <div className="max-w-[46ch] min-w-0">
              <p className="font-semibold text-tt-blaek">{t.title}</p>
              <p className="mt-1 text-base leading-relaxed text-tt-graa">
                {t.description}
                {showPages && t.page && (
                  <>
                    {" "}
                    <Link href={t.page} className={mk.link}>
                      Se eksempel og vejledning
                      <span className="sr-only"> til {t.title}</span>
                    </Link>
                  </>
                )}
              </p>
            </div>
            <a href={t.file} download className={`${mk.btnSecondary} gap-2`}>
              <Download aria-hidden="true" className="h-4 w-4" />
              <span>
                Hent {t.format}
                <span className="sr-only">: {t.title}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
