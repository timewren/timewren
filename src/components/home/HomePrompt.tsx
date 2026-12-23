"use client";

import { CornerDownLeft, Loader2, Mic, MicOff, Save, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { useFirstLoadReady } from "@/components/dashboard/FirstLoadHold";
import {
  FreetextFindings,
  formatFreetextHours,
} from "@/components/time/FreetextEntryBox";
import { useFreetextSuggestion } from "@/components/time/useFreetextSuggestion";
import { useInlineClientCreate } from "@/hooks/useInlineClientCreate";
import { useLocalDictation } from "@/hooks/useLocalDictation";
import { useProjectListSummary } from "@/hooks/useProjectListSummary";
import { isNetworkError } from "@/lib/offline/queue";
import { pickAutoDeductPackage } from "@/lib/prepaid/auto-select";
import { canTakePrepaidHours } from "@/lib/prepaid/can-take-hours";
import { appendDictation } from "@/lib/speech/local-speech";
import { rangeToISO } from "@/lib/time/entry-range";
import { trpc } from "@/providers/trpc-provider";
import { createOrQueue } from "@/stores/offlineQueueStore";
import { canSaveHomeDraft, isTypingTarget } from "./home-logic";

interface Props {
  showClients: boolean;
  showProjects: boolean;
  /** Klippekort-modul slået til OG planen har klippekort */
  showKlippekort: boolean;
  /** Tid fra en beregner på timetrack.dk (useCalculatorDraft), fx "1 t 45 min". */
  prefill?: string | null;
}

/**
 * Hjem: "Skriv hvad du lavede" → forslag inline → bekræft → gemt.
 * Samme parser (og AI-fallback med egen nøgle) som formularen på
 * /dashboard/time/new — intet gemmes uden at brugeren bekræfter.
 */
export function HomePrompt({
  showClients,
  showProjects,
  showKlippekort,
  prefill,
}: Props) {
  const t = useTranslations("home.prompt");
  const format = useFormatter();
  const inputId = useId();
  const hintId = useId();
  const descId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const utils = trpc.useUtils();

  const { data: clients, isLoading: clientsLoading } =
    trpc.clients.list.useQuery(undefined, { enabled: showClients });
  const { data: projects, isLoading: projectsLoading } = useProjectListSummary({
    enabled: showProjects,
  });
  // Tolk ikke mod tomme lister — så ligner et hurtigt Enter en fejl
  const listsLoading =
    (showClients && clientsLoading) || (showProjects && projectsLoading);

  const state = useFreetextSuggestion({
    clients: showClients ? clients : [],
    projects: showProjects ? projects : [],
  });
  const { text, setText, outcome, result, runParser, reset, nameOf } = state;

  const [description, setDescription] = useState("");
  const [usePrepaid, setUsePrepaid] = useState(false);
  // "2 t på Bager Hansen" uden en kunde ved det navn: kunden oprettes ved
  // gem, medmindre brugeren fortryder (nulstilles ved hver ny tolkning)
  const [dropNewClient, setDropNewClient] = useState(false);
  // Valgfrit projekt til kunden: et eksisterende navn vælges, et nyt
  // oprettes ved gem (nulstilles ved hver ny tolkning)
  const [projectText, setProjectText] = useState("");
  // Valgt projekt-id, når flere projekter på kunden har samme navn
  const [pickedProjectId, setPickedProjectId] = useState("");
  const { createClient } = useInlineClientCreate();
  const createProjectMutation = trpc.projects.create.useMutation();
  // Det, der allerede er oprettet for dette forslag: et nyt Gem efter en
  // fejlet tidspost genbruger kunden/projektet i stedet for at oprette igen
  const createdClients = useRef(new Map<string, string>());
  const createdProjects = useRef(new Map<string, string>());
  const descriptionRef = useRef<HTMLInputElement>(null);
  const projectInputId = useId();
  const projectListId = useId();
  const projectPickId = useId();

  // Udfyldes én gang og aldrig oven i det, brugeren selv har skrevet.
  useEffect(() => {
    if (prefill) setText((current) => current || `${prefill} `);
  }, [prefill, setText]);

  // Fokus i feltet ved åbning — kun med mus/trackpad, så telefonens
  // tastatur ikke springer op og dækker siden.
  const visible = useFirstLoadReady();
  useEffect(() => {
    if (visible && window.matchMedia?.("(pointer: fine)").matches) {
      inputRef.current?.focus();
    }
  }, [visible]);

  // "/" fokuserer feltet fra hvor som helst på Hjem (Ctrl+K er kommando-
  // paletten og røres ikke).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.defaultPrevented || isTypingTarget(e.target)) return;
      // Et åbent dialogvindue beholder fokus
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) {
        return;
      }
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const dictation = useLocalDictation({
    onFinal: (spoken) => setText((cur) => appendDictation(cur, spoken)),
  });

  // Ny tolkning → beskrivelsen følger forslaget (kan rettes inden gem)
  const parsedText = outcome?.text;
  // Kundenavnet tages kun ud af beskrivelsen, når kunden oprettes
  const parsedDescription =
    (showClients ? result?.newClientDescription : null) ??
    result?.description ??
    "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: nulstil kun ved ny tolkning
  useEffect(() => {
    setDescription(parsedDescription);
    setDropNewClient(false);
    setProjectText("");
    setPickedProjectId("");
  }, [parsedText, parsedDescription]);

  const dropPendingClient = () => {
    setDropNewClient(true);
    // Navnet hører til beskrivelsen igen ("Møde med Lars"), medmindre
    // brugeren selv har rettet den
    if (result && description === result.newClientDescription) {
      setDescription(result.description);
    }
  };

  // Klippekort: samme auto-træk-regel som formularen og extensionen (#422)
  const clientId = result?.clientId ?? null;
  const { data: prepaidPackages } = trpc.prepaid.listForTime.useQuery(
    { clientId: clientId ?? "" },
    { enabled: showKlippekort && !!clientId },
  );
  const prepaidCandidate = useMemo(() => {
    if (!showKlippekort || !clientId || !prepaidPackages) return null;
    const open = prepaidPackages.filter((p) => canTakePrepaidHours(p));
    const auto = pickAutoDeductPackage(
      open,
      undefined,
      result?.hours ?? undefined,
    );
    if (auto) return { pkg: auto, auto: true };
    return open.length === 1 ? { pkg: open[0], auto: false } : null;
  }, [showKlippekort, clientId, prepaidPackages, result?.hours]);
  const prepaidKey = prepaidCandidate
    ? `${parsedText}|${prepaidCandidate.pkg.id}`
    : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: forvælg én gang pr. tolkning/kort
  useEffect(() => {
    setUsePrepaid(prepaidCandidate?.auto ?? false);
  }, [prepaidKey]);

  const createMutation = trpc.time.create.useMutation();
  const [saving, setSaving] = useState(false);
  // Synkron vagt: state når ikke at opdatere mellem to hurtige Enter
  const savingRef = useRef(false);

  // Uden kunder og projekter (ny konto) er kunden valgfri: tiden gemmes som
  // intern tid, eller kunden oprettes fra teksten.
  const hasClientsOrProjects =
    (showClients && (clients?.length ?? 0) > 0) ||
    (showProjects && (projects?.length ?? 0) > 0);
  const needsClient = (showClients || showProjects) && hasClientsOrProjects;
  const pendingClientName =
    showClients &&
    result &&
    !result.clientId &&
    !result.projectId &&
    !dropNewClient
      ? result.newClientName
      : null;

  // Projektfeltet: når der er en kunde (fundet eller ny), men intet projekt
  const showProjectField =
    showProjects &&
    !!result &&
    !result.projectId &&
    (!!result.clientId || !!pendingClientName);
  const clientProjects = useMemo(
    () =>
      result?.clientId
        ? (projects ?? []).filter(
            (p) =>
              p.clientId === result.clientId &&
              p.status !== "archived" &&
              p.status !== "completed",
          )
        : [],
    [projects, result?.clientId],
  );
  const projectName = showProjectField ? projectText.trim() : "";
  // Projektnavne er ikke unikke: ved flere match skal brugeren vælge et
  // bestemt projekt (id), ellers kunne tiden ende på det forkerte
  const nameMatches = projectName
    ? clientProjects.filter(
        (p) => p.name.trim().toLowerCase() === projectName.toLowerCase(),
      )
    : [];
  // Et bevidst valg vinder over navnet. Falder det ud af matchene (fx
  // omdøbt i en anden fane), skal der vælges igen, aldrig gættes
  const pickLost =
    !!pickedProjectId && !nameMatches.some((p) => p.id === pickedProjectId);
  const matchedProject = pickedProjectId
    ? nameMatches.find((p) => p.id === pickedProjectId)
    : nameMatches.length === 1
      ? nameMatches[0]
      : undefined;
  const projectAmbiguous =
    pickLost || (nameMatches.length > 1 && !matchedProject);
  // Valgmulighederne formateres én gang. Samme navn og dato: kun id'et
  // skiller dem ad, og det fulde id, da præfikser kan være ens
  const pickLabels = nameMatches.map((p) =>
    t("projectPickOption", {
      name: p.name,
      created: format.dateTime(new Date(p.createdAt), { dateStyle: "medium" }),
    }),
  );
  const labelCounts = new Map<string, number>();
  for (const label of pickLabels) {
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const pickOptions = nameMatches.map((p, i) => ({
    id: p.id,
    label:
      (labelCounts.get(pickLabels[i]) ?? 0) > 1
        ? t("projectPickOptionWithId", {
            name: p.name,
            created: format.dateTime(new Date(p.createdAt), {
              dateStyle: "medium",
            }),
            id: p.id,
          })
        : pickLabels[i],
  }));
  const pendingProjectName =
    projectName && nameMatches.length === 0 && !pickLost ? projectName : null;
  const projectNameTooShort =
    !!pendingProjectName && pendingProjectName.length < 2;

  const canSave =
    !!result &&
    !projectNameTooShort &&
    !projectAmbiguous &&
    canSaveHomeDraft({
      hours: result.hours,
      description,
      clientId: result.clientId ?? (pendingClientName ? "new" : null),
      projectId: result.projectId,
      requireClientOrProject: needsClient,
    });

  // Mangler kun beskrivelsen, flyttes fokus dertil, så Enter gemmer
  const onlyDescriptionMissing =
    !!result &&
    result.hours !== null &&
    !description.trim() &&
    (!needsClient ||
      !!result.clientId ||
      !!result.projectId ||
      !!pendingClientName);
  // biome-ignore lint/correctness/useExhaustiveDependencies: kun ved ny tolkning
  useEffect(() => {
    if (onlyDescriptionMissing) descriptionRef.current?.focus();
  }, [parsedText]);

  const finish = useCallback(() => {
    reset();
    setDescription("");
    setUsePrepaid(false);
    setProjectText("");
    setPickedProjectId("");
    createdClients.current.clear();
    createdProjects.current.clear();
    inputRef.current?.focus();
  }, [reset]);

  /** Kunden fra teksten: oprettes én gang pr. forslag, også ved genforsøg. */
  const ensureClient = async (name: string) => {
    const key = name.toLowerCase();
    const known = createdClients.current.get(key);
    if (known) return known;
    const id = await createClient(name);
    if (id) createdClients.current.set(key, id);
    return id;
  };

  /** Nyt projekt på kunden: oprettes én gang pr. forslag. */
  const ensureProject = async (name: string, forClientId: string) => {
    const key = `${forClientId}\n${name.toLowerCase()}`;
    const known = createdProjects.current.get(key);
    if (known) return known;
    try {
      const project = await createProjectMutation.mutateAsync({
        name,
        clientId: forClientId,
      });
      createdProjects.current.set(key, project.id);
      await utils.projects.list.invalidate();
      toast.success(t("projectCreated", { name: project.name }));
      return project.id;
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t("projectCreateFailed"),
      );
      return null;
    }
  };

  const save = async () => {
    if (!result || !canSave || savingRef.current || result.hours === null) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const range = rangeToISO(result.date, result.startTime, result.endTime);
    try {
      let clientId = result.clientId;
      if (!clientId && pendingClientName) {
        clientId = await ensureClient(pendingClientName);
        // Fejlen (fx Gratis-grænsen) er vist som toast; teksten bevares
        if (!clientId) return;
      }
      let projectId = result.projectId ?? matchedProject?.id ?? null;
      if (!projectId && pendingProjectName && clientId) {
        projectId = await ensureProject(pendingProjectName, clientId);
        if (!projectId) return;
      }
      const outcomeOfSave = await createOrQueue(
        {
          projectId: projectId || undefined,
          clientId: clientId || undefined,
          description: description.trim(),
          hours: result.hours,
          date: result.date,
          startTime: range?.startTime,
          endTime: range?.endTime,
          isBillable: result.isBillable ?? undefined,
          prepaidPackageId:
            usePrepaid && prepaidCandidate
              ? prepaidCandidate.pkg.id
              : undefined,
        },
        (entry) => createMutation.mutateAsync(entry),
      );
      if (outcomeOfSave.kind === "queued") {
        toast.success(t("savedOffline"));
      } else {
        toast.success(
          t("registered", { hours: formatFreetextHours(result.hours) }),
        );
        for (const w of outcomeOfSave.result.complianceWarnings ?? []) {
          toast.warning(w);
        }
      }
      // Tidsposter vises mange steder (staleTime 5 min) — invalidér bredt
      utils.time.invalidate();
      utils.dashboard.homeToday.invalidate();
      utils.dashboard.homeQuickStart.invalidate();
      utils.coverage.invalidate();
      // Velkomstkortet og tjeklisten følger første tid og første kunde
      void utils.onboarding.activationStatus.invalidate();
      if (usePrepaid) utils.prepaid.invalidate();
      finish();
    } catch (error) {
      if (!isNetworkError(error)) {
        toast.error(error instanceof Error ? error.message : t("saveFailed"));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onEnter = () => {
    // Uændret tekst og et gyldigt forslag: Enter igen = gem
    if (outcome && outcome.text === text.trim() && canSave) {
      void save();
      return;
    }
    if (listsLoading) return;
    runParser();
  };

  const formHref = useMemo(() => {
    const params = new URLSearchParams();
    if (result?.clientId) params.set("clientId", result.clientId);
    if (result?.projectId) params.set("projectId", result.projectId);
    if (description.trim()) params.set("description", description.trim());
    const qs = params.toString();
    return `/dashboard/time/new${qs ? `?${qs}` : ""}`;
  }, [result?.clientId, result?.projectId, description]);

  const micButton =
    dictation.status === "available" ? (
      <button
        type="button"
        onClick={dictation.listening ? dictation.stop : dictation.start}
        aria-pressed={dictation.listening}
        aria-label={dictation.listening ? t("stopDictation") : t("dictate")}
        title={dictation.listening ? t("stopDictation") : t("dictateTitle")}
        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
          dictation.listening
            ? "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300"
            : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
        }`}
      >
        {dictation.listening ? (
          <MicOff className="h-5 w-5" aria-hidden="true" />
        ) : (
          <Mic className="h-5 w-5" aria-hidden="true" />
        )}
      </button>
    ) : null;

  return (
    <section
      aria-labelledby={`${inputId}-label`}
      className="rounded-xl border border-gray-200/80 bg-white p-4 sm:p-5 dark:border-gray-800 dark:bg-gray-900"
      data-tour="hjem-prompt"
    >
      <label
        id={`${inputId}-label`}
        htmlFor={inputId}
        className="mb-2 block text-base font-semibold text-gray-900 dark:text-white"
      >
        {t("label")}
      </label>
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          name="freetext"
          autoComplete="off"
          enterKeyHint="go"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onEnter();
            } else if (e.key === "Escape" && outcome) {
              e.preventDefault();
              finish();
            }
          }}
          maxLength={500}
          aria-describedby={hintId}
          placeholder={t("placeholder")}
          className="min-h-[44px] w-full flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-gray-900 placeholder:text-gray-500 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-gray-700 dark:bg-gray-950 dark:text-white dark:placeholder:text-gray-400"
        />
        {micButton}
        <button
          type="button"
          onClick={onEnter}
          aria-label={t("interpret")}
          disabled={!text.trim() || saving || listsLoading}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-tt-gran px-4 text-sm font-medium text-tt-paa-gran transition-colors hover:bg-tt-gran-moerk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-gray-900"
        >
          <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t("interpret")}</span>
        </button>
      </div>

      <p id={hintId} className="mt-2 text-xs text-gray-600 dark:text-gray-400">
        {dictation.listening ? (
          <span className="text-red-700 dark:text-red-300">
            {t("listening")}{" "}
            {dictation.interim && <em>“{dictation.interim}”</em>}
          </span>
        ) : dictation.status === "available" ? (
          t("hintAvailable")
        ) : dictation.status === "downloadable" ||
          dictation.status === "downloading" ? (
          <>
            {t("hintDownloadable")}{" "}
            <button
              type="button"
              onClick={dictation.install}
              disabled={dictation.status === "downloading"}
              className="font-medium text-brand-700 underline-offset-2 hover:underline disabled:opacity-60 dark:text-brand-400"
            >
              {dictation.status === "downloading"
                ? t("downloading")
                : t("install")}
            </button>
          </>
        ) : (
          t.rich("hintDefault", {
            kbd: (chunks) => (
              <kbd className="rounded border border-gray-300 px-1 font-mono text-[11px] dark:border-gray-600">
                {chunks}
              </kbd>
            ),
          })
        )}
      </p>

      {prefill && text.startsWith(prefill) && !result && (
        <p className="mt-2 text-sm text-gray-800 dark:text-gray-200">
          {t("fromCalculator")}
        </p>
      )}

      {/* Kun start/stop annonceres — ikke hver foreløbig tale-stump */}
      <span className="sr-only" aria-live="polite">
        {dictation.listening ? t("listeningSr") : ""}
      </span>

      {result && (
        <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3 sm:p-4 dark:border-gray-700 dark:bg-gray-800/50">
          <FreetextFindings
            state={state}
            missingHint={() => t("missingHint")}
            pendingClientName={pendingClientName}
            onDropPendingClient={dropPendingClient}
            clientOptional={!needsClient}
          />
          {showProjectField && (
            <div className="mt-3">
              <label
                htmlFor={projectInputId}
                className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300"
              >
                {t("projectLabel")}
              </label>
              <input
                id={projectInputId}
                type="text"
                list={projectListId}
                autoComplete="off"
                value={projectText}
                onChange={(e) => {
                  setProjectText(e.target.value);
                  setPickedProjectId("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void save();
                  }
                }}
                maxLength={255}
                placeholder={
                  clientProjects.length > 0
                    ? t("projectPlaceholderPick")
                    : t("projectPlaceholderNew")
                }
                className="min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-base text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm dark:border-gray-700 dark:bg-gray-950 dark:text-white"
              />
              <datalist id={projectListId}>
                {clientProjects.map((p) => (
                  <option key={p.id} value={p.name} />
                ))}
              </datalist>
              {pickLost && nameMatches.length === 0 && (
                <p className="mt-2 text-xs font-medium text-amber-800 dark:text-amber-300">
                  {t("projectPickGone")}
                </p>
              )}
              {(nameMatches.length > 1 ||
                (pickLost && nameMatches.length > 0)) && (
                <div className="mt-2">
                  <label
                    htmlFor={projectPickId}
                    className="mb-1 block text-xs font-medium text-amber-800 dark:text-amber-300"
                  >
                    {pickLost
                      ? t("projectPickLost")
                      : t("projectPickOne", { name: projectName })}
                  </label>
                  <select
                    id={projectPickId}
                    value={pickLost ? "" : pickedProjectId}
                    onChange={(e) => setPickedProjectId(e.target.value)}
                    className="min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-base text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm dark:border-gray-700 dark:bg-gray-950 dark:text-white"
                  >
                    <option value="" disabled>
                      {t("projectPickPlaceholder")}
                    </option>
                    {pickOptions.map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {pendingProjectName && !projectNameTooShort && (
                <p className="mt-1 text-xs text-gray-700 dark:text-gray-300">
                  {t.rich("newProject", {
                    name: pendingProjectName,
                    strong: (chunks) => (
                      <span className="font-medium text-gray-900 dark:text-white">
                        {chunks}
                      </span>
                    ),
                  })}
                </p>
              )}
              {projectNameTooShort && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                  {t("projectNameTooShort")}
                </p>
              )}
            </div>
          )}
          <div className="mt-3">
            <label
              htmlFor={descId}
              className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("descriptionLabel")}
            </label>
            <input
              ref={descriptionRef}
              id={descId}
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void save();
                }
              }}
              maxLength={500}
              placeholder={t("descriptionPlaceholder")}
              className="min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-base text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 sm:text-sm dark:border-gray-700 dark:bg-gray-950 dark:text-white"
            />
          </div>

          {prepaidCandidate && (
            <label className="mt-3 flex min-h-[32px] items-center gap-2 text-sm text-gray-800 dark:text-gray-200">
              <input
                type="checkbox"
                checked={usePrepaid}
                onChange={(e) => setUsePrepaid(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 text-brand-600 dark:text-brand-400 focus:ring-brand-500"
              />
              {t("usePrepaid", {
                name: prepaidCandidate.pkg.name,
                time: formatFreetextHours(
                  Number.parseFloat(prepaidCandidate.pkg.remainingHours || "0"),
                ),
              })}
            </label>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={!canSave || saving}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-tt-gran px-4 text-sm font-medium text-tt-paa-gran transition-colors hover:bg-tt-gran-moerk focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:ring-offset-gray-900"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="h-4 w-4" aria-hidden="true" />
              )}
              {result.hours !== null
                ? t("saveWithHours", {
                    hours: formatFreetextHours(result.hours),
                  })
                : t("save")}
            </button>
            <Link
              href={formHref}
              className="inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              {t("editInForm")}
            </Link>
            <button
              type="button"
              onClick={finish}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              {t("cancel")}
            </button>
            {canSave && (
              <span className="hidden text-xs text-gray-500 sm:inline dark:text-gray-400">
                {t("keysHint")}
              </span>
            )}
          </div>
          {!canSave && result.hours !== null && !description.trim() && (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
              {t("needDescription")}
            </p>
          )}
          {nameOf("client", result.clientId) === null &&
            nameOf("project", result.projectId) === null &&
            !needsClient &&
            !pendingClientName && (
              <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                {t("internal")}
              </p>
            )}
        </div>
      )}
    </section>
  );
}
