use std::{
    env, fs,
    io::{self, Read, Write},
    net::{Ipv4Addr, TcpStream},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    ptr, thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
    NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    },
    Networking::WinSock::AF_INET,
    System::{JobObjects::*, Threading::CREATE_NO_WINDOW},
};

const PROXY: u16 = 31872;
const UI: u16 = 31871;
pub const UI_URL: &str = "http://127.0.0.1:31871/";

pub struct Services(OwnedHandle, pub String, Vec<Child>);

fn secret() -> io::Result<String> {
    use windows_sys::Win32::Security::Cryptography::{
        BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom,
    };
    let mut bytes = [0u8; 32];
    if unsafe {
        BCryptGenRandom(
            ptr::null_mut(),
            bytes.as_mut_ptr(),
            32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    } != 0
    {
        return Err(io::Error::other("Windows random generator unavailable."));
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn private_home() -> io::Result<PathBuf> {
    let base = PathBuf::from(
        env::var_os("LOCALAPPDATA").ok_or_else(|| io::Error::other("Missing LOCALAPPDATA"))?,
    );
    let home = base.join("Clay/Installed");
    let shell = PathBuf::from(env::var_os("SystemRoot").unwrap())
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let status = Command::new(shell).args(["-NoProfile", "-NonInteractive", "-Command", r#"
        $ErrorActionPreference = 'Stop'
        $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
        foreach ($dir in @([IO.Path]::GetDirectoryName($env:CLAY_HOME), $env:CLAY_HOME)) {
            if ([IO.Directory]::CreateDirectory($dir).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
        }
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetOwner($user)
        $acl.SetAccessRuleProtection($true, $false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        [IO.Directory]::SetAccessControl($env:CLAY_HOME, $acl)
    "#]).env("CLAY_HOME", &home).current_dir(base).creation_flags(CREATE_NO_WINDOW).status()?;
    if !status.success() {
        return Err(io::Error::other(
            "Cannot secure Clay's private folder. Check Windows folder permissions.",
        ));
    }
    Ok(home)
}

impl Services {
    fn new() -> io::Result<Self> {
        unsafe {
            let raw = CreateJobObjectW(ptr::null(), ptr::null());
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of_val(&limits) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(job, secret()?, Vec::new()))
        }
    }

    fn spawn(&self, command: &mut Command) -> io::Result<Child> {
        let mut child = command
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), child.as_raw_handle()) } == 0 {
            let error = io::Error::last_os_error();
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok(child)
    }
}

fn listener(port: u16) -> io::Result<Option<u32>> {
    // The table is a DWORD count followed by DWORD-aligned variable-length rows.
    let mut words = vec![0u32; 1024];
    loop {
        let mut size = (words.len() * 4) as u32;
        let code = unsafe {
            GetExtendedTcpTable(
                words.as_mut_ptr().cast(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if code == ERROR_INSUFFICIENT_BUFFER {
            words.resize(size.div_ceil(4) as usize, 0);
            continue;
        }
        if code != NO_ERROR {
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        let rows = unsafe {
            std::slice::from_raw_parts(
                words[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(),
                words[0] as usize,
            )
        };
        for row in rows {
            if u16::from_be(row.dwLocalPort as u16) != port {
                continue;
            }
            match Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()) {
                Ipv4Addr::LOCALHOST => return Ok(Some(row.dwOwningPid)),
                Ipv4Addr::UNSPECIFIED => {
                    return Err(io::Error::other(format!(
                        "Port {port} is open to the network. Clay requires localhost only."
                    )));
                }
                _ => (),
            }
        }
        return Ok(None);
    }
}

#[cfg(test)]
fn executable(pid: u32) -> io::Result<PathBuf> {
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = OwnedHandle::from_raw_handle(raw);
        if QueryFullProcessImageNameW(process.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut len)
            == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(PathBuf::from(String::from_utf16_lossy(
        &buffer[..len as usize],
    )))
}

fn health() -> io::Result<bool> {
    let timeout = Duration::from_millis(600);
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, UI).into(), timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    write!(
        stream,
        "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{UI}\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = String::new();
    stream.take(8192).read_to_string(&mut response)?;
    Ok(response.starts_with("HTTP/1.1 200 ") && response.contains(r#""status":"ok""#))
}

fn wait_ready(child: &mut Child, port: u16, name: &str) -> io::Result<()> {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(30) {
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!(
                "{name} stopped ({status}). Check the configuration and port {port}, then reopen Clay."
            )));
        }
        if listener(port)? == Some(child.id()) && (port != UI || health().unwrap_or(false)) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(120));
    }
    Err(io::Error::other(format!(
        "{name} didn't become ready on port {port}. Close Clay and check your local services."
    )))
}

fn isolated(program: &Path, home: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.env_clear().current_dir(home);
    for name in [
        "SystemRoot",
        "WINDIR",
        "ComSpec",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramData",
        "LOCALAPPDATA",
        "APPDATA",
        "PATHEXT",
        "PATH",
        "USERNAME",
        "USERDOMAIN",
    ] {
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("HOME", home)
        .env("USERPROFILE", home)
        .env("TEMP", home.join("Temp"))
        .env("TMP", home.join("Temp"));
    cmd
}

fn launch(runtime: &Path, data: &Path) -> io::Result<Services> {
    let server = runtime.join("ui/server/desktop.mjs");
    let node = runtime.join("node.exe");
    let proxy = runtime.join("cli-proxy-api.exe");
    for file in [&server, &node, &proxy] {
        if !file.is_file() {
            return Err(io::Error::other(format!(
                "Missing {}. Run Clay Setup again.",
                file.display()
            )));
        }
    }
    for port in [UI, PROXY] {
        if listener(port)?.is_some() {
            return Err(io::Error::other(format!(
                "Local port {port} is in use. Close the conflicting program and reopen Clay."
            )));
        }
    }
    let mut services = Services::new()?;
    let key = secret()?;
    for dir in ["Temp", "Accounts", ".claude/projects"] {
        fs::create_dir_all(data.join(dir))?;
    }
    let config = data.join("gateway.yaml");
    fs::write(
        &config,
        format!(
            r#"config-version: 8
server:
  host: '127.0.0.1'
  port: {PROXY}
  max-request-body-bytes: 41943040
  discovery: {{enabled: false}}
  kv-store: {{disabled: true}}
management:
  allow-remote: false
  secret-key: ''
  disable-control-panel: true
  disable-auto-update-panel: true
access:
  api-keys: ['{key}']
oauth:
  auth-dir: './Accounts'
observability:
  logs: {{debug: false, logging-to-file: false, request-log: false, error-logs-max-files: 0}}
  usage: {{usage-statistics-enabled: false}}
"#
        ),
    )?;
    let mut child = services.spawn(isolated(&proxy, data).arg("-config").arg(config))?;
    wait_ready(&mut child, PROXY, "Clay account gateway")?;
    services.2.push(child);
    let mut child = services.spawn(
        isolated(&node, data)
            .arg("--no-global-search-paths")
            .arg(server)
            .env("NODE_ENV", "production")
            .env("CLAY_PROFILE", env::var_os("USERPROFILE").unwrap())
            .env("CLAY_SESSION", &services.1)
            .env("ANTHROPIC_API_KEY", key)
            .env("ANTHROPIC_BASE_URL", format!("http://127.0.0.1:{PROXY}"))
            .env("CLAUDE_CONFIG_DIR", data.join(".claude"))
            .env("PORT", UI.to_string())
            .env("DATABASE_PATH", data.join("desktop.db")),
    )?;
    wait_ready(
        &mut child,
        UI,
        "Clay UI (check the Microsoft Visual C++ x64 runtime)",
    )?;
    services.2.push(child);
    Ok(services)
}

impl Services {
    pub fn alive(&mut self) -> bool {
        self.2
            .iter_mut()
            .all(|child| matches!(child.try_wait(), Ok(None)))
    }
}

/// Installer staged by runtime/ui/server/updater.mjs after it verified the signed release.
/// The marker names a file inside the private Updates folder; anything else is ignored.
pub fn staged_update(home: &Path) -> Option<PathBuf> {
    let dir = home.join("Updates");
    let marker = dir.join("apply");
    let name = fs::read_to_string(&marker).ok()?;
    let _ = fs::remove_file(&marker);
    let name = name.trim();
    let valid = name.starts_with("ClaySetup-")
        && name.ends_with("-x64.exe")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        && !name.contains("..");
    let file = dir.join(name);
    (valid && file.is_file()).then_some(file)
}

/// Runs the installer once this process has exited, then reopens Clay.
/// The helper starts from Clay.exe, outside the services job, so closing Clay doesn't stop it.
pub fn apply_update(installer: &Path) -> io::Result<()> {
    let shell = PathBuf::from(env::var_os("SystemRoot").unwrap())
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    Command::new(shell)
        .args(["-NoProfile", "-NonInteractive", "-Command", r#"
        Wait-Process -Id $env:CLAY_PID -ErrorAction SilentlyContinue
        $setup = Start-Process -FilePath $env:CLAY_SETUP -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART' -PassThru -Wait
        Start-Process -FilePath $env:CLAY_EXE
    "#])
        .env("CLAY_PID", std::process::id().to_string())
        .env("CLAY_SETUP", installer)
        .env("CLAY_EXE", env::current_exe()?)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
}

pub fn start(home: &Path) -> Result<Services, String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    launch(&exe.parent().unwrap().join("runtime"), home).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_update_accepts_only_named_installers() {
        let home = env::temp_dir().join(format!("clay-update-test-{}", std::process::id()));
        let dir = home.join("Updates");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("ClaySetup-0.3.1-x64.exe"), b"MZ").unwrap();
        assert_eq!(staged_update(&home), None, "no marker");
        for bad in ["..\\Clay.exe", "ClaySetup-0.3.1-x64.exe\\..\\x-x64.exe", "Other.exe", "ClaySetup-9.9.9-x64.exe"] {
            fs::write(dir.join("apply"), bad).unwrap();
            assert_eq!(staged_update(&home), None, "{bad}");
            assert!(!dir.join("apply").exists(), "marker is consumed");
        }
        fs::write(dir.join("apply"), "ClaySetup-0.3.1-x64.exe\n").unwrap();
        assert_eq!(staged_update(&home), Some(dir.join("ClaySetup-0.3.1-x64.exe")));
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn identifies_local_owner() {
        let socket = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = socket.local_addr().unwrap().port();
        assert_eq!(listener(port).unwrap(), Some(std::process::id()));
        assert_eq!(
            executable(std::process::id()).unwrap(),
            env::current_exe().unwrap()
        );
    }

    #[test]
    fn closing_job_ends_owned_process() {
        let services = Services::new().unwrap();
        let mut child = services
            .spawn(Command::new("node.exe").args(["-e", "setInterval(()=>{},1000)"]))
            .unwrap();
        assert!(child.try_wait().unwrap().is_none());
        drop(services);
        let result = unsafe {
            windows_sys::Win32::System::Threading::WaitForSingleObject(child.as_raw_handle(), 5000)
        };
        if result != 0 {
            let _ = child.kill();
        }
        child.wait().unwrap();
        assert_eq!(result, 0);
    }

    #[test]
    fn configuration_required_before_launch() {
        let missing = Path::new("missing-clay-test-data");
        let err = launch(missing, missing).err().unwrap();
        assert!(err.to_string().contains("desktop.mjs"));
    }
}
