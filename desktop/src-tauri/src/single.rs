//! One app at a time: a second launch brings the open window forward, then ends.
//!
//! On macOS and Windows a Tauri plugin does it. On Linux it still needs zbus 5, whose parts are
//! no longer maintained, so this speaks to the session bus itself, with the zbus of the
//! notifications. The name, the path and the method are the plugin's: an app from before and
//! one from after see each other, as when an update is opened over the running version.

#[cfg(target_os = "linux")]
pub use linux::plugin;

#[cfg(not(target_os = "linux"))]
pub fn plugin(show: fn(&tauri::AppHandle)) -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_single_instance::init(move |app, _, _| show(app))
}

#[cfg(target_os = "linux")]
mod linux {
    use std::sync::mpsc;
    use std::thread::JoinHandle;
    use tauri::async_runtime::{channel, Sender};
    use tauri::plugin::{Builder, TauriPlugin};
    use tauri::{AppHandle, Manager, Resource, Wry};

    pub fn plugin(show: fn(&AppHandle)) -> TauriPlugin<Wry> {
        Builder::new("single-instance")
            .setup(move |app, _| {
                let handle = app.clone();
                // Not waited for: the thread of the bus must stay free to end, see `Held`.
                let show = move || {
                    let app = handle.clone();
                    let _ = handle.run_on_main_thread(move || show(&app));
                };
                match claim(&app.config().identifier, show)? {
                    Launch::First(held) => {
                        app.resources_table().add(held);
                    }
                    Launch::Second => {
                        app.cleanup_before_exit();
                        std::process::exit(0);
                    }
                    Launch::NoBus => {}
                }
                Ok(())
            })
            .build()
    }

    enum Launch {
        First(Held),
        /// Another one runs, and was asked to show its window.
        Second,
        /// Without a session bus nothing tells of another app: this one starts.
        NoBus,
    }

    /// The name on the bus. Tauri drops it before the app exits or restarts, and the name is free
    /// once the drop returns: after an update, the new app would otherwise take itself for a second one.
    struct Held {
        stop: Option<Sender<()>>,
        bus: Option<JoinHandle<()>>,
    }

    impl Resource for Held {}

    impl Drop for Held {
        fn drop(&mut self) {
            self.stop.take();
            if let Some(bus) = self.bus.take() {
                let _ = bus.join();
            }
        }
    }

    const INTERFACE: &str = "org.SingleInstance.DBus";

    struct Instance {
        show: Box<dyn Fn() + Send + Sync>,
    }

    #[zbus::interface(name = "org.SingleInstance.DBus")]
    impl Instance {
        /// The arguments and the folder of the second launch, which Nyx has no use for.
        fn execute_callback(&self, args: Vec<String>, folder: String) {
            let _ = (args, folder);
            (self.show)();
        }
    }

    /// Takes the app's name on the session bus, or asks the app that has it to show itself.
    fn claim(id: &str, show: impl Fn() + Send + Sync + 'static) -> zbus::Result<Launch> {
        let name = format!("{id}.SingleInstance");
        let path = format!("/{}", name.replace('.', "/").replace('-', "_"));
        let (stop, mut stopped) = channel::<()>(1);
        let (tell, told) = mpsc::channel();
        // zbus answers calls only while the thread that opened the connection runs it.
        let bus = std::thread::spawn(move || {
            zbus::block_on(async move {
                let built = zbus::connection::Builder::session()
                    .name(name.as_str())
                    .replace_existing_names(false)
                    .allow_name_replacements(false)
                    .serve_at(path.as_str(), Instance { show: Box::new(show) })
                    .build()
                    .await;
                match built {
                    Ok(connection) => {
                        let _ = tell.send(Ok(Some(true)));
                        stopped.recv().await;
                        let _ = connection.release_name(name.as_str()).await;
                    }
                    Err(zbus::Error::NameTaken) => {
                        let _ = tell.send(ask(&name, &path).await.map(|()| Some(false)));
                    }
                    Err(_) => {
                        let _ = tell.send(Ok(None));
                    }
                }
            })
        });
        // No answer: the thread ended on a panic, and the app is better started than not.
        Ok(match told.recv().unwrap_or(Ok(None))? {
            Some(true) => Launch::First(Held { stop: Some(stop), bus: Some(bus) }),
            Some(false) => Launch::Second,
            None => Launch::NoBus,
        })
    }

    async fn ask(name: &str, path: &str) -> zbus::Result<()> {
        let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
        let folder = std::env::current_dir().unwrap_or_default().to_string_lossy().into_owned();
        let connection = zbus::Connection::session().await?;
        connection.call_method(Some(name), path, Some(INTERFACE), "ExecuteCallback", &(args, folder)).await?;
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        #[ignore = "needs a session bus: run by the CI"]
        fn a_second_launch_shows_the_first_and_an_ended_app_leaves_its_name() {
            let id = "fr.ngrt.nyx.single-test";
            let (shown, asked) = mpsc::channel();
            let first = claim(id, move || shown.send(()).unwrap()).unwrap();
            assert!(matches!(first, Launch::First(_)));
            for _ in 0..2 {
                assert!(matches!(claim(id, || panic!("the second one is never asked")).unwrap(), Launch::Second));
                asked.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
            }
            drop(first);
            assert!(matches!(claim(id, || ()).unwrap(), Launch::First(_)));
        }
    }
}
