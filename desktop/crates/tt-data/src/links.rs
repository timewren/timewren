//! Links fra serverens svar (fx `upgradeUrl`), som appen åbner i browseren.
//!
//! Et svar må ikke kunne sende brugeren et vilkårligt sted hen. Kun https til
//! appens egen server slipper igennem; alt andet behandles, som om serveren
//! intet link sendte.

use tt_core::edition::EDITION;
use url::Url;

/// `candidate`, hvis det er et https-link til serveren på `base_url`.
///
/// Værten og porten skal være serverens. Udgavens standardserver har også sin
/// web-app på `app.` foran domænet (`https://app.timetrack.dk`), og det er den
/// adresse, dens abonnementslinks peger på. En egen server får ingen
/// undtagelse, og andre underdomæner afvises.
pub fn own_server_link(base_url: &str, candidate: Option<&str>) -> Option<String> {
    let base = Url::parse(base_url).ok()?;
    let link = Url::parse(candidate?).ok()?;
    if link.scheme() != "https" || !link.username().is_empty() || link.password().is_some() {
        return None;
    }
    let (server, host) = (base.host_str()?, link.host_str()?);
    let is_default = Url::parse(EDITION.web_url).is_ok_and(|d| d.host_str() == Some(server));
    let same_host = host == server || (is_default && host.strip_prefix("app.") == Some(server));
    // `port()` er None for skemaets standardport, så http og https på samme
    // server passer sammen.
    (same_host && link.port() == base.port()).then(|| link.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATH: &str = "/dashboard/settings/subscription";

    fn ok(base: &str, link: &str) -> bool {
        own_server_link(base, Some(link)).is_some_and(|l| l == link)
    }

    #[test]
    fn egen_server_og_udgavens_app_adresse_slipper_igennem() {
        let web = EDITION.web_url;
        let host = web.trim_start_matches("https://");
        assert!(ok(web, &format!("{web}{PATH}")));
        assert!(ok(&format!("{web}/"), &format!("https://app.{host}{PATH}")), "standardserverens web-app");
        assert!(ok("https://tid.firma.dk", &format!("https://tid.firma.dk{PATH}")));
        assert!(ok("https://tid.firma.dk:8443/", &format!("https://tid.firma.dk:8443{PATH}")));
        assert!(ok("http://tid.firma.dk", &format!("https://tid.firma.dk{PATH}")), "serveren selv kan være sat op med http");
    }

    #[test]
    fn alt_andet_afvises() {
        let web = EDITION.web_url;
        let host = web.trim_start_matches("https://");
        assert_eq!(own_server_link(web, None), None, "ældre server uden feltet");
        for link in [
            String::new(),
            PATH.to_owned(),
            format!("http://{host}{PATH}"),
            format!("https://{host}.evil.example{PATH}"),
            format!("https://evil.example/{host}"),
            format!("https://evil{host}{PATH}"),
            format!("https://api.{host}{PATH}"),
            format!("https://app.app.{host}{PATH}"),
            format!("https://{host}:8443{PATH}"),
            format!("https://{host}@evil.example{PATH}"),
            format!("https://bruger@{host}{PATH}"),
            format!("https://bruger:kode@{host}{PATH}"),
            format!("https://evil.example\\@{host}{PATH}"),
            "javascript:alert(1)".to_owned(),
            "file:///etc/passwd".to_owned(),
        ] {
            assert_eq!(own_server_link(web, Some(&link)), None, "{link}");
        }
        // En egen server får ikke app.-undtagelsen.
        assert!(!ok("https://firma.dk", &format!("https://app.firma.dk{PATH}")));
        assert!(!ok("https://tid.firma.dk", &format!("{web}{PATH}")), "heller ikke til udgavens server");
        assert!(!ok("ikke en adresse", &format!("{web}{PATH}")));
    }
}
