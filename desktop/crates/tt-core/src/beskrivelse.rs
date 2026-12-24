//! Beskrivelsen på en post, når brugeren ikke selv har skrevet en.
//!
//! Web: `src/components/timer/TimerWidget.tsx` (stop uden tekst) bruger
//! projektets navn, ellers kundens navn, ellers "Tidsregistrering". Desktop
//! skrev før "Uden beskrivelse", som så havnede på fakturalinjen.

use crate::edition::EDITION;

/// Teksten, når hverken brugeren, projektet eller kunden giver en:
/// "Tidsregistrering" (TimeTrack) eller "Time entry" (TimeWren, engelsk).
pub fn fallback_label() -> &'static str {
    if EDITION.default_language == "da" { "Tidsregistrering" } else { "Time entry" }
}

/// Første ikke-tomme tekst af: det brugeren skrev ved stop, timerens egen
/// beskrivelse, projektets navn, kundens navn. Ellers [`fallback_label`].
pub fn entry_description(
    typed: Option<&str>,
    timer: Option<&str>,
    project_name: Option<&str>,
    client_name: Option<&str>,
) -> String {
    [typed, timer, project_name, client_name]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| fallback_label().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skrevet_tekst_vinder() {
        assert_eq!(entry_description(Some(" Møde "), Some("Timer"), Some("Projekt"), Some("Kunde")), "Møde");
    }

    #[test]
    fn timerens_tekst_foer_navne() {
        assert_eq!(entry_description(Some("  "), Some("Timer"), Some("Projekt"), None), "Timer");
    }

    #[test]
    fn projekt_foer_kunde_som_web() {
        assert_eq!(entry_description(None, Some(""), Some("Hjemmeside"), Some("Kunde A/S")), "Hjemmeside");
        assert_eq!(entry_description(None, None, Some(" "), Some("Kunde A/S")), "Kunde A/S");
    }

    #[test]
    fn ellers_tidsregistrering() {
        let label = entry_description(None, None, None, None);
        assert_eq!(label, fallback_label());
        assert_ne!(label, "Uden beskrivelse");
    }
}
