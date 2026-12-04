use tauri::{
    App, Emitter, EventTarget, Manager,
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem},
};

const SETTINGS_MENU_ID: &str = "open-settings";
const SETTINGS_EVENT: &str = "open-settings";

pub fn install(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    // Extend Tauri's standard menu so native Edit, Window and application roles survive.
    let menu = Menu::default(app.handle())?;
    let items = menu.items()?;
    let application_menu = items
        .first()
        .and_then(MenuItemKind::as_submenu)
        .ok_or_else(|| std::io::Error::other("The macOS application menu is unavailable"))?;
    application_menu.set_text("OMP GUI")?;
    let settings = MenuItem::with_id(
        app,
        SETTINGS_MENU_ID,
        "Settings…",
        true,
        Some("CmdOrCtrl+,"),
    )?;
    application_menu.insert_items(
        &[&settings, &PredefinedMenuItem::separator(app)?],
        2,
    )?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id().as_ref() != SETTINGS_MENU_ID {
            return;
        }
        let Some(window) = app.get_webview_window("main") else {
            return;
        };
        let result = (|| -> tauri::Result<()> {
            window.show()?;
            window.unminimize()?;
            window.set_focus()?;
            app.emit_to(EventTarget::webview_window("main"), SETTINGS_EVENT, ())
        })();
        if let Err(error) = result {
            eprintln!("Unable to open Settings: {error}");
        }
    });
    Ok(())
}
