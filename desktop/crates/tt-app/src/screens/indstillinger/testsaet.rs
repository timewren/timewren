//! Indstillinger → Sporing → "Eksportér anonymiseret testsæt": de seneste 30
//! dages aktivitet med posterne som facit, uden navne (tt-matcher
//! `anonymize`). Filen gemmes som en eksport (`gem::save`), så brugeren selv
//! kan sende den.

use gpui_kit::component::button::Button;
use gpui_kit::component::Sizable as _;
use gpui_kit::*;

use super::{IndstillingerScreen, row};
use crate::ui::Icon;
use crate::brand::Brand;
use crate::gem;
use crate::i18n::{t, tf};

impl IndstillingerScreen {
    fn export_test_set(&mut self, cx: &mut Context<Self>) {
        gem::save(
            &self.ctx,
            cx,
            |b, dir| b.export_test_set(dir),
            |this, res, cx| {
                this.notice = Some(match res {
                    Ok(None) => return,
                    Ok(Some(path)) => (
                        tf("observer.eksport.gemt", &[("sti", &path.display().to_string())]).into(),
                        false,
                    ),
                    Err(e) => (e.to_string().into(), true),
                });
                cx.notify();
            },
        );
    }

    pub(super) fn render_testsaet(&self, b: &Brand, cx: &mut Context<Self>) -> Div {
        row(
            b,
            "sporing-testsaet",
            t("observer.eksport.titel"),
            t("observer.eksport.tekst"),
        )
        .child(
            Button::new("sporing-testsaet-knap")
                .outline()
                .small()
                .icon(Icon::Download)
                .label(t("observer.eksport.knap"))
                .on_click(cx.listener(|this, _, _, cx| this.export_test_set(cx))),
        )
    }
}
