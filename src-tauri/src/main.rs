#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .build(tauri::generate_context!())
        .expect("error while building SiliconBench")
        .run(|app, event| {
            // Closing the last window must end the process; it otherwise stayed resident after the window and its WebView exited.
            if let tauri::RunEvent::WindowEvent { event: tauri::WindowEvent::Destroyed, .. } = event {
                if app.webview_windows().is_empty() {
                    app.exit(0);
                }
            }
        });
}
