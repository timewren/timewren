//! Hvor en eksport (CSV, PDF, backup) gemmes. Alle skærme bruger [`save`].
//!
//! - Den fulde udgave skriver til [`export::export_dir`] (Overførsler).
//! - App Store-udgaven har kun adgang til filer, brugeren selv vælger
//!   (`files.user-selected.read-write`, App Review 2.4.5(i)): eksporten laves i
//!   en midlertidig mappe i containeren, og systemets gem-dialog giver stien.
//!   macOS husker selv den sidst valgte mappe.
//!
//! `TT_EXPORT_DIR` springer dialogen over (tests og skærmbilleder).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use gpui_kit::{AsyncApp, Context};

use crate::app::AppCtx;
use crate::backend::{Backend, BackendError, Result};
use crate::export;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Place {
    /// Direkte i eksportmappen.
    Folder,
    /// Brugeren vælger i gem-dialogen.
    Ask,
}

fn place(mas: bool, forced_dir: bool) -> Place {
    if mas && !forced_dir {
        Place::Ask
    } else {
        Place::Folder
    }
}

/// Lav en eksport og gem den. `make` skriver filen i den mappe, den får, og
/// giver stien tilbage. `done` får den endelige sti, eller `None`, hvis
/// brugeren fortrød i gem-dialogen.
pub fn save<V: 'static>(
    ctx: &AppCtx,
    cx: &mut Context<V>,
    make: impl FnOnce(&dyn Backend, &Path) -> Result<PathBuf> + Send + 'static,
    done: impl FnOnce(&mut V, Result<Option<PathBuf>>, &mut Context<V>) + 'static,
) {
    let forced_dir = std::env::var_os("TT_EXPORT_DIR").is_some();
    save_to(place(crate::mas::ENABLED, forced_dir), ctx, cx, make, done)
}

fn save_to<V: 'static>(
    place: Place,
    ctx: &AppCtx,
    cx: &mut Context<V>,
    make: impl FnOnce(&dyn Backend, &Path) -> Result<PathBuf> + Send + 'static,
    done: impl FnOnce(&mut V, Result<Option<PathBuf>>, &mut Context<V>) + 'static,
) {
    if place == Place::Folder {
        ctx.fetch(
            cx,
            move |b| make(b, &export::export_dir()),
            move |view, res, cx| done(view, res.map(Some), cx),
        );
        return;
    }
    let backend = ctx.backend.clone();
    cx.spawn(async move |this, cx| {
        let res = ask_and_save(backend, make, cx).await;
        let _ = this.update(cx, |view, cx| {
            done(view, res, cx);
            cx.notify();
        });
    })
    .detach();
}

async fn ask_and_save(
    backend: Arc<dyn Backend>,
    make: impl FnOnce(&dyn Backend, &Path) -> Result<PathBuf> + Send + 'static,
    cx: &mut AsyncApp,
) -> Result<Option<PathBuf>> {
    let (tmp, draft) = cx
        .background_executor()
        .spawn(async move {
            let tmp = TempDir::new()?;
            let draft = make(&*backend, &tmp.0)?;
            Ok::<_, BackendError>((tmp, draft))
        })
        .await?;
    let name = draft
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    // Tom mappe: dialogen åbner, hvor brugeren sidst gemte.
    let answer = cx.update(|cx| cx.prompt_for_new_path(Path::new(""), Some(&name)));
    let chosen = match answer.await {
        Ok(Ok(Some(path))) => path,
        Ok(Ok(None)) | Err(_) => return Ok(None),
        Ok(Err(e)) => return Err(BackendError::Other(e.to_string())),
    };
    cx.background_executor()
        .spawn(async move {
            // Skriv direkte til den valgte sti: sandkassen giver kun adgang til
            // netop den. Dialogen har spurgt, hvis en fil skal erstattes.
            let res = std::fs::read(&draft).and_then(|bytes| std::fs::write(&chosen, bytes));
            drop(tmp);
            res.map(|()| Some(chosen)).map_err(io)
        })
        .await
}

fn io(e: std::io::Error) -> BackendError {
    BackendError::Other(e.to_string())
}

