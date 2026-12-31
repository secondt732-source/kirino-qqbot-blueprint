fn main() {
    let attrs = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "load_local_config",
            "save_local_config",
            "get_pet_state",
            "set_pet_mode",
            "set_window_layer",
            "set_click_through",
            "start_window_drag",
            "byok_chat_complete",
            "byok_vision_roast",
        ]),
    );
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
