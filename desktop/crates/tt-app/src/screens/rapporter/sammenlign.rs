//! Rapporter: sammenligning med forrige periode eller samme periode sidste
//! måned (porteret fra Tauri-appens rapportsammenligning, issue #4). Selve
//! regnestykket (perioden, ændring i timer og procent, grupper der kun findes
//! i den ene periode) er `tt_core::sammenligning`.

use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::*;
use tt_core::sammenligning::{Comparison, Delta, Group, GroupDelta, group_deltas, percent_label};

use super::{Data, RapporterScreen, totals};
use crate::backend::{DateRange, Report};
use crate::brand::Brand;
use crate::i18n::{t, tf};
use crate::ui::{self, Loadable, format};

/// Højst så mange grupper vises i sammenligningen.
const MAX_ROWS: usize = 10;

/// Valgene i værktøjslinjen, i samme rækkefølge som [`Comparison`] efter "Ingen".
pub const CHOICES: [Option<Comparison>; 3] = [
    None,
    Some(Comparison::Previous),
    Some(Comparison::LastMonth),
];

/// "+2 t (+20 %)", "−1,5 t (−100 %)", "+3 t" uden procent (forrige var 0) eller "uændret".
pub fn delta_text(d: Delta) -> String {
    if d.is_zero() {
        return t("portering.sammenlign.uaendret").to_string();
    }
    let sign = if d.minutes > 0 { "+" } else { "−" };
    let hours = format!(
        "{sign}{}",
        format::hours(d.minutes.unsigned_abs().min(u64::from(u32::MAX)) as u32)
    );
    match d.percent {
        Some(p) => {
            let p = percent_label(p);
            format!(
                "{hours} ({}{} %)",
                if p > 0 {
                    "+"
                } else if p < 0 {
                    "−"
                } else {
                    ""
                },
                p.abs()
            )
        }
        None => hours,
    }
}

/// Rapportens rækker som grupper til sammenligningen.
pub fn groups(r: &Report) -> Vec<Group> {
    r.rows
        .iter()
        .map(|row| Group {
            key: row.key.clone(),
            label: row.label.clone(),
            minutes: row.minutes,
            billable_minutes: row.billable_minutes,
        })
        .collect()
}

/// Grupperne med størst ændring først, højst [`MAX_ROWS`]. Dage, uger og måneder
/// sammenlignes ikke pr. række: de er ikke de samme i de to perioder.
pub fn changed_groups(current: &Report, previous: &Report) -> Vec<GroupDelta> {
    if current.grouping.is_period() {
        return vec![];
    }
    let mut rows = group_deltas(&groups(current), &groups(previous));
    rows.sort_by(|a, b| {
        b.minutes
            .minutes
            .unsigned_abs()
            .cmp(&a.minutes.minutes.unsigned_abs())
            .then_with(|| a.key.cmp(&b.key))
    });
    rows.truncate(MAX_ROWS);
    rows
}

fn range_text(r: DateRange) -> String {
    format!(
        "{}–{}",
        format::date_short(r.from),
        format::date_short(r.to)
    )
}

impl RapporterScreen {
    /// "Sammenlign med": ingen, forrige periode eller samme periode sidste måned.
    pub(super) fn render_compare_choice(&self, cx: &mut Context<Self>) -> AnyElement {
        let weak = cx.entity().downgrade();
        ui::segment(
            "rapport-sammenlign",
            t("portering.sammenlign.label"),
            &[
                t("portering.sammenlign.ingen"),
                t("portering.sammenlign.forrige"),
                t("portering.sammenlign.maaned"),
            ],
            CHOICES.iter().position(|c| *c == self.compare).unwrap_or(0),
            move |i, _, cx| {
                let _ = weak.update(cx, |s, cx| {
                    s.compare = CHOICES[i];
                    s.data = Loadable::Loading;
                    s.reload(cx);
                    cx.notify();
                });
            },
        )
        .into_any_element()
    }

