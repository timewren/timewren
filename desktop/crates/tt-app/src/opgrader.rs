//! Knappen "Se abonnementer" ved en plangrænse (web's `upgradeUrl`).
//!
//! tt-data slipper kun https-links til appens egen server igennem
//! (`tt_data::links`), så her er adressen klar til browseren. Uden link (en
//! ældre server, eller en afvisning uden plangrænse) er der ingen knap.
//! App Store-udgaven viser den aldrig: Apple tillader ikke links til køb uden
//! for appen.

use gpui_kit::SharedString;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::button::{Button, ButtonVariants as _};

use crate::i18n::t;
use crate::ui::Icon;

pub fn button(id: impl Into<SharedString>, url: Option<&str>) -> Option<Button> {
    let url = url.filter(|_| !crate::mas::ENABLED)?.to_owned();
    Some(
        Button::new(id.into())
            .ghost()
            .small()
            .icon(Icon::ExternalLink)
            .label(t("ui.upgrade.link"))
            .on_click(move |_, _, cx| cx.open_url(&url)),
    )
}
