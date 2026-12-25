//! Afrunding af registreret tid til et interval (5, 10, 15, 30 eller 60
//! minutter) op, ned eller til nærmeste.
//!
//! Web: `src/lib/utils/rounding.ts`. Indstillingen findes på projekt, kunde og
//! bruger; projektet vinder over kunden, kunden over brugeren.

use serde::{Deserialize, Serialize};

/// Afrundingens retning. Ukendte værdier fra databasen afrunder ikke (web
/// caster strengen og falder igennem til "uændret").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundingMethod {
    Up,
    Nearest,
    Down,
    #[serde(other)]
    Unknown,
}

impl RoundingMethod {
    /// Læs kolonnen `rounding_method`.
    pub fn parse(value: &str) -> Self {
        match value {
            "up" => Self::Up,
            "nearest" => Self::Nearest,
            "down" => Self::Down,
            _ => Self::Unknown,
        }
    }
}

/// Den gældende afrunding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoundingConfig {
    pub enabled: bool,
    pub minutes: i32,
    pub method: RoundingMethod,
}

/// Afrundingsfelterne på projekt, kunde eller bruger (`roundingEnabled`,
/// `roundingMinutes`, `roundingMethod`); `None` = ikke sat på dette niveau.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoundingFields {
    pub rounding_enabled: Option<bool>,
    pub rounding_minutes: Option<i32>,
    pub rounding_method: Option<RoundingMethod>,
}

fn level(fields: &RoundingFields) -> Option<RoundingConfig> {
    fields.rounding_enabled.map(|enabled| RoundingConfig {
        enabled,
        minutes: fields.rounding_minutes.unwrap_or(15),
        method: fields.rounding_method.unwrap_or(RoundingMethod::Up),
    })
}

/// Projekt → kunde → bruger: det første niveau med `rounding_enabled` sat
/// vinder, også når det er `false` (`resolveRoundingConfig`). Manglende
/// interval er 15 minutter, manglende retning "op".
pub fn resolve_rounding_config(
    user: &RoundingFields,
    client: &RoundingFields,
    project: &RoundingFields,
) -> Option<RoundingConfig> {
    level(project)
        .or_else(|| level(client))
        .or_else(|| level(user))
}

/// Intervallerne, web tilbyder (`RoundingMinutes`).
pub const ROUNDING_MINUTES: [i32; 5] = [5, 10, 15, 30, 60];

/// En kundes afrundingsvalg i desktop-appen (issue #5, porteret fra Tauri-appens
/// fakturaafrunding): arv fra niveauet over, bevidst ingen afrunding (vinder
/// over brugerens afrunding, som i [`resolve_rounding_config`]), eller en regel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ClientRounding {
    #[default]
    Inherit,
    Off,
    On { minutes: i32, method: RoundingMethod },
}

impl ClientRounding {
    /// Fra kundens tre felter (`roundingEnabled`, `roundingMinutes`,
    /// `roundingMethod`). `enabled` ikke sat = arv; sat uden interval eller
    /// retning bruger standarderne som [`resolve_rounding_config`].
    pub fn from_fields(enabled: Option<bool>, minutes: Option<i32>, method: Option<&str>) -> Self {
        match enabled {
            None => Self::Inherit,
            Some(false) => Self::Off,
            Some(true) => Self::On {
                minutes: minutes.unwrap_or(15),
                method: method.map_or(RoundingMethod::Up, RoundingMethod::parse),
            },
        }
    }

    /// Felterne, som de gemmes: `(enabled, minutes, method)`.
    pub fn to_fields(self) -> (Option<bool>, Option<i32>, Option<&'static str>) {
        match self {
            Self::Inherit => (None, None, None),
            Self::Off => (Some(false), None, None),
            Self::On { minutes, method } => (Some(true), Some(minutes), Some(method.as_str())),
        }
    }

    /// Teksten i formularfeltet: "" (arv), "ingen", "15 op", "30 ned" eller
    /// "10 nærmeste". Kun dansk har egne ord; vejledningen på de andre sprog
    /// bruger "none", "15 up", "30 down" og "10 nearest".
    pub fn to_input(self, danish: bool) -> String {
        match self {
            Self::Inherit => String::new(),
            Self::Off => if danish { "ingen" } else { "none" }.into(),
            Self::On { minutes, method } => {
                format!("{minutes} {}", if danish { method.word() } else { method.as_str() })
            }
        }
    }

    /// Læs formularfeltet ([`Self::to_input`]); ukendt tekst giver `None`.
    /// Intervallet skal være et af [`ROUNDING_MINUTES`]; retningen kan også
    /// skrives på engelsk (`up`, `down`, `nearest`). "min" efter tallet er tilladt.
    pub fn parse_input(s: &str) -> Option<Self> {
        let s = s.trim().to_lowercase();
        if s.is_empty() {
            return Some(Self::Inherit);
        }
        if matches!(s.as_str(), "ingen" | "fra" | "none" | "off") {
            return Some(Self::Off);
        }
        let mut parts = s.split_whitespace().filter(|p| !matches!(*p, "min" | "minutter"));
        let minutes: i32 = parts.next()?.parse().ok()?;
        if !ROUNDING_MINUTES.contains(&minutes) {
            return None;
        }
        let method = match parts.next()? {
            "op" | "up" => RoundingMethod::Up,
            "ned" | "down" => RoundingMethod::Down,
            "nærmeste" | "nearest" => RoundingMethod::Nearest,
            _ => return None,
        };
        parts.next().is_none().then_some(Self::On { minutes, method })
    }
}