/// Eksportens egen midlertidige mappe. Slettes igen, også ved fejl og fortryd.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Result<TempDir> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir();
        std::fs::create_dir_all(&base).map_err(io)?;
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.subsec_nanos());
        let dir = base.join(format!("tt-eksport-{}-{n}-{nanos}", std::process::id()));
        // `create_dir` fejler, hvis mappen findes, så vi kun sletter vores egen.
        std::fs::create_dir(&dir).map_err(io)?;
        Ok(TempDir(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::{Place, TempDir, place};

    #[test]
    fn mas_kun_app_store_udgaven_spoerger() {
        assert_eq!(place(true, false), Place::Ask);
        assert_eq!(place(false, false), Place::Folder);
        assert_eq!(place(true, true), Place::Folder, "TT_EXPORT_DIR");
    }

    #[test]
    fn midlertidig_mappe_ryddes() {
        let (a, b) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        assert_ne!(a.0, b.0);
        std::fs::write(a.0.join("x.csv"), b"1").unwrap();
        let path = a.0.clone();
        drop(a);
        assert!(!path.exists());
        assert!(b.0.is_dir());
    }
}

#[cfg(all(test, feature = "probe"))]
mod probe_tests {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};
    use std::rc::Rc;

    use gpui_kit::{AppContext as _, Entity, TestAppContext};

    use super::{Place, save_to};
    use crate::app::AppCtx;
    use crate::backend::{BackendError, Result};
    use crate::{export, testing};

    struct View {
        res: Option<Result<Option<PathBuf>>>,
    }

    /// Start en eksport i dialog-tilstand. Giver viewet og kladdens mappe.
    fn ask(cx: &mut TestAppContext) -> (Entity<View>, PathBuf) {
        let draft_dir: Rc<RefCell<Option<PathBuf>>> = Rc::default();
        let (tx, rx) = async_channel::unbounded();
        let view = cx.update(|cx| {
            let ctx = AppCtx::new(testing::mock(), cx);
            let view = cx.new(|_| View { res: None });
            view.update(cx, |_, cx| {
                save_to(
                    Place::Ask,
                    &ctx,
                    cx,
                    move |_, dir| {
                        let _ = tx.try_send(dir.to_path_buf());
                        export::write_unique(dir, "rapport.csv", b"a;b")
                            .map_err(|e| BackendError::Other(e.to_string()))
                    },
                    |view, res, _| view.res = Some(res),
                )
            });
            view
        });
        cx.run_until_parked();
        *draft_dir.borrow_mut() = rx.try_recv().ok();
        assert!(
            view.read_with(cx, |v, _| v.res.is_none()),
            "venter på dialogen"
        );
        let dir = draft_dir.borrow_mut().take().expect("kladden er lavet");
        (view, dir)
    }

    #[gpui_kit::test]
    fn mas_gemmer_den_valgte_fil(cx: &mut TestAppContext) {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("mit navn.csv");
        std::fs::write(&chosen, b"gammelt indhold").unwrap();
        let (view, draft) = ask(cx);
        let pick = chosen.clone();
        cx.simulate_new_path_selection(move |start| {
            assert_eq!(start, Path::new(""), "sidst brugte mappe");
            Some(pick)
        });
        cx.run_until_parked();
        view.read_with(cx, |v, _| {
            assert!(matches!(&v.res, Some(Ok(Some(p))) if *p == chosen))
        });
        assert_eq!(std::fs::read(&chosen).unwrap(), b"a;b");
        assert!(!draft.exists(), "kladden er slettet");
    }

    #[gpui_kit::test]
    fn mas_fortryd_gemmer_intet(cx: &mut TestAppContext) {
        let (view, draft) = ask(cx);
        cx.simulate_new_path_selection(|_| None);
        cx.run_until_parked();
        view.read_with(cx, |v, _| assert!(matches!(&v.res, Some(Ok(None)))));
        assert!(!draft.exists());
    }

    #[gpui_kit::test]
    fn mas_skrivefejl_meldes(cx: &mut TestAppContext) {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("findes-ikke").join("x.csv");
        let (view, _) = ask(cx);
        cx.simulate_new_path_selection(move |_| Some(missing));
        cx.run_until_parked();
        view.read_with(cx, |v, _| assert!(matches!(&v.res, Some(Err(_)))));
    }
}