    /// Kortet med ændringerne. `None` uden valgt sammenligning.
    pub(super) fn render_comparison(&self, b: &Brand, d: &Data) -> Option<AnyElement> {
        let (prev_range, prev) = d.previous.as_ref()?;
        let (cur_total, cur_bill, _) = totals(&d.report);
        let (prev_total, prev_bill, _) = totals(prev);
        let line = |id: ElementId, label: &str, cur: u32, before: u32| {
            let delta = tt_core::sammenligning::delta(cur, before);
            let text = tf(
                "portering.sammenlign.raekke",
                &[
                    ("navn", label),
                    ("nu", &format::hours(cur)),
                    ("foer", &format::hours(before)),
                    ("aendring", &delta_text(delta)),
                ],
            );
            ui::list_row(b, id, text)
                .child(div().flex_1().min_w_0().truncate().child(label.to_string()))
                .child(
                    div()
                        .w(px(80.))
                        .flex_none()
                        .text_right()
                        .child(format::hours(cur)),
                )
                .child(
                    div()
                        .w(px(80.))
                        .flex_none()
                        .text_right()
                        .text_color(b.grey)
                        .child(format::hours(before)),
                )
                .child(
                    div()
                        .w(px(150.))
                        .flex_none()
                        .text_right()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(delta_text(delta)),
                )
        };
        let mut rows = vec![
            line(
                "sammenlign-total".into(),
                t("rapporter.summary.total"),
                cur_total,
                prev_total,
            ),
            line(
                "sammenlign-fakt".into(),
                t("rapporter.summary.billable"),
                cur_bill,
                prev_bill,
            ),
        ];
        for (i, g) in changed_groups(&d.report, prev).into_iter().enumerate() {
            rows.push(line(
                ("sammenlign-gruppe", i).into(),
                &g.label,
                g.current_minutes,
                g.previous_minutes,
            ));
        }
        let title = tf(
            "portering.sammenlign.titel",
            &[
                ("nu", &range_text(d.report.range)),
                ("foer", &range_text(*prev_range)),
            ],
        );
        let no_baseline = prev_total == 0;
        Some(
            ui::card(b, "rapport-sammenligning", title.clone())
                .child(ui::heading(b, "rapport-sammenligning-titel", title, 2))
                .child(
                    v_flex()
                        .gap_1()
                        .child(
                            h_flex()
                                .gap_2()
                                .px_3()
                                .text_xs()
                                .text_color(b.grey)
                                .child(div().flex_1())
                                .child(
                                    div()
                                        .w(px(80.))
                                        .text_right()
                                        .child(t("portering.sammenlign.nu")),
                                )
                                .child(
                                    div()
                                        .w(px(80.))
                                        .text_right()
                                        .child(t("portering.sammenlign.foer")),
                                )
                                .child(
                                    div()
                                        .w(px(150.))
                                        .text_right()
                                        .child(t("portering.sammenlign.aendring")),
                                ),
                        )
                        .child(
                            ui::list(
                                "rapport-sammenligning-liste",
                                t("portering.sammenlign.label"),
                            )
                            .children(rows),
                        ),
                )
                .children(no_baseline.then(|| {
                    ui::muted(
                        b,
                        "rapport-sammenligning-tom",
                        t("portering.sammenlign.ingen_timer"),
                    )
                    .text_xs()
                }))
                .into_any_element(),
        )
    }
}

#[cfg(test)]
mod tests {
    // Ikke `use super::*`: gpui_kit's glob har sin egen `test`, der skygger for #[test].
    use chrono::NaiveDate;

    use super::{changed_groups, delta_text};
    use crate::backend::{DateRange, Report, ReportGrouping, ReportRow};
    use crate::i18n::t;
    use crate::ui::format;

    fn report(grouping: ReportGrouping, rows: &[(&str, &str, u32, u32)]) -> Report {
        let d = NaiveDate::from_ymd_opt(2026, 6, 8).unwrap();
        Report {
            range: DateRange { from: d, to: d },
            grouping,
            rows: rows
                .iter()
                .map(|(k, l, m, bm)| ReportRow {
                    key: (*k).into(),
                    label: (*l).into(),
                    minutes: *m,
                    billable_minutes: *bm,
                    amount: 0,
                })
                .collect(),
        }
    }

    #[test]
    fn aendringstekst_med_og_uden_procent() {
        use tt_core::sammenligning::delta;
        assert_eq!(
            delta_text(delta(720, 600)),
            format!("+{} (+20 %)", format::hours(120))
        );
        assert_eq!(
            delta_text(delta(0, 240)),
            format!("−{} (−100 %)", format::hours(240))
        );
        assert_eq!(
            delta_text(delta(180, 0)),
            format!("+{}", format::hours(180))
        );
        assert_eq!(
            delta_text(delta(60, 60)),
            t("portering.sammenlign.uaendret")
        );
    }

    #[test]
    fn stoerste_aendring_foerst_og_perioder_sammenlignes_ikke_pr_raekke() {
        let cur = report(
            ReportGrouping::Customer,
            &[("a", "Alfa", 600, 600), ("b", "Beta", 60, 60)],
        );
        let prev = report(
            ReportGrouping::Customer,
            &[("a", "Alfa", 540, 540), ("c", "Gamma", 300, 300)],
        );
        let rows = changed_groups(&cur, &prev);
        let keys: Vec<&str> = rows.iter().map(|r| r.key.as_str()).collect();
        assert_eq!(
            keys,
            ["c", "a", "b"],
            "−300, +60 og +60 (nøgle som tiebreak)"
        );
        for (grouping, now, before) in [
            (ReportGrouping::Day, "2026-06-08", "2026-06-07"),
            (ReportGrouping::Week, "2026-W24", "2026-W23"),
            (ReportGrouping::Month, "2026-06", "2026-05"),
        ] {
            let cur = report(grouping, &[(now, "nu", 60, 60)]);
            let prev = report(grouping, &[(before, "før", 90, 90)]);
            assert!(changed_groups(&cur, &prev).is_empty(), "{grouping:?}");
        }
    }
}
