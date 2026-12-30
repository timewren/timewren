"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import {
  type AccountingProviderId,
  PROVIDER_NAMES,
} from "@/lib/invoices/provider-vat";
import { SUPPLY_TYPES, type SupplyType } from "@/lib/invoices/vat-case";
import type { RouterOutputs } from "@/lib/trpc/routers";
import { trpc } from "@/providers/trpc-provider";

export interface InvoiceExportAnswers {
  supplyType?: SupplyType;
  allowUnlinkedCreditNote?: boolean;
  /** The earlier attempt that the user has found made no draft. */
  checkedAttemptId?: string;
}

type Question = RouterOutputs["accountingVat"]["questions"][number];

/**
 * What the export must know about the invoices and cannot see itself: whether
 * a sale abroad is services or goods, what to do with a credit note whose
 * invoice is not in the accounting system, and whether an earlier export
 * without an answer made a draft there.
 */
export function useExportQuestions(
  provider: AccountingProviderId,
  invoiceIds: string[],
  enabled = true,
) {
  const { data, isLoading, isError } = trpc.accountingVat.questions.useQuery(
    { provider, invoiceIds },
    { enabled: enabled && invoiceIds.length > 0, staleTime: 0 },
  );
  const [given, setGiven] = useState<Record<string, InvoiceExportAnswers>>({});
  const questions = (data ?? [])
    .filter((q) => invoiceIds.includes(q.invoiceId))
    .map((q) =>
      q.supplyType?.onlyWithoutLink &&
      !given[q.invoiceId]?.allowUnlinkedCreditNote
        ? { ...q, supplyType: null }
        : q,
    );
  const answersFor = (invoiceId: string): InvoiceExportAnswers => {
    const question = questions.find((q) => q.invoiceId === invoiceId);
    const answer = given[invoiceId];
    return {
      supplyType: question?.supplyType
        ? (answer?.supplyType ?? question.supplyType.suggested ?? undefined)
        : undefined,
      allowUnlinkedCreditNote:
        (question?.creditNote && answer?.allowUnlinkedCreditNote) || undefined,
      // Ticked for one attempt; a later one must be checked again.
      checkedAttemptId:
        question?.earlierAttemptId &&
        answer?.checkedAttemptId === question.earlierAttemptId
          ? question.earlierAttemptId
          : undefined,
    };
  };
  return {
    provider,
    questions,
    answersFor,
    answer: (invoiceId: string, answers: InvoiceExportAnswers) =>
      setGiven((all) => ({
        ...all,
        [invoiceId]: { ...all[invoiceId], ...answers },
      })),
    /** A failed lookup does not block: the server says what is missing. */
    ready:
      isError ||
      (!isLoading &&
        questions.every(
          (q) => !q.supplyType || answersFor(q.invoiceId).supplyType,
        )),
  };
}

export function ExportQuestions({
  state,
  showNumbers = false,
}: {
  state: ReturnType<typeof useExportQuestions>;
  /** Names the invoice in each question, when there are several. */
  showNumbers?: boolean;
}) {
  if (state.questions.length === 0) return null;
  return (
    <div className="space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-800">
      {state.questions.map((question) => (
        <InvoiceQuestions
          key={question.invoiceId}
          question={question}
          provider={PROVIDER_NAMES[state.provider]}
          showNumber={showNumbers}
          answers={state.answersFor(question.invoiceId)}
          onAnswer={(answers) => state.answer(question.invoiceId, answers)}
        />
      ))}
    </div>
  );
}

function InvoiceQuestions({
  question,
  provider,
  showNumber,
  answers,
  onAnswer,
}: {
  question: Question;
  provider: string;
  showNumber: boolean;
  answers: InvoiceExportAnswers;
  onAnswer: (answers: InvoiceExportAnswers) => void;
}) {
  const t = useTranslations("invoices.exportQuestions");
  const id = useId();
  const number = question.invoiceNumber;
  return (
    <>
      {question.earlierAttemptId && (
        <div>
          <p
            id={`${id}-attempt`}
            className="text-sm text-gray-600 dark:text-gray-400"
          >
            {t("earlierAttemptHint", { provider })}
          </p>
          <label className="mt-2 flex items-start gap-2 text-sm text-gray-900 dark:text-white">
            <input
              type="checkbox"
              checked={!!answers.checkedAttemptId}
              onChange={(e) =>
                onAnswer({
                  checkedAttemptId: e.target.checked
                    ? (question.earlierAttemptId ?? undefined)
                    : undefined,
                })
              }
              aria-describedby={`${id}-attempt`}
              className="mt-0.5 h-4 w-4 accent-tt-gran"
            />
            {showNumber
              ? t("notThereFor", { number, provider })
              : t("notThere", { provider })}
          </label>
        </div>
      )}
      {question.creditNote && (
        <div>
          <p
            id={`${id}-credit`}
            className="text-sm text-gray-600 dark:text-gray-400"
          >
            {t(
              question.creditNote.originalExported
                ? "exportedHint"
                : "notExportedHint",
              { number: question.creditNote.originalNumber ?? "", provider },
            )}
          </p>
          <label className="mt-2 flex items-start gap-2 text-sm text-gray-900 dark:text-white">
            <input
              type="checkbox"
              checked={answers.allowUnlinkedCreditNote ?? false}
              onChange={(e) =>
                onAnswer({ allowUnlinkedCreditNote: e.target.checked })
              }
              aria-describedby={`${id}-credit`}
              className="mt-0.5 h-4 w-4 accent-tt-gran"
            />
            {showNumber ? t("unlinkedFor", { number }) : t("unlinked")}
          </label>
        </div>
      )}
      {question.supplyType && (
        <fieldset aria-describedby={`${id}-supply`}>
          <legend className="text-sm font-medium text-gray-900 dark:text-white">
            {showNumber ? t("supplyTypeFor", { number }) : t("supplyType")}
          </legend>
          <p
            id={`${id}-supply`}
            className="mt-1 text-sm text-gray-600 dark:text-gray-400"
          >
            {t("supplyTypeHint")}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1">
            {SUPPLY_TYPES.map((type) => (
              <label
                key={type}
                className="flex min-h-8 items-center gap-2 text-sm text-gray-900 dark:text-white"
              >
                <input
                  type="radio"
                  name={`${id}-supply-type`}
                  checked={answers.supplyType === type}
                  onChange={() => onAnswer({ supplyType: type })}
                  className="h-4 w-4 accent-tt-gran"
                />
                {t(type)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
    </>
  );
}
