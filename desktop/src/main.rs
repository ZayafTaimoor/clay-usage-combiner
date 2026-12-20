#![windows_subsystem = "windows"]

mod services;

use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr, thread,
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    platform::windows::IconExtWindows,
    window::{Icon, WindowBuilder},
};
use windows_sys::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
        System::Threading::{CreateEventW, INFINITE, SetEvent, WaitForSingleObject},
        UI::WindowsAndMessaging::{MB_ICONERROR, MessageBoxW},
    },
    w,
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

enum Action {
    Focus,
    Started(Result<services::Services, String>),
}

fn first_instance(proxy: EventLoopProxy<Action>) -> std::io::Result<bool> {
    let raw = unsafe { CreateEventW(ptr::null(), 0, 0, w!("Local\\Clay.Installed.Activate")) };
    if raw.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    let existing = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let event = unsafe { OwnedHandle::from_raw_handle(raw) };
    if existing {
        unsafe { SetEvent(raw) };
        return Ok(false);
    }
    thread::spawn(move || {
        while unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == 0 {
            if proxy.send_event(Action::Focus).is_err() {
                break;
            }
        }
    });
    Ok(true)
}

fn trusted(url: &str) -> bool {
    url.starts_with(services::UI_URL)
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    if !first_instance(events.create_proxy())? {
        return Ok(());
    }
    let mutex = unsafe {
        windows_sys::Win32::System::Threading::CreateMutexW(
            ptr::null(),
            0,
            w!("Local\\Clay.Installed.Running"),
        )
    };
    if mutex.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    let _mutex = unsafe { OwnedHandle::from_raw_handle(mutex) };
    let icon = Icon::from_resource(1, None).ok();
    let window = WindowBuilder::new()
        .with_title("Clay")
        .with_window_icon(icon)
        .with_inner_size(LogicalSize::new(1200., 815.))
        .with_min_inner_size(LogicalSize::new(520., 460.))
        .build(&events)?;
    let home = services::private_home()?;
    let profile = home.join("WebView");
    std::fs::create_dir_all(&profile)?;
    let mut context = WebContext::new(Some(profile));
    let started = std::cell::Cell::new(false);
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_html(include_str!("../assets/start.html"))
        .with_navigation_handler(move |url| {
            if trusted(&url) {
                started.set(true);
                return true;
            }
            !started.get()
                && (url.is_empty() || url == "about:blank" || url.starts_with("data:text/html"))
        })
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .build(&window)?;
    let proxy = events.create_proxy();
    let update_home = home.clone();
    thread::spawn(move || {
        let _ = proxy.send_event(Action::Started(services::start(&home)));
    });
    let mut running: Option<services::Services> = None;
    events.run(move |event, _, flow| {
        *flow =
            ControlFlow::WaitUntil(std::time::Instant::now() + std::time::Duration::from_secs(1));
        if running.is_some() {
            if let Some(installer) = services::staged_update(&update_home) {
                drop(running.take());
                if services::apply_update(&installer).is_ok() {
                    *flow = ControlFlow::Exit;
                    return;
                }
                unsafe {
                    MessageBoxW(
                        ptr::null_mut(),
                        w!("Clay couldn't start the update. Reopen Clay and try again."),
                        w!("Clay"),
                        MB_ICONERROR,
                    )
                };
                *flow = ControlFlow::Exit;
                return;
            }
        }
        if running.as_mut().is_some_and(|service| !service.alive()) {
            drop(running.take());
            unsafe {
                MessageBoxW(
                    ptr::null_mut(),
                    w!("A local service stopped. Reopen Clay to reconnect."),
                    w!("Clay"),
                    MB_ICONERROR,
                )
            };
            *flow = ControlFlow::Exit;
            return;
        }
        match event {
            Event::UserEvent(Action::Focus) => {
                window.set_minimized(false);
                window.set_focus();
            }
            Event::UserEvent(Action::Started(result)) => {
                let result = result.and_then(|services| {
                    view.load_url(&format!("{}#{}", services::UI_URL, services.1))
                        .map_err(|e| e.to_string())?;
                    Ok(services)
                });
                match result {
                    Ok(services) => running = Some(services),
                    Err(message) => {
                        let text = message
                            .replace('&', "&amp;")
                            .replace('<', "&lt;")
                            .replace('>', "&gt;");
                        let error_page = include_str!("../assets/start.html")
                            .replace("<body>", "<body class=error>")
                            .replace("Securing your workspace…", &text);
                        let _ = view.load_html(&error_page);
                    }
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                drop(running.take());
                *flow = ControlFlow::Exit;
            }
            _ => (),
        }
    });
}

fn main() {
    if let Err(error) = run() {
        let message: Vec<_> = format!("Clay couldn't open. {error}\0")
            .encode_utf16()
            .collect();
        unsafe { MessageBoxW(ptr::null_mut(), message.as_ptr(), w!("Clay"), MB_ICONERROR) };
    }
}

#[test]
fn restrict_navigation() {
    assert!(trusted(&format!("{}session/42", services::UI_URL)));
    assert!(!trusted("http://127.0.0.1:31071@other.test/"));
    assert!(!trusted("http://127.0.0.1:8317/"));
    assert!(!trusted("file:///C:/"));
}