impl RoundingMethod {
    /// Værdien i kolonnen `rounding_method`. `Unknown` har ingen og giver "up",
    /// som den afrunder som (aldrig, men kolonnen skal have en gyldig værdi).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Up | Self::Unknown => "up",
            Self::Nearest => "nearest",
            Self::Down => "down",
        }
    }

    fn word(self) -> &'static str {
        match self {
            Self::Up | Self::Unknown => "op",
            Self::Nearest => "nærmeste",
            Self::Down => "ned",
        }
    }
}

/// En halv hundrededel time i minutter (plus luft til float), som web's
/// `STORED_MINUTE_TOLERANCE`.
pub const STORED_MINUTE_TOLERANCE: f64 = 0.3 + 1e-9;

/// Minutterne i et timetal, trukket tilbage til det hele minut, det blev gemt
/// fra (web's `storedMinutes`). Timer gemmes med to decimaler, så 10 min står
/// som 0,17 t (10,2 min) og 20 min som 0,33 t (19,8 min). Uden det bliver 10
/// min til 20 med "10 op". Et timetal, der ligger længere fra et helt minut,
/// bruges, som det er.
pub fn stored_minutes(hours: f64) -> f64 {
    let minutes = hours * 60.0;
    let whole = crate::js::round(minutes);
    if (minutes - whole).abs() <= STORED_MINUTE_TOLERANCE { whole } else { minutes }
}

/// Rund timer efter konfigurationen; uændret uden eller med slået-fra
/// afrunding (`roundHours`). Op-afrunding giver aldrig 0 for positiv tid.
pub fn round_hours(hours: f64, config: Option<&RoundingConfig>) -> f64 {
    let Some(config) = config.filter(|c| c.enabled) else {
        return hours;
    };
    let total_minutes = stored_minutes(hours);
    let interval = f64::from(config.minutes);
    match config.method {
        RoundingMethod::Up => ((total_minutes / interval).ceil() * interval) / 60.0,
        RoundingMethod::Down => ((total_minutes / interval).floor() * interval) / 60.0,
        RoundingMethod::Nearest => (crate::js::round(total_minutes / interval) * interval) / 60.0,
        RoundingMethod::Unknown => hours,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formularfeltet_laeses_og_skrives_tilbage() {
        for (input, want) in [
            ("", ClientRounding::Inherit),
            ("  ", ClientRounding::Inherit),
            ("ingen", ClientRounding::Off),
            ("Fra", ClientRounding::Off),
            ("15 op", ClientRounding::On { minutes: 15, method: RoundingMethod::Up }),
            ("30 min ned", ClientRounding::On { minutes: 30, method: RoundingMethod::Down }),
            ("10 nærmeste", ClientRounding::On { minutes: 10, method: RoundingMethod::Nearest }),
            ("60 NEAREST", ClientRounding::On { minutes: 60, method: RoundingMethod::Nearest }),
        ] {
            assert_eq!(ClientRounding::parse_input(input), Some(want), "{input:?}");
        }
        for bad in ["15", "7 op", "15 sidelæns", "op 15", "15 op ned", "0 op", "-5 op"] {
            assert_eq!(ClientRounding::parse_input(bad), None, "{bad:?}");
        }
        for r in [
            ClientRounding::Inherit,
            ClientRounding::Off,
            ClientRounding::On { minutes: 5, method: RoundingMethod::Down },
            ClientRounding::On { minutes: 15, method: RoundingMethod::Nearest },
        ] {
            for danish in [true, false] {
                assert_eq!(ClientRounding::parse_input(&r.to_input(danish)), Some(r));
            }
            let (e, m, me) = r.to_fields();
            assert_eq!(ClientRounding::from_fields(e, m, me), r);
        }
    }

    #[test]
    fn felter_uden_interval_eller_retning_bruger_standarderne() {
        assert_eq!(
            ClientRounding::from_fields(Some(true), None, None),
            ClientRounding::On { minutes: 15, method: RoundingMethod::Up }
        );
        assert_eq!(ClientRounding::from_fields(None, Some(30), Some("down")), ClientRounding::Inherit);
    }

    #[test]
    fn kundens_valg_vinder_over_brugerens_efter_hierarkiet() {
        let user = RoundingFields { rounding_enabled: Some(true), rounding_minutes: Some(15), rounding_method: Some(RoundingMethod::Up) };
        let field = |r: ClientRounding| {
            let (e, m, me) = r.to_fields();
            RoundingFields { rounding_enabled: e, rounding_minutes: m, rounding_method: me.map(RoundingMethod::parse) }
        };
        let none = RoundingFields::default();
        let cfg = |r| resolve_rounding_config(&user, &field(r), &none);
        // Arv: brugerens 15 op → 1,1 t bliver 1,25 t.
        assert_eq!(round_hours(1.1, cfg(ClientRounding::Inherit).as_ref()), 1.25);
        // Bevidst ingen afrunding på kunden vinder over brugeren.
        assert_eq!(round_hours(1.1, cfg(ClientRounding::Off).as_ref()), 1.1);
        let down = ClientRounding::On { minutes: 30, method: RoundingMethod::Down };
        assert_eq!(round_hours(1.1, cfg(down).as_ref()), 1.0);
    }
}
