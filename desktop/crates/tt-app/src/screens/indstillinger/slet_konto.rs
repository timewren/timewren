//! Indstillinger → Konto → "Slet min konto" (App Store-udgaven, App Review
//! 5.1.1(v)). Web ejer sletningen: brugeren bekræfter med sin e-mail på web's
//! indstillinger, som åbnes i systemets login-vindue (`web_session`). Når
//! vinduet lukkes, spørger appen web, om login stadig gælder, og viser svaret.

use gpui_kit::component::Sizable as _;
use gpui_kit::component::button::{Button, ButtonVariants as _};
use gpui_kit::*;

use super::{IndstillingerScreen, row};
use crate::brand::Brand;
use crate::i18n::{t, tf};
use crate::ui::Icon;
use crate::web_session::{Outcome, Session, delete_account_url};

/// Hvor langt sletningen er. Lukker vinduet, når den droppes.
#[derive(Default)]
pub(super) enum Deletion {
    #[default]
    Idle,
    /// Venter på svar fra web, før eller efter vinduet.
    Checking,
    Open(Session),
}

/// Teksten, når login-vinduet ikke kunne åbnes.
pub fn session_error(message: &str) -> String {
    match message.trim() {
        "" => t("mas.login.fejl").to_owned(),
        m => tf("mas.login.fejl_detalje", &[("fejl", m)]),
    }
}

impl IndstillingerScreen {
    pub(super) fn delete_account(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.deletion, Deletion::Idle) {
            return;
        }
        self.deletion = Deletion::Checking;
        self.notice = None;
        // Tjek login først, så "afvist bagefter" kun kan skyldes sletningen.
        self.ctx.fetch(
            cx,
            |b| Ok((b.login_still_valid()?, b.server_url()?)),
            |this, res, cx| {
                if !matches!(this.deletion, Deletion::Checking) {
                    return;
                }
                this.deletion = Deletion::Idle;
                match res {
                    Ok((true, server)) => this.open_deletion(&server, cx),
                    Ok((false, _)) => this.notice = Some((t("mas.konto.logget_ud").into(), true)),
                    Err(e) => this.notice = Some((e.to_string().into(), true)),
                }
            },
        );
        cx.notify();
    }

    fn open_deletion(&mut self, server: &str, cx: &mut Context<Self>) {
        let session = Session::start(&delete_account_url(server));
        let (id, outcome) = (session.id(), session.outcome());
        self.deletion = Deletion::Open(session);
        self.notice = Some((t("mas.konto.slet_aaben").into(), false));
        cx.spawn(async move |this, cx| {
            // Uden udfald er vinduet lukket af appen selv (fx ved Log ud).
            if let Ok(o) = outcome.recv().await {
                let _ = this.update(cx, |this, cx| this.deletion_closed(id, o, cx));
            }
        })
        .detach();
    }

    fn deletion_closed(&mut self, id: u64, outcome: Outcome, cx: &mut Context<Self>) {
        cx.notify();
        if !matches!(&self.deletion, Deletion::Open(s) if s.id() == id) {
            return;
        }
        if let Outcome::Failed { message } = outcome {
            self.deletion = Deletion::Idle;
            self.notice = Some((session_error(&message).into(), true));
            return;
        }
        self.deletion = Deletion::Checking;
        self.ctx.mutate(
            cx,
            |b| b.login_still_valid(),
            |this, res, _| {
                if !matches!(this.deletion, Deletion::Checking) {
                    return;
                }
                this.deletion = Deletion::Idle;
                this.notice = Some(match res {
                    Ok(false) => (t("mas.konto.slettet").into(), false),
                    Ok(true) => (t("mas.konto.ikke_slettet").into(), false),
                    Err(_) => (t("mas.konto.slet_ukendt").into(), true),
                });
            },
        );
    }

    pub(super) fn render_slet_konto(&self, b: &Brand, cx: &mut Context<Self>) -> Div {
        row(
            b,
            "konto-slet",
            t("mas.konto.slet"),
            t("mas.konto.slet_hjaelp"),
        )
        .child(
            Button::new("konto-slet-knap")
                .icon(Icon::ExternalLink)
                .label(t("mas.konto.slet"))
                .danger()
                .outline()
                .small()
                .loading(!matches!(self.deletion, Deletion::Idle))
                .on_click(cx.listener(|this, _, _, cx| this.delete_account(cx))),
        )
    }
}

#[cfg(all(test, feature = "probe", feature = "mas"))]
mod probe_tests {
    use gpui_kit::TestAppContext;

    use super::Deletion;
    use crate::backend::{Backend as _, Mode};
    use crate::screens::Screen;
    use crate::screens::indstillinger::IndstillingerScreen;
    use crate::testing;
    use crate::testing_b::{Probe, open};
    use crate::web_session::receive;

    /// Klik "Slet min konto", og giv id'et på det åbne vindue.
    fn start(p: &Probe, cx: &mut TestAppContext) -> u64 {
        p.click(cx, "konto-slet-knap");
        p.assert_label(cx, "Slet kontoen i vinduet");
        p.screen::<IndstillingerScreen>(cx, Screen::Indstillinger)
            .read_with(cx, |s, _| match &s.deletion {
                Deletion::Open(s) => s.id(),
                _ => panic!("vinduet er ikke åbent"),
            })
    }

    #[gpui_kit::test]
    fn mas_slet_konto_viser_resultatet(cx: &mut TestAppContext) {
        let p = open(cx, testing::mock(), Screen::Indstillinger);
        p.assert_all_labelled(cx);

        // Lukket uden at slette: kontoen findes stadig.
        let id = start(&p, cx);
        receive(id, r#"{"result":"cancelled"}"#);
        p.settle(cx);
        p.assert_label(cx, "Kontoen er ikke slettet");

        // Vinduet kunne ikke åbnes: fejl, og knappen virker igen.
        let id = start(&p, cx);
        receive(id, r#"{"result":"failed","message":"Ingen browser"}"#);
        p.settle(cx);
        p.assert_label(cx, "Ingen browser");

        // Slettet på web: web afviser login, og appen er lokal.
        let id = start(&p, cx);
        p.mock.logout().unwrap();
        receive(id, r#"{"result":"cancelled"}"#);
        p.settle(cx);
        p.assert_label(cx, "Kontoen er slettet");
        p.assert_label(cx, "Lokal tilstand");
        p.assert_no_label(cx, "Slet min konto");
    }

    /// Log ud, mens vinduet er åbent, er ikke en sletning.
    #[gpui_kit::test]
    fn mas_log_ud_er_ikke_en_sletning(cx: &mut TestAppContext) {
        let p = open(cx, testing::mock(), Screen::Indstillinger);
        let id = start(&p, cx);
        let s = p.screen::<IndstillingerScreen>(cx, Screen::Indstillinger);
        s.update(cx, |s, cx| s.logout(cx));
        p.settle(cx);
        receive(id, r#"{"result":"cancelled"}"#);
        p.settle(cx);
        assert_eq!(p.mock.account().unwrap().mode, Mode::Local);
        p.assert_no_label(cx, "Kontoen er slettet");
    }
}
