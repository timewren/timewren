//! OpenAI's svar og fejl, som API-specifikationen beskriver dem
//! (`CreateChatCompletionResponse` og `ErrorResponse`). Svarene i `openai/` er
//! skrevet efter specifikationen, ikke hentet fra API'et.

mod common;

use common::{MockServer, Reply, blok, kandidater};
use tt_ai::providers::default_cloud_model;
use tt_ai::{AiError, Classification, Classifier, OpenAiCompatible, ProviderKind};

fn spørg(status: u16, krop: &'static str) -> Result<Option<Classification>, AiError> {
    let srv = MockServer::start(move |_| {
        Reply::json(status, serde_json::from_str(krop).expect("gyldig JSON"))
    });
    let r = OpenAiCompatible::new(
        ProviderKind::OpenAi,
        &format!("{}/v1", srv.url()),
        default_cloud_model(ProviderKind::OpenAi),
        Some("sk-test".into()),
    )
    .classify(&blok(), &kandidater());
    // Cloud må ikke spørges igen ved fejl: hvert kald koster brugeren penge.
    assert_eq!(srv.seen().len(), 1);
    r
}

#[test]
fn dansk_svar_bevarer_æøå() {
    let c = spørg(200, include_str!("openai/svar_dansk.json"))
        .unwrap()
        .unwrap();
    assert_eq!(c.client_id, "k1");
    assert!((c.confidence - 0.86).abs() < 1e-6);
    assert_eq!(
        c.reasoning,
        "Æbleskiver på bageriets hjemmeside, så det må være Bageriet."
    );
}

#[test]
fn null_kandidat_giver_intet_forslag() {
    let r = spørg(200, include_str!("openai/svar_ingen.json"));
    assert!(r.unwrap().is_none());
}

#[test]
fn afkortet_svar_og_afslag_giver_fejl_og_ikke_et_forslag() {
    for krop in [
        include_str!("openai/svar_afkortet.json"),
        include_str!("openai/svar_afslag.json"),
    ] {
        let e = spørg(200, krop).unwrap_err();
        assert!(matches!(e, AiError::InvalidResponse(_)), "{e:?}");
        assert_eq!(
            e.user_message(),
            "AI'en gav et svar, appen ikke kunne bruge."
        );
    }
}

#[test]
fn fejl_fra_openai_giver_en_forståelig_besked() {
    for (status, krop, besked) in [
        (
            400,
            include_str!("openai/fejl_400.json"),
            "AI-tjenesten returnerede en fejl.",
        ),
        (
            401,
            include_str!("openai/fejl_401.json"),
            "API-nøglen mangler eller er ugyldig.",
        ),
        (
            404,
            include_str!("openai/fejl_404.json"),
            "AI-tjenesten returnerede en fejl.",
        ),
        (
            429,
            include_str!("openai/fejl_429.json"),
            "AI-tjenesten afviser flere kald lige nu.",
        ),
        (
            500,
            include_str!("openai/fejl_500.json"),
            "AI-tjenesten returnerede en fejl.",
        ),
    ] {
        let e = spørg(status, krop).unwrap_err();
        assert!(
            matches!(&e, AiError::Http { status: s, .. } if *s == status),
            "{e:?}"
        );
        assert_eq!(e.user_message(), besked);
    }
}
