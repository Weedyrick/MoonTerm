//! Keep a single live webview. Moving it between two native frames preserves editors,
//! terminals and in-progress forms without sending their contents to another page.
use super::{s, State};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    window::WindowBuilder, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition,
    PhysicalSize, Window, WindowEvent,
};

const TOOL_BOUNDS: i64 = 9;
#[derive(Default)]
pub struct Desktop {
    detached: AtomicBool,
    key: Mutex<Option<String>>,
}

#[derive(Deserialize, Serialize)]
struct Frame {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

fn remember(window: &Window, state: &State, key: &str) -> Result<()> {
    if window.is_minimized()? || window.is_maximized()? {
        return Ok(());
    }
    let position = window.outer_position()?;
    let size = window.inner_size()?;
    if size.width == 0 || size.height == 0 {
        return Ok(());
    }
    let frame = Frame {
        x: position.x,
        y: position.y,
        w: size.width,
        h: size.height,
    };
    state.db(|db| {
        let mut bounds = db.get(TOOL_BOUNDS)?;
        if !bounds.is_object() {
            bounds = json!({});
        }
        bounds[key] = json!(frame);
        db.set(TOOL_BOUNDS, &bounds)?;
        Ok(Value::Null)
    })?;
    Ok(())
}
fn place(window: &Window, state: &State, key: &str, m: &Value) -> Result<()> {
    let bounds = state.db(|db| db.get(TOOL_BOUNDS))?;
    let frame = serde_json::from_value::<Frame>(bounds[key].clone()).ok();
    if let Some(r) = frame {
        for monitor in window.available_monitors()? {
            let area = monitor.work_area();
            let left = area.position.x;
            let top = area.position.y;
            let right = left + area.size.width as i32;
            let bottom = top + area.size.height as i32;
            // Keep the restored title bar on a current monitor after unplugging a display.
            if r.x < right - 80
                && r.x.saturating_add(r.w as i32) > left + 80
                && r.y >= top - 12
                && r.y < bottom - 48
            {
                let w = r.w.min(area.size.width.saturating_sub(16));
                let h = r.h.min(area.size.height.saturating_sub(48));
                let x = r.x.min(right - w as i32 - 12).max(left);
                let y = r.y.min(bottom - h as i32 - 44).max(top);
                window.set_position(PhysicalPosition::new(x, y))?;
                window.set_size(PhysicalSize::new(w, h))?;
                return Ok(());
            }
        }
    }
    let width = m["width"].as_f64().unwrap_or(720.).clamp(480., 1350.);
    let height = m["height"].as_f64().unwrap_or(720.).clamp(400., 1000.);
    window.set_size(LogicalSize::new(width, height))?;
    window.center()?;
    Ok(())
}

pub fn change(app: &AppHandle, m: &Value) -> Result<Value> {
    let state = app.state::<State>();
    let main = app
        .get_window("main")
        .context("Workspace window missing.")?;
    let mut key = state.desktop.key.lock().unwrap();
    if s(m, "op") == "minimizeWindow" {
        if key.is_some() {
            app.get_window("tool")
                .context("Tool window missing.")?
                .minimize()?
        } else {
            main.minimize()?
        }
        return Ok(Value::Null);
    }
    let view = app.get_webview("main").context("Workspace view missing.")?;
    if s(m, "op") == "showTool" {
        let id = s(m, "tool");
        ensure!(
            !id.is_empty() && id.len() <= 36 && id.bytes().all(|c| c.is_ascii_alphanumeric()),
            "Invalid panel identifier."
        );
        if key.is_some() {
            return Ok(Value::Null);
        }
        let tool = if let Some(w) = app.get_window("tool") {
            w
        } else {
            WindowBuilder::new(app, "tool")
                .title("MoonTerm tools")
                .visible(false)
                .focused(false)
                .theme(Some(tauri::Theme::Dark))
                .min_inner_size(460., 360.)
                .build()?
        };
        if tool.is_minimized()? {
            tool.unminimize()?
        }
        if tool.is_maximized()? {
            tool.unmaximize()?
        }
        tool.set_title(match id {
            "aiHub" => "MoonTerm · AI assistant",
            "session" => "MoonTerm · Session",
            "migrationHub" => "MoonTerm · Import profiles",
            "settingsHub" => "MoonTerm · Settings",
            _ => "MoonTerm · Tool",
        })?;
        place(&tool, &state, id, m)?;
        view.reparent(&tool)?;
        if let Err(error) = tool
            .show()
            .and_then(|_| main.minimize())
            .and_then(|_| tool.set_focus())
        {
            let _ = view.reparent(&main);
            let _ = main.unminimize();
            let _ = tool.hide();
            return Err(error.into());
        }
        let _ = view.set_size(tool.inner_size()?);
        *key = Some(id.to_owned());
        state.desktop.detached.store(true, Ordering::SeqCst);
    } else if let Some(id) = key.as_ref() {
        let tool = app.get_window("tool").context("Tool window missing.")?;
        let _ = remember(&tool, &state, id);
        state.desktop.detached.store(false, Ordering::SeqCst);
        if let Err(e) = main.unminimize().and_then(|_| view.reparent(&main)) {
            state.desktop.detached.store(true, Ordering::SeqCst);
            return Err(e.into());
        }
        *key = None;
        let _ = tool.hide();
        let _ = main.set_focus();
        let _ = view.set_size(main.inner_size()?);
    }
    let _ = view.set_focus();
    Ok(Value::Null)
}
pub fn event(window: &Window, event: &WindowEvent) {
    let state = window.state::<State>();
    if !state.ready.load(Ordering::SeqCst) {
        return;
    }
    let tool = window.label() == "tool";
    let detached = state.desktop.detached.load(Ordering::SeqCst);
    let kind = match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if tool {
                "returnWorkspace"
            } else {
                "exit"
            }
        }
        // A reparented WebView can deliver a stale focus event for the original
        // frame. Only an actual restore of that frame should return the workspace.
        WindowEvent::Focused(true) | WindowEvent::Resized(_) if !tool && detached => {
            let main = window.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if matches!(main.is_minimized(), Ok(false))
                    && main
                        .state::<State>()
                        .desktop
                        .detached
                        .load(Ordering::SeqCst)
                {
                    let _ = main
                        .app_handle()
                        .emit("moon", json!({"kind":"returnWorkspace"}));
                }
            });
            return;
        }
        _ => return,
    };
    let _ = window.app_handle().emit("moon", json!({"kind":kind}));
}
